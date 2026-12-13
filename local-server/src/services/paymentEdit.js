/**
 * Edit payment (admin + cashier, any time, reason required).
 *
 * The live payment rows of the order (split allocations and/or the legacy one-shot
 * settlement) are copied into order_payment_corrections and removed from the live
 * tables; the new payment is then recorded through the normal recordPaymentAllocation
 * path (same checks, same receipt printing). Everything runs in one transaction, so
 * either the whole change happens or nothing does.
 *
 * Blocked when rider money is involved (handover / rider settlement / rider reports)
 * because that cash is already counted elsewhere.
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { formatCustomerCode } from "./customers.js";
import { readAllocationSummary, recordPaymentAllocation } from "./paymentAllocations.js";
import { advanceBalance } from "./customerAdvances.js";
import { enqueueCashierReceiptAfterPayment } from "./printQueue.js";
import { log } from "../util/logger.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function hasTable(db, name) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name));
}

function exists(db, sql, ...args) {
  try {
    return Boolean(db.prepare(sql).get(...args));
  } catch {
    return false;
  }
}

function livePayment(db, shopId, orderId) {
  const allocations = db
    .prepare(
      `SELECT a.*, b.display_name AS bank_name, c.name AS credit_customer_name
       FROM order_payment_allocations a
       LEFT JOIN shop_bank_accounts b ON b.account_id = a.bank_account_id
       LEFT JOIN shop_customers c ON c.customer_id = a.credit_customer_id AND c.shop_id = a.shop_id
       WHERE a.shop_id = ? AND a.order_id = ? ORDER BY a.created_at, a.allocation_id`
    )
    .all(shopId, orderId);
  const settlement =
    db.prepare(`SELECT * FROM order_settlements WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId) || null;
  return { allocations, settlement };
}

/** Why this order's payment cannot be edited (or "" when it can). */
function blockReason(db, shopId, order, live) {
  if (!order) return "Order not found.";
  if (order.status !== "OPEN") return "Voided or closed orders cannot be changed.";
  if (!live.allocations.length && !live.settlement) return "No payment recorded yet. Use Take payment.";
  const ids = live.allocations.map((a) => a.allocation_id);
  for (const id of ids) {
    if (hasTable(db, "delivery_cash_handovers") &&
        exists(db, `SELECT 1 FROM delivery_cash_handovers WHERE allocation_id = ?`, id))
      return "Rider cash for this order is already handed over. Correct it in Cash handover.";
    if (hasTable(db, "delivery_rider_net_settlement_orders") &&
        exists(db, `SELECT 1 FROM delivery_rider_net_settlement_orders WHERE allocation_id = ?`, id))
      return "This payment is part of a rider settlement and cannot be changed here.";
  }
  const orderId = order.order_id;
  if (hasTable(db, "credit_receipt_lines") &&
      exists(db, `SELECT 1 FROM credit_receipt_lines l JOIN credit_receipts r ON r.receipt_id = l.receipt_id
        WHERE l.order_id = ? AND r.status = 'ACTIVE'`, orderId))
    return "Credit on this bill was already collected (payment receipt). Cancel that receipt first.";
  if (hasTable(db, "delivery_order_payment_reports") &&
      exists(db, `SELECT 1 FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`, shopId, orderId))
    return "The rider reported how this order was paid. Correct it in the rider review.";
  if (hasTable(db, "delivery_split_credit_decisions") &&
      exists(db, `SELECT 1 FROM delivery_split_credit_decisions WHERE shop_id = ? AND order_id = ?`, shopId, orderId))
    return "A rider credit decision exists for this order. Correct it in the rider review.";
  if (hasTable(db, "delivery_credit_reviews") &&
      exists(db, `SELECT 1 FROM delivery_credit_reviews WHERE shop_id = ? AND order_id = ?`, shopId, orderId))
    return "A rider credit review exists for this order. Correct it in the rider review.";
  if (hasTable(db, "delivery_shop_credit_authorizations") &&
      exists(db, `SELECT 1 FROM delivery_shop_credit_authorizations WHERE shop_id = ? AND order_id = ? AND state = 'APPROVED'`, shopId, orderId))
    return "An old direct-credit approval exists. Revoke it in Order Monitor first.";
  return "";
}

function describe(live) {
  const parts = [];
  for (const a of live.allocations) {
    if (a.cash_cents) parts.push({ method: "CASH", cents: Number(a.cash_cents) });
    if (a.bank_cents) parts.push({ method: "BANK", cents: Number(a.bank_cents), bank: a.bank_name || "" });
    if (a.credit_cents)
      parts.push({ method: "CREDIT", cents: Number(a.credit_cents), customer: a.credit_customer_name || "" });
    // Paid from the customer's advance. Editing gives it back to the advance.
    if (a.advance_cents) parts.push({ method: "ADVANCE", cents: Number(a.advance_cents) });
  }
  if (live.settlement) {
    parts.push({ method: String(live.settlement.tender || "CASH").toUpperCase(), cents: Number(live.settlement.amount_cents || 0) });
  }
  // merge same method
  const merged = [];
  for (const p of parts) {
    const same = merged.find((m) => m.method === p.method && (m.bank || "") === (p.bank || ""));
    if (same) same.cents += p.cents;
    else merged.push({ ...p });
  }
  return merged;
}

function staffName(db, userId) {
  if (!userId) return "";
  try {
    const u = db.prepare(`SELECT full_name, username FROM staff_users WHERE user_id = ?`).get(userId);
    return u?.full_name || u?.username || "";
  } catch {
    return "";
  }
}

function creditOwnerOf(db, shopId, orderId) {
  try {
    const c = db
      .prepare(
        `SELECT c.customer_id, c.name, c.phone, c.customer_no
           FROM order_payment_allocations a
           JOIN shop_customers c ON c.customer_id = a.credit_customer_id AND c.shop_id = a.shop_id
          WHERE a.shop_id = ? AND a.order_id = ? AND a.credit_cents > 0
          ORDER BY a.created_at, a.allocation_id LIMIT 1`
      )
      .get(shopId, orderId);
    return c
      ? { customerId: c.customer_id, name: c.name || "", phone: c.phone || "", customerCode: formatCustomerCode(c.customer_no) }
      : null;
  } catch {
    return null;
  }
}

function advanceForEdit(db, shopId, order, live) {
  if (!order.customer_id) return 0;
  let balance = 0;
  try { balance = advanceBalance(db, shopId, order.customer_id); } catch { balance = 0; }
  const onBill = live.allocations
    .filter((a) => Number(a.advance_cents) > 0 && (a.advance_customer_id || order.customer_id) === order.customer_id)
    .reduce((n, a) => n + Number(a.advance_cents), 0);
  return Math.max(0, balance) + onBill;
}

export function getPaymentEditInfo(shopId, orderId) {
  const db = getDb();
  const order = db.prepare(`SELECT * FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
  if (!order) fail(404, "Order not found.", "ORDER_NOT_FOUND");
  const live = livePayment(db, shopId, orderId);
  const summary = readAllocationSummary(db, shopId, orderId, order.total_cents, { lenient: true });
  const lastAt = [
    ...live.allocations.map((a) => ({ at: a.created_at, by: a.created_by_user_id })),
    ...(live.settlement ? [{ at: live.settlement.created_at, by: live.settlement.created_by_user_id }] : []),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  const history = db
    .prepare(
      `SELECT * FROM order_payment_corrections WHERE shop_id = ? AND order_id = ? ORDER BY created_at DESC`
    )
    .all(shopId, orderId)
    .map((r) => {
      let oldParts = [];
      let newParts = [];
      try {
        oldParts = JSON.parse(r.old_payment_json).parts || [];
      } catch { /* ignore */ }
      try {
        newParts = JSON.parse(r.new_payment_json).parts || [];
      } catch { /* ignore */ }
      return {
        correctionId: r.correction_id,
        reason: r.reason,
        by: staffName(db, r.created_by_user_id),
        at: r.created_at,
        oldParts,
        newParts,
      };
    });
  return {
    orderId,
    orderNumber: order.order_number,
    tokenNumber: order.token_number == null ? null : Number(order.token_number),
    totalCents: Number(order.total_cents || 0),
    recordedCents: summary.paidCents + summary.creditCents,
    currencyCode: order.currency_code,
    currencyLabel: order.currency_label || order.currency_code,
    currencyDecimals: Number(order.currency_decimals != null ? order.currency_decimals : 3),
    customerId: order.customer_id || "",
    customerName: order.customer_name || "",
    // Advance the order's customer can put on this bill: his balance + what this bill already uses.
    advanceAvailableCents: advanceForEdit(db, shopId, order, live),
    // Walk-in bill already on someone's credit: that customer (changeable in Edit payment).
    creditCustomer: creditOwnerOf(db, shopId, orderId),
    current: describe(live),
    currentBy: staffName(db, lastAt?.by),
    currentAt: lastAt?.at || "",
    editable: !blockReason(db, shopId, order, live),
    blockReason: blockReason(db, shopId, order, live),
    version: live.allocations.map((a) => a.allocation_id).concat(live.settlement ? [live.settlement.settlement_id] : []).join(","),
    history,
  };
}

/**
 * input: { version, reason, cashCents, bankCents, creditCents, bankAccountId,
 *          creditCustomerId, currencyCode, printCashier, submissionId }
 */
export function editOrderPayment(shopId, orderId, input, actor) {
  const reason = String(input?.reason || "").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Write the reason for changing this payment.", "REASON_REQUIRED");
  const db = getDb();
  let correctionId = "";
  let oldParts = [];
  const run = db.transaction(() => {
    const order = db.prepare(`SELECT * FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
    const live = livePayment(db, shopId, orderId);
    const blocked = blockReason(db, shopId, order, live);
    if (blocked) fail(409, blocked, "PAYMENT_EDIT_BLOCKED");
    const version = live.allocations.map((a) => a.allocation_id).concat(live.settlement ? [live.settlement.settlement_id] : []).join(",");
    if (String(input?.version || "") !== version)
      fail(409, "This payment was changed on another screen. Close and open Edit payment again.", "PAYMENT_CHANGED");
    const before = readAllocationSummary(db, shopId, orderId, order.total_cents, { lenient: true });
    const oldTotal = before.paidCents + before.creditCents;
    const newTotal = Number(input?.cashCents || 0) + Number(input?.bankCents || 0) + Number(input?.creditCents || 0) + Number(input?.advanceCents || 0);
    // A bill paid for more than its total (edited down after payment) may be
    // corrected down to the bill total; otherwise the amount must stay the same.
    const fixingOverpay = Number(before.overAllocatedCents || 0) > 0 && newTotal === Number(order.total_cents);
    if (newTotal !== oldTotal && !fixingOverpay)
      fail(400, before.overAllocatedCents
        ? `Payments are more than the bill. Enter a payment that adds up to the bill total.`
        : "The new payment must add up to the same amount as before.", "AMOUNT_MISMATCH");
    oldParts = describe(live);
    correctionId = newId("pcorr");
    db.prepare(
      `INSERT INTO order_payment_corrections
        (correction_id, shop_id, order_id, old_payment_json, reason, created_by_user_id, created_by_role, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      correctionId,
      shopId,
      orderId,
      JSON.stringify({ parts: oldParts, allocations: live.allocations, settlement: live.settlement }),
      reason,
      actor.userId || "",
      actor.role || "",
      nowIso()
    );
    db.prepare(`DELETE FROM order_payment_allocations WHERE shop_id = ? AND order_id = ?`).run(shopId, orderId);
    db.prepare(`DELETE FROM order_settlements WHERE shop_id = ? AND order_id = ?`).run(shopId, orderId);
    // Balance row is rebuilt by the new allocation below.
    db.prepare(
      `UPDATE order_payment_balances SET paid_cents = 0, balance_cents = order_total_cents, payment_status = 'UNPAID', updated_at = ?
       WHERE shop_id = ? AND order_id = ?`
    ).run(nowIso(), shopId, orderId);
    const submissionId = String(input?.submissionId || "").trim() || newId("sub").replace(/[^A-Za-z0-9_-]/g, "_");
    const result = recordPaymentAllocation(
      shopId,
      orderId,
      {
        submissionId,
        cashCents: Number(input?.cashCents || 0),
        bankCents: Number(input?.bankCents || 0),
        creditCents: Number(input?.creditCents || 0),
        advanceCents: Number(input?.advanceCents || 0),
        advanceCustomerId: input?.advanceCustomerId || undefined,
        bankAccountId: input?.bankAccountId || undefined,
        creditCustomerId: input?.creditCustomerId || undefined,
        currencyCode: input?.currencyCode,
        printCashier: false, // printed after commit (below) when asked
      },
      actor
    );
    const after = livePayment(db, shopId, orderId);
    const newParts = describe(after);
    db.prepare(
      `UPDATE order_payment_corrections SET new_payment_json = ?, new_submission_id = ? WHERE correction_id = ?`
    ).run(JSON.stringify({ parts: newParts }), submissionId, correctionId);
    recordAudit({
      actorRole: actor.role || "",
      actorUserId: actor.userId || "",
      action: "payment.edit",
      entityType: "order",
      entityId: orderId,
      detail: { shopId, orderId, correctionId, reason, oldParts, newParts },
    });
    return { result, newParts };
  });
  const out = run.immediate();
  let cashierPrint = null;
  if (input?.printCashier) {
    try {
      const s = readAllocationSummary(db, shopId, orderId,
        db.prepare(`SELECT total_cents FROM orders WHERE order_id = ?`).get(orderId).total_cents);
      const job = enqueueCashierReceiptAfterPayment(orderId, {
        paymentStatus: s.paymentStatus,
        paidCents: s.paidCents,
        creditCents: s.creditCents,
        cashCents: s.cashCents,
        bankCents: s.bankCents,
        advanceCents: s.advanceCents || 0,
      }, { testTenantId: shopId }, { correctionId });
      cashierPrint = { ok: true, jobId: job.job_id };
    } catch (err) {
      log.error("Corrected receipt enqueue failed", { orderId, error: err instanceof Error ? err.message : String(err) });
      cashierPrint = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: true, correctionId, oldParts, newParts: out.newParts, summary: out.result?.summary, cashierPrint };
}

/**
 * Admin: take every payment off a bill — it goes back to Unpaid (Pending payments).
 * Advance used goes back to the customer; credit comes off his account.
 * Same safety rules, history ("Changes") and audit as Edit payment.
 * input: { version, reason }
 */
export function markOrderUnpaid(shopId, orderId, input, actor) {
  if (actor?.role !== "admin" || !actor?.userId) fail(403, "Only Admin can mark a bill as unpaid.", "ADMIN_ONLY");
  const reason = String(input?.reason || "").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Write the reason for marking this bill unpaid.", "REASON_REQUIRED");
  const db = getDb();
  const run = db.transaction(() => {
    const order = db.prepare(`SELECT * FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
    const live = livePayment(db, shopId, orderId);
    const blocked = blockReason(db, shopId, order, live);
    if (blocked) fail(409, blocked, "PAYMENT_EDIT_BLOCKED");
    const version = live.allocations.map((a) => a.allocation_id).concat(live.settlement ? [live.settlement.settlement_id] : []).join(",");
    if (String(input?.version || "") !== version)
      fail(409, "This payment was changed on another screen. Close and open Edit payment again.", "PAYMENT_CHANGED");
    const oldParts = describe(live);
    const correctionId = newId("pcorr");
    const at = nowIso();
    db.prepare(
      `INSERT INTO order_payment_corrections
        (correction_id, shop_id, order_id, old_payment_json, reason, created_by_user_id, created_by_role, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(correctionId, shopId, orderId,
      JSON.stringify({ parts: oldParts, allocations: live.allocations, settlement: live.settlement }),
      reason, actor.userId, actor.role, at);
    db.prepare(`DELETE FROM order_payment_allocations WHERE shop_id = ? AND order_id = ?`).run(shopId, orderId);
    db.prepare(`DELETE FROM order_settlements WHERE shop_id = ? AND order_id = ?`).run(shopId, orderId);
    db.prepare(
      `UPDATE order_payment_balances SET paid_cents = 0, balance_cents = order_total_cents, payment_status = 'UNPAID', updated_at = ?
       WHERE shop_id = ? AND order_id = ?`
    ).run(at, shopId, orderId);
    db.prepare(`UPDATE order_payment_corrections SET new_payment_json = ? WHERE correction_id = ?`)
      .run(JSON.stringify({ parts: [], unpaid: true }), correctionId);
    recordAudit({
      actorRole: actor.role, actorUserId: actor.userId, action: "payment.mark_unpaid",
      entityType: "order", entityId: orderId,
      detail: { shopId, orderId, correctionId, reason, oldParts },
    });
    return { correctionId, oldParts };
  });
  const out = run.immediate();
  return { ok: true, ...out, unpaid: true };
}

/** Bills whose payments are more than the bill total (should never happen; shown to Admin). */
export function findOverpaidBills(shopId) {
  const db = getDb();
  return db.prepare(`
    SELECT o.order_id, o.order_number, o.token_number, o.business_date, o.total_cents,
      COALESCE((SELECT SUM(a.cash_cents + a.bank_cents + a.credit_cents + a.advance_cents)
        FROM order_payment_allocations a WHERE a.shop_id = o.tenant_id AND a.order_id = o.order_id), 0)
      + COALESCE((SELECT s.amount_cents FROM order_settlements s WHERE s.shop_id = o.tenant_id AND s.order_id = o.order_id), 0) AS taken
    FROM orders o WHERE o.tenant_id = ? AND o.status = 'OPEN'
      AND o.order_id IN (SELECT order_id FROM order_payment_allocations WHERE shop_id = ?
                         UNION SELECT order_id FROM order_settlements WHERE shop_id = ?)
  `).all(shopId, shopId, shopId)
    .filter((r) => Number(r.taken) > Number(r.total_cents))
    .map((r) => ({ orderId: r.order_id, orderNumber: r.order_number,
      tokenNumber: r.token_number == null ? null : Number(r.token_number),
      businessDate: r.business_date || "", totalCents: Number(r.total_cents), recordedCents: Number(r.taken),
      extraCents: Number(r.taken) - Number(r.total_cents) }));
}

/**
 * Admin one-tap fix: bring the payment down to the bill total (credit first,
 * then advance, then bank, then cash). Kept in the bill's payment history.
 */
export function fixOverpaidBill(shopId, orderId, actor) {
  if (actor?.role !== "admin") fail(403, "Only Admin can fix a bill.", "FORBIDDEN");
  const db = getDb();
  const order = db.prepare(`SELECT * FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
  if (!order) fail(404, "Order not found.", "ORDER_NOT_FOUND");
  const info = getPaymentEditInfo(shopId, orderId);
  if (!info.editable) fail(409, info.blockReason, "PAYMENT_EDIT_BLOCKED");
  const live = livePayment(db, shopId, orderId);
  let cash = 0, bank = 0, credit = 0, advance = 0;
  let bankAccountId = "", creditCustomerId = "", advanceCustomerId = "";
  for (const a of live.allocations) {
    cash += Number(a.cash_cents || 0); bank += Number(a.bank_cents || 0);
    credit += Number(a.credit_cents || 0); advance += Number(a.advance_cents || 0);
    if (a.bank_cents && !bankAccountId) bankAccountId = a.bank_account_id || "";
    if (a.credit_cents && !creditCustomerId) creditCustomerId = a.credit_customer_id || "";
    if (a.advance_cents && !advanceCustomerId) advanceCustomerId = a.advance_customer_id || "";
  }
  if (live.settlement) {
    if (String(live.settlement.tender).toUpperCase() === "BANK") {
      bank += Number(live.settlement.amount_cents || 0);
      bankAccountId ||= live.settlement.bank_account_id || "";
    } else cash += Number(live.settlement.amount_cents || 0);
  }
  let over = cash + bank + credit + advance - Number(order.total_cents);
  if (over <= 0) fail(409, "This bill is not over-paid.", "NOT_OVERPAID");
  for (const take of ["credit", "advance", "bank", "cash"]) {
    const part = { credit, advance, bank, cash }[take];
    const cut = Math.min(part, over);
    over -= cut;
    if (take === "credit") credit -= cut;
    if (take === "advance") advance -= cut;
    if (take === "bank") bank -= cut;
    if (take === "cash") cash -= cut;
  }
  return editOrderPayment(shopId, orderId, {
    version: info.version,
    reason: "Fix: payment was more than the bill total",
    cashCents: cash, bankCents: bank, creditCents: credit, advanceCents: advance,
    bankAccountId: bank ? bankAccountId : undefined,
    creditCustomerId: credit ? creditCustomerId : undefined,
    advanceCustomerId: advance ? advanceCustomerId : undefined,
    currencyCode: order.currency_code,
    printCashier: false,
  }, actor);
}
