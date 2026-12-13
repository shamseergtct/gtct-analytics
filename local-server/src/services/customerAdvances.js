/**
 * Customer advance: money a customer left with the shop (extra paid on a bill,
 * or a cancelled bill's refund kept for later), used later on a bill or on a
 * credit receipt, or given back.
 *
 * The balance is always worked out from the records, never stored:
 *   + IN rows (extra paid)               customer_advances kind='IN'
 *   + void refunds kept as store credit  customer_store_credits
 *   − used on bills (bill not voided)    order_payment_allocations.advance_cents
 *   − used on active credit receipts     credit_receipts.advance_cents
 *   − returned to the customer           customer_advances kind='RETURN'
 * So cancelling a receipt or voiding a bill gives the used advance back by itself.
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { getBusinessShift } from "./businessShifts.js";
import { formatCustomerCode } from "./customers.js";
import { getShopSettings } from "./shopSettings.js";
import { openingBalances } from "./customerOpening.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function hasTable(db, name) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name));
}

function hasAdvanceSchema(db) {
  return hasTable(db, "customer_advances");
}

/** Signed movements per customer. `ids` null = every customer. */
function sums(db, shopId, ids) {
  const out = new Map();
  if (!hasAdvanceSchema(db)) return out;
  const add = (cid, n) => out.set(cid, (out.get(cid) || 0) + Number(n || 0));
  const filter = (col) => (ids ? ` AND ${col} IN (${ids.map(() => "?").join(",")})` : "");
  const args = ids || [];
  for (const r of db.prepare(`SELECT customer_id AS cid,
      SUM(CASE WHEN kind='IN' THEN amount_cents ELSE -amount_cents END) AS n
      FROM customer_advances WHERE shop_id=? AND COALESCE(status,'ACTIVE')='ACTIVE'${filter("customer_id")} GROUP BY customer_id`).all(shopId, ...args)) add(r.cid, r.n);
  if (hasTable(db, "customer_store_credits")) {
    for (const r of db.prepare(`SELECT customer_id AS cid, SUM(amount_cents) AS n
        FROM customer_store_credits WHERE shop_id=?${filter("customer_id")} GROUP BY customer_id`).all(shopId, ...args)) add(r.cid, r.n);
  }
  for (const r of db.prepare(`SELECT a.advance_customer_id AS cid, SUM(a.advance_cents) AS n
      FROM order_payment_allocations a JOIN orders o ON o.order_id=a.order_id AND o.tenant_id=a.shop_id
      WHERE a.shop_id=? AND a.advance_cents>0 AND o.status<>'VOID'${filter("a.advance_customer_id")}
      GROUP BY a.advance_customer_id`).all(shopId, ...args)) add(r.cid, -r.n);
  // Opening balance "to pay" (the shop owed the customer before the POS).
  for (const [cid, o] of openingBalances(db, shopId, "PAY", ids || null)) add(cid, o.amountCents);
  for (const r of db.prepare(`SELECT customer_id AS cid, SUM(advance_cents) AS n
      FROM credit_receipts WHERE shop_id=? AND status='ACTIVE' AND advance_cents>0${filter("customer_id")}
      GROUP BY customer_id`).all(shopId, ...args)) add(r.cid, -r.n);
  return out;
}

/** Advance this customer can use now (minor units). */
export function advanceBalance(db, shopId, customerId) {
  if (!customerId) return 0;
  return Math.max(0, sums(db, shopId, [customerId]).get(customerId) || 0);
}

/** Map customerId -> advance balance, for lists. */
export function advanceBalances(db, shopId, customerIds = null) {
  if (Array.isArray(customerIds) && !customerIds.length) return new Map();
  return sums(db, shopId, customerIds);
}

/** Throws when the customer does not have this much advance. Call inside the payment transaction. */
export function requireAdvance(db, shopId, customerId, cents) {
  if (!cents) return;
  if (!customerId) fail(400, "Select the customer whose advance is used.", "ADVANCE_CUSTOMER_REQUIRED");
  const have = advanceBalance(db, shopId, customerId);
  if (cents > have) fail(409, "The customer does not have enough advance. Refresh and try again.", "ADVANCE_NOT_ENOUGH");
}

function businessDay(shopId) {
  const info = getBusinessShift(shopId);
  return { businessDate: info.active?.businessDate || info.suggestedBusinessDate, shiftId: info.active?.shiftId || null };
}

/**
 * Extra money on a bill kept as advance. Runs inside the caller's transaction,
 * right after the bill's own payment row is written.
 */
export function recordAdvanceIn(db, { shopId, customerId, cashCents = 0, bankCents = 0, bankAccountId = null,
  orderId = null, allocationId = null, currencyCode, note = "", submissionId = null, actor = {} }) {
  const cash = Number(cashCents || 0);
  const bank = Number(bankCents || 0);
  if (![cash, bank].every((n) => Number.isSafeInteger(n) && n >= 0) || cash + bank <= 0)
    fail(400, "Advance amount is invalid.", "ADVANCE_INVALID");
  if (!customerId) fail(400, "Select a customer to keep the extra as advance.", "ADVANCE_CUSTOMER_REQUIRED");
  const c = db.prepare(`SELECT customer_id FROM shop_customers WHERE shop_id=? AND customer_id=?`).get(shopId, customerId);
  if (!c) fail(400, "Choose a customer from this shop.", "ADVANCE_CUSTOMER_INVALID");
  if (bank && !bankAccountId) fail(400, "Select the bank account for the advance.", "BANK_REQUIRED");
  const day = businessDay(shopId);
  const id = newId("adv");
  db.prepare(`INSERT INTO customer_advances
    (advance_id, shop_id, customer_id, kind, currency_code, cash_cents, bank_cents, amount_cents,
     bank_account_id, source_order_id, allocation_id, business_date, business_shift_id, note,
     submission_id, created_by_user_id, created_at)
    VALUES (?, ?, ?, 'IN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, shopId, customerId, currencyCode, cash, bank, cash + bank, bank ? bankAccountId : null,
      orderId, allocationId, day.businessDate, day.shiftId, String(note || "").slice(0, 200),
      submissionId, actor.userId || "", nowIso());
  recordAudit({ actorRole: actor.role || "", actorUserId: actor.userId || "", action: "advance.in",
    entityType: "customer_advance", entityId: id,
    detail: { shopId, customerId, orderId, cashCents: cash, bankCents: bank } });
  return id;
}

/** Admin gives advance back to the customer (cash or bank). */
export function returnAdvance(shopId, customerId, input, actor) {
  const cash = Number(input?.cashCents || 0);
  const bank = Number(input?.bankCents || 0);
  if (![cash, bank].every((n) => Number.isSafeInteger(n) && n >= 0) || cash + bank <= 0)
    fail(400, "Enter the amount to give back.", "ADVANCE_INVALID");
  const bankAccountId = bank ? String(input?.bankAccountId || "").trim() : "";
  const note = String(input?.note || "").trim().slice(0, 200);
  const submissionId = String(input?.submissionId || "").trim() || null;
  const db = getDb();
  let id = "";
  db.transaction(() => {
    if (submissionId) {
      const prev = db.prepare(`SELECT advance_id FROM customer_advances WHERE shop_id=? AND submission_id=?`).get(shopId, submissionId);
      if (prev) { id = prev.advance_id; return; }
    }
    const c = db.prepare(`SELECT customer_id FROM shop_customers WHERE shop_id=? AND customer_id=?`).get(shopId, customerId);
    if (!c) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
    if (bank) {
      const b = db.prepare(`SELECT shop_id, account_type, is_active FROM shop_bank_accounts WHERE account_id=?`).get(bankAccountId);
      if (!b || b.shop_id !== shopId || b.account_type !== "OPERATIONAL" || Number(b.is_active) !== 1)
        fail(400, "Choose an active operational bank account.", "BANK_NOT_OPERATIONAL");
    }
    const have = advanceBalance(db, shopId, customerId);
    if (cash + bank > have) fail(409, "That is more than the customer's advance.", "ADVANCE_NOT_ENOUGH");
    const currency = db.prepare(`SELECT currency_code FROM shop_settings WHERE shop_id=?`).get(shopId)?.currency_code || "";
    const day = businessDay(shopId);
    id = newId("adv");
    const no = Number(db.prepare(`SELECT COALESCE(MAX(payment_no), 0) AS n FROM customer_advances WHERE shop_id = ?`).get(shopId).n) + 1;
    db.prepare(`INSERT INTO customer_advances
      (advance_id, shop_id, customer_id, kind, currency_code, cash_cents, bank_cents, amount_cents,
       bank_account_id, business_date, business_shift_id, note, submission_id, created_by_user_id, created_at, payment_no)
      VALUES (?, ?, ?, 'RETURN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, shopId, customerId, currency, cash, bank, cash + bank, bankAccountId || null,
        day.businessDate, day.shiftId, note, submissionId, actor.userId || "", nowIso(), no);
    recordAudit({ actorRole: actor.role || "", actorUserId: actor.userId || "", action: "advance.return",
      entityType: "customer_advance", entityId: id,
      detail: { shopId, customerId, cashCents: cash, bankCents: bank, note } });
  }).immediate();
  const payment = getAdvancePayment(db, shopId, id);
  let print = null;
  if (input?.print) {
    try {
      print = enqueuePaymentPrint(db, shopId, payment);
    } catch (err) {
      print = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: true, advanceId: id, payment, print, balanceCents: advanceBalance(db, shopId, customerId) };
}

export function formatPaymentNo(n) {
  return n == null ? "" : `P-${String(n).padStart(5, "0")}`;
}

const PAYMENT_SELECT = `SELECT x.*, c.name AS customer_name, c.phone AS customer_phone, c.customer_no,
    b.display_name AS bank_display, b.bank_name,
    COALESCE(NULLIF(u.full_name,''), u.username, '') AS created_by_name
  FROM customer_advances x
  LEFT JOIN shop_customers c ON c.customer_id = x.customer_id AND c.shop_id = x.shop_id
  LEFT JOIN shop_bank_accounts b ON b.account_id = x.bank_account_id
  LEFT JOIN staff_users u ON u.user_id = x.created_by_user_id`;

function mapPayment(r) {
  return {
    paymentId: r.advance_id,
    paymentNo: formatPaymentNo(r.payment_no),
    customerId: r.customer_id,
    customerName: r.customer_name || "",
    customerPhone: r.customer_phone || "",
    customerCode: r.customer_no != null ? formatCustomerCode(r.customer_no) : "",
    businessDate: r.business_date || "",
    cashCents: Number(r.cash_cents || 0),
    bankCents: Number(r.bank_cents || 0),
    bankAccountId: r.bank_account_id || "",
    bankShort: String(r.bank_name || r.bank_display || "").trim(),
    totalCents: Number(r.amount_cents || 0),
    note: r.note || "",
    status: r.status || "ACTIVE",
    createdAt: r.created_at,
    createdBy: r.created_by_name || "",
    cancelledAt: r.cancelled_at || null,
    cancelReason: r.cancel_reason || "",
  };
}

function getAdvancePayment(db, shopId, id) {
  const r = db.prepare(`${PAYMENT_SELECT} WHERE x.shop_id = ? AND x.advance_id = ? AND x.kind = 'RETURN'`).get(shopId, id);
  if (!r) fail(404, "Payment not found.", "PAYMENT_NOT_FOUND");
  return mapPayment(r);
}

/** Recent payments (advance given back), newest first. */
export function listAdvancePayments(shopId, limit = 50) {
  const db = getDb();
  if (!hasAdvanceSchema(db)) return [];
  return db.prepare(`${PAYMENT_SELECT} WHERE x.shop_id = ? AND x.kind = 'RETURN' ORDER BY x.created_at DESC LIMIT ?`)
    .all(shopId, Math.min(200, Number(limit) || 50)).map(mapPayment);
}

/** Customers who have advance now (optionally filtered by name / phone / C-no). */
export function listAdvanceCustomers(shopId, q = "") {
  const db = getDb();
  const bal = [...advanceBalances(db, shopId, null).entries()].filter(([, n]) => n > 0);
  if (!bal.length) return [];
  const ids = bal.map(([id]) => id);
  const info = new Map(db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers
      WHERE shop_id = ? AND customer_id IN (${ids.map(() => "?").join(",")})`).all(shopId, ...ids).map((c) => [c.customer_id, c]));
  const term = String(q || "").trim().toLowerCase();
  const digits = term.replace(/\D/g, "");
  return bal.map(([customerId, n]) => {
    const c = info.get(customerId) || {};
    return { customerId, name: c.name || "", phone: c.phone || "",
      customerCode: c.customer_no != null ? formatCustomerCode(c.customer_no) : "", advanceCents: n };
  }).filter((c) => !term || c.name.toLowerCase().includes(term) || (digits && String(c.phone).includes(digits)) ||
      c.customerCode.toLowerCase().replace("-", "").includes(term.replace("-", "")))
    .sort((a, b) => b.advanceCents - a.advanceCents);
}

/** Admin cancels a payment: the money goes back to the customer's advance. */
export function cancelAdvancePayment(shopId, paymentId, input, actor) {
  const reason = String(input?.reason || "").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Write the reason for cancelling this payment.", "REASON_REQUIRED");
  const db = getDb();
  db.transaction(() => {
    const r = db.prepare(`SELECT * FROM customer_advances WHERE shop_id = ? AND advance_id = ? AND kind = 'RETURN'`).get(shopId, paymentId);
    if (!r) fail(404, "Payment not found.", "PAYMENT_NOT_FOUND");
    if ((r.status || "ACTIVE") !== "ACTIVE") fail(409, "This payment is already cancelled.", "PAYMENT_CANCELLED");
    db.prepare(`UPDATE customer_advances SET status = 'CANCELLED', cancelled_by_user_id = ?, cancelled_at = ?, cancel_reason = ?
      WHERE advance_id = ?`).run(actor.userId || "", nowIso(), reason, paymentId);
    recordAudit({ actorRole: actor.role || "", actorUserId: actor.userId || "", action: "advance.return.cancel",
      entityType: "customer_advance", entityId: paymentId,
      detail: { shopId, paymentNo: formatPaymentNo(r.payment_no), reason, amountCents: r.amount_cents } });
  }).immediate();
  return { ok: true };
}

/** Print (or print again) a payment voucher. */
export function printAdvancePayment(shopId, paymentId) {
  const db = getDb();
  const payment = getAdvancePayment(db, shopId, paymentId);
  if (payment.status !== "ACTIVE") fail(409, "This payment is cancelled.", "PAYMENT_CANCELLED");
  return enqueuePaymentPrint(db, shopId, payment);
}

function enqueuePaymentPrint(db, shopId, payment) {
  // A print job belongs to an order: use the bill the advance came from (or the customer's last bill).
  const orderId =
    db.prepare(`SELECT source_order_id AS id FROM customer_advances WHERE shop_id = ? AND customer_id = ? AND source_order_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`).get(shopId, payment.customerId)?.id ||
    db.prepare(`SELECT order_id AS id FROM orders WHERE tenant_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 1`).get(shopId, payment.customerId)?.id ||
    db.prepare(`SELECT order_id AS id FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1`).get(shopId)?.id;
  if (!orderId) throw new Error("No bill to attach the voucher print to.");
  const printer =
    db.prepare(`SELECT p.* FROM station_printers sp JOIN printers p ON p.printer_id = sp.printer_id
      WHERE sp.station_id = 'station_cashier' AND p.is_active = 1 LIMIT 1`).get() ||
    db.prepare(`SELECT * FROM printers WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1`).get();
  if (!printer) throw new Error("No active printer for vouchers.");
  const shop = getShopSettings(shopId);
  const payload = {
    advancePayment: { ...payment, advanceLeftCents: advanceBalance(db, shopId, payment.customerId) },
    shopDisplayName: shop.displayName,
    restaurantDisplayName: shop.displayName,
    shopLegalName: shop.legalName || "",
    addressText: shop.addressText || "",
    phone: shop.phone || "",
    currencyCode: shop.currencyCode,
    currencyLabel: shop.currencyLabel,
    currencyDecimals: shop.currencyDecimals,
    totalCents: payment.totalCents,
    receipt: shop.receipt,
    stationName: "CASHIER",
    orderNumber: payment.paymentNo,
    ticketId: payment.paymentNo,
  };
  const jobId = newId("job");
  const ts = nowIso();
  db.prepare(
    `INSERT INTO print_jobs (job_id, tenant_id, order_id, station_id, printer_id, ticket_revision, job_type,
       idempotency_key, payload_snapshot, status, attempt_count, last_error, is_reprint, created_at, updated_at)
     VALUES (?, ?, ?, 'station_cashier', ?, 1, 'CASHIER', ?, ?, 'PENDING', 0, NULL, 0, ?, ?)`
  ).run(jobId, shopId, orderId, printer.printer_id, `advance-payment::${payment.paymentId}::${ts}`, JSON.stringify(payload), ts, ts);
  db.prepare(
    `INSERT INTO print_job_events (event_id, job_id, from_status, to_status, note, created_at) VALUES (?, ?, NULL, 'PENDING', ?, ?)`
  ).run(newId("evt"), jobId, `Payment voucher ${payment.paymentNo}`, ts);
  return { ok: true, jobId };
}

/**
 * Every advance movement, newest first. Optional date range (business date, inclusive)
 * and customer. Each row: { at, businessDate, customerId, kind, label, ref, cashCents,
 * bankCents, amountCents (signed), by }.
 */
export function listAdvanceMovements(db, shopId, { from = "", to = "", customerId = "", limit = 2000 } = {}) {
  if (!hasAdvanceSchema(db)) return [];
  const rows = [];
  const inRange = (d) => (!from || d >= from) && (!to || d <= to);
  const cust = customerId ? " AND x.customer_id = ?" : "";
  const cArg = customerId ? [customerId] : [];
  const userName = `COALESCE(NULLIF(u.full_name,''), u.username, '')`;
  for (const r of db.prepare(`SELECT x.*, o.order_number, ${userName} AS by_name, b.display_name AS bank_display, b.bank_name
      FROM customer_advances x
      LEFT JOIN orders o ON o.order_id = x.source_order_id
      LEFT JOIN staff_users u ON u.user_id = x.created_by_user_id
      LEFT JOIN shop_bank_accounts b ON b.account_id = x.bank_account_id
      WHERE x.shop_id = ? AND COALESCE(x.status,'ACTIVE') = 'ACTIVE'${cust}`).all(shopId, ...cArg)) {
    const day = r.business_date || String(r.created_at).slice(0, 10);
    if (!inRange(day)) continue;
    const isIn = r.kind === "IN";
    rows.push({ at: r.created_at, businessDate: day, customerId: r.customer_id,
      kind: isIn ? "RECEIVED" : "RETURNED",
      label: (isIn ? "Received (extra paid)" : "Returned to customer")
        + (Number(r.bank_cents) > 0 ? ` · Bank${r.bank_name || r.bank_display ? ` ${String(r.bank_name || r.bank_display).trim()}` : ""}` : " · Cash"),
      ref: isIn ? r.order_number || "" : formatPaymentNo(r.payment_no), cashCents: Number(r.cash_cents), bankCents: Number(r.bank_cents),
      bankAccountId: r.bank_account_id || "",
      bankShort: String(r.bank_name || r.bank_display || "").trim(),
      amountCents: isIn ? Number(r.amount_cents) : -Number(r.amount_cents), note: r.note || "", by: r.by_name || "" });
  }
  if (hasTable(db, "customer_store_credits")) {
    for (const r of db.prepare(`SELECT x.*, o.order_number, COALESCE(o.business_date, substr(x.created_at,1,10)) AS day, ${userName} AS by_name
        FROM customer_store_credits x
        LEFT JOIN orders o ON o.order_id = x.source_order_id
        LEFT JOIN staff_users u ON u.user_id = x.created_by_user_id
        WHERE x.shop_id = ?${cust}`).all(shopId, ...cArg)) {
      if (!inRange(r.day)) continue;
      rows.push({ at: r.created_at, businessDate: r.day, customerId: r.customer_id, kind: "VOID_REFUND",
        label: "Kept from cancelled bill", ref: r.order_number || "", cashCents: 0, bankCents: 0, bankShort: "",
        amountCents: Number(r.amount_cents), note: r.note || "", by: r.by_name || "" });
    }
  }
  for (const [cid, o] of openingBalances(db, shopId, "PAY", customerId ? [customerId] : null)) {
    if (!inRange(o.asOfDate)) continue;
    rows.push({ at: `${o.asOfDate}T00:00:00.000Z`, businessDate: o.asOfDate, customerId: cid, kind: "OPENING",
      label: "Opening balance", ref: "", cashCents: 0, bankCents: 0, bankShort: "",
      amountCents: o.amountCents, note: "", by: "" });
  }
  const custA = customerId ? " AND a.advance_customer_id = ?" : "";
  for (const r of db.prepare(`SELECT a.created_at, a.advance_customer_id, a.advance_cents, o.order_number,
        COALESCE(o.business_date, substr(a.created_at,1,10)) AS day, ${userName} AS by_name
      FROM order_payment_allocations a
      JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
      LEFT JOIN staff_users u ON u.user_id = a.created_by_user_id
      WHERE a.shop_id = ? AND a.advance_cents > 0 AND o.status <> 'VOID'${custA}`).all(shopId, ...cArg)) {
    if (!inRange(r.day)) continue;
    rows.push({ at: r.created_at, businessDate: r.day, customerId: r.advance_customer_id, kind: "USED_BILL",
      label: "Used on bill", ref: r.order_number || "", cashCents: 0, bankCents: 0, bankShort: "",
      amountCents: -Number(r.advance_cents), note: "", by: r.by_name || "" });
  }
  const custR = customerId ? " AND r.customer_id = ?" : "";
  for (const r of db.prepare(`SELECT r.created_at, r.customer_id, r.advance_cents, r.receipt_no, r.business_date, ${userName} AS by_name
      FROM credit_receipts r LEFT JOIN staff_users u ON u.user_id = r.created_by_user_id
      WHERE r.shop_id = ? AND r.status = 'ACTIVE' AND r.advance_cents > 0${custR}`).all(shopId, ...cArg)) {
    const day = r.business_date || String(r.created_at).slice(0, 10);
    if (!inRange(day)) continue;
    rows.push({ at: r.created_at, businessDate: day, customerId: r.customer_id, kind: "USED_RECEIPT",
      label: "Used on credit receipt", ref: `R-${String(r.receipt_no).padStart(5, "0")}`, cashCents: 0, bankCents: 0,
      bankShort: "", amountCents: -Number(r.advance_cents), note: "", by: r.by_name || "" });
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return rows.slice(0, limit);
}

/** Customer page: balance + history. */
export function getCustomerAdvance(shopId, customerId) {
  const db = getDb();
  const c = db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers WHERE shop_id=? AND customer_id=?`).get(shopId, customerId);
  if (!c) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
  return {
    customer: { customerId: c.customer_id, name: c.name || "", phone: c.phone || "",
      customerCode: c.customer_no != null ? formatCustomerCode(c.customer_no) : "" },
    balanceCents: advanceBalance(db, shopId, customerId),
    history: listAdvanceMovements(db, shopId, { customerId, limit: 200 }),
  };
}

/**
 * Advance report for a business-date range: opening, received, used, returned,
 * closing, every movement, and each customer's balance now.
 */
export function advanceReport(db, shopId, from, to) {
  const all = listAdvanceMovements(db, shopId, { limit: 1e9 });
  const sum = (list, kinds) => list.filter((r) => kinds.includes(r.kind)).reduce((n, r) => n + r.amountCents, 0);
  const before = all.filter((r) => r.businessDate < from);
  const inside = all.filter((r) => r.businessDate >= from && r.businessDate <= to);
  const opening = before.reduce((n, r) => n + r.amountCents, 0);
  const received = sum(inside, ["RECEIVED", "VOID_REFUND"]);
  const receivedCash = inside.filter((r) => r.kind === "RECEIVED").reduce((n, r) => n + r.cashCents, 0);
  const receivedBank = inside.filter((r) => r.kind === "RECEIVED").reduce((n, r) => n + r.bankCents, 0);
  const usedBills = -sum(inside, ["USED_BILL"]);
  const usedReceipts = -sum(inside, ["USED_RECEIPT"]);
  const returned = -sum(inside, ["RETURNED"]);
  const returnedCash = inside.filter((r) => r.kind === "RETURNED").reduce((n, r) => n + r.cashCents, 0);
  const returnedBank = inside.filter((r) => r.kind === "RETURNED").reduce((n, r) => n + r.bankCents, 0);
  const ids = [...new Set(all.map((r) => r.customerId).filter(Boolean))];
  const names = new Map();
  if (ids.length) {
    for (const c of db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers
        WHERE shop_id=? AND customer_id IN (${ids.map(() => "?").join(",")})`).all(shopId, ...ids)) {
      names.set(c.customer_id, { name: c.name || "", phone: c.phone || "",
        customerCode: c.customer_no != null ? formatCustomerCode(c.customer_no) : "" });
    }
  }
  const named = (r) => ({ ...r, ...(names.get(r.customerId) || { name: "", phone: "", customerCode: "" }) });
  const balances = advanceBalances(db, shopId, null);
  return {
    openingCents: opening,
    receivedCents: received,
    receivedCashCents: receivedCash,
    receivedBankCents: receivedBank,
    usedOnBillsCents: usedBills,
    usedOnReceiptsCents: usedReceipts,
    returnedCents: returned,
    returnedCashCents: returnedCash,
    returnedBankCents: returnedBank,
    // Opening balances (to pay) dated inside the range: not money received.
    openingSetCents: sum(inside, ["OPENING"]),
    closingCents: opening + inside.reduce((n, r) => n + r.amountCents, 0),
    movements: inside.map(named),
    customers: [...balances.entries()].filter(([, n]) => n !== 0)
      .map(([customerId, n]) => ({ customerId, balanceCents: n, ...(names.get(customerId) || {}) }))
      .sort((a, b) => b.balanceCents - a.balanceCents),
  };
}
