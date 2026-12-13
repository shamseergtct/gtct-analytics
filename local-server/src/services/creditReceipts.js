/**
 * Credit receipts — collect money from a credit customer against their open
 * credit bills (oldest first, or bills the cashier ticks). Cash or bank.
 * Prints a PAYMENT RECEIPT. Admin can cancel a receipt (history kept).
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { getBusinessShift } from "./businessShifts.js";
import { getShopSettings } from "./shopSettings.js";
import { formatCustomerCode } from "./customers.js";
import { log } from "../util/logger.js";
import { advanceBalance, advanceBalances, requireAdvance } from "./customerAdvances.js";
import { isOpeningOrderId, openingBalances, openingCollected, openingOrderId } from "./customerOpening.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function safeAdvance(db, shopId, customerId) {
  try {
    return advanceBalance(db, shopId, customerId);
  } catch {
    return 0;
  }
}

export function formatReceiptNo(n) {
  return n == null ? "" : `R-${String(n).padStart(5, "0")}`;
}

/** Collected (active receipts) per order, for a set of orders. */
function receivedByOrder(db, shopId, orderIds) {
  const map = new Map();
  if (!orderIds.length) return map;
  const marks = orderIds.map(() => "?").join(",");
  for (const r of db
    .prepare(
      `SELECT l.order_id, SUM(l.amount_cents) AS cents FROM credit_receipt_lines l
       JOIN credit_receipts r ON r.receipt_id = l.receipt_id
       WHERE +r.shop_id = ? AND r.status = 'ACTIVE' AND l.order_id IN (${marks})
       GROUP BY l.order_id`
    )
    .all(shopId, ...orderIds)) {
    map.set(r.order_id, Number(r.cents || 0));
  }
  return map;
}

/** Credit collected so far on one order (active receipts). */
export function creditCollectedForOrder(db, shopId, orderId) {
  try {
    return receivedByOrder(db, shopId, [orderId]).get(orderId) || 0;
  } catch {
    return 0;
  }
}

/** Every bill a customer has on credit, with how much is collected / still open. */
function creditBills(db, shopId, customerId) {
  const rows = db
    .prepare(
      `SELECT o.order_id, o.order_number, o.token_number, o.business_date, o.created_at,
              o.total_cents, o.currency_code, o.order_type_name, o.order_type,
              SUM(a.credit_cents) AS credit_cents
       FROM order_payment_allocations a
       JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
       WHERE a.shop_id = ? AND a.credit_customer_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN'
       GROUP BY o.order_id
       ORDER BY COALESCE(o.business_date, substr(o.created_at, 1, 10)), o.created_at`
    )
    .all(shopId, customerId);
  // Opening balance "to collect": the customer's oldest open item, settled first.
  const ob = openingBalances(db, shopId, "COLLECT", [customerId]).get(customerId);
  if (ob) {
    rows.unshift({ order_id: openingOrderId(customerId), order_number: "Opening balance", token_number: null,
      business_date: ob.asOfDate, created_at: "", total_cents: ob.amountCents, currency_code: getShopSettings(shopId).currencyCode,
      order_type_name: "Opening balance", order_type: "", credit_cents: ob.amountCents });
  }
  const got = receivedByOrder(db, shopId, rows.map((r) => r.order_id));
  return rows.map((r) => {
    const credit = Number(r.credit_cents || 0);
    const received = Math.min(credit, got.get(r.order_id) || 0);
    return {
      orderId: r.order_id,
      orderNumber: r.order_number,
      tokenNumber: r.token_number == null ? null : Number(r.token_number),
      businessDate: r.business_date || String(r.created_at || "").slice(0, 10),
      orderType: r.order_type_name || r.order_type || "",
      totalCents: Number(r.total_cents || 0),
      creditCents: credit,
      receivedCents: received,
      openCents: credit - received,
      currencyCode: r.currency_code,
    };
  });
}

function receiptRows(db, shopId, where, params, limit = 50) {
  return db
    .prepare(
      `SELECT r.*, c.name AS customer_name, c.phone AS customer_phone, c.customer_no,
              b.display_name AS bank_display, b.bank_name,
              COALESCE(NULLIF(u.full_name, ''), u.username, '') AS created_by_name
       FROM credit_receipts r
       LEFT JOIN shop_customers c ON c.customer_id = r.customer_id AND c.shop_id = r.shop_id
       LEFT JOIN shop_bank_accounts b ON b.account_id = r.bank_account_id
       LEFT JOIN staff_users u ON u.user_id = r.created_by_user_id
       WHERE r.shop_id = ? ${where}
       ORDER BY r.created_at DESC LIMIT ${Number(limit) || 50}`
    )
    .all(shopId, ...params)
    .map((r) => mapReceipt(db, r));
}

function mapReceipt(db, r) {
  const lines = db
    .prepare(
      `SELECT l.order_id, l.amount_cents, o.order_number, o.token_number, o.business_date
       FROM credit_receipt_lines l LEFT JOIN orders o ON o.order_id = l.order_id
       WHERE l.receipt_id = ? ORDER BY o.created_at`
    )
    .all(r.receipt_id);
  return {
    receiptId: r.receipt_id,
    receiptNo: formatReceiptNo(r.receipt_no),
    customerId: r.customer_id,
    customerName: r.customer_name || "",
    customerPhone: r.customer_phone || "",
    customerCode: r.customer_no != null ? formatCustomerCode(r.customer_no) : "",
    businessDate: r.business_date,
    cashCents: Number(r.cash_cents || 0),
    bankCents: Number(r.bank_cents || 0),
    advanceCents: Number(r.advance_cents || 0),
    bankAccountId: r.bank_account_id || "",
    bankShort: String(r.bank_name || r.bank_display || "").trim(),
    // total_cents in the table is money received (cash + bank); the receipt also
    // covers the part paid from the customer's advance.
    totalCents: Number(r.total_cents || 0) + Number(r.advance_cents || 0),
    note: r.note || "",
    status: r.status,
    createdAt: r.created_at,
    createdBy: r.created_by_name || "",
    cancelledAt: r.cancelled_at || null,
    cancelReason: r.cancel_reason || "",
    lines: lines.map((l) => ({
      orderId: l.order_id,
      orderNumber: isOpeningOrderId(l.order_id) ? "Opening balance" : l.order_number || "",
      tokenNumber: l.token_number == null ? null : Number(l.token_number),
      businessDate: l.business_date || "",
      amountCents: Number(l.amount_cents || 0),
    })),
  };
}

export function getCustomerCredit(shopId, customerId) {
  const db = getDb();
  const c = db.prepare(`SELECT * FROM shop_customers WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId);
  if (!c) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
  const bills = creditBills(db, shopId, customerId);
  const shop = getShopSettings(shopId);
  return {
    customer: {
      customerId: c.customer_id,
      name: c.name || "",
      phone: c.phone || "",
      customerCode: formatCustomerCode(c.customer_no),
    },
    currencyCode: shop.currencyCode,
    currencyLabel: shop.currencyLabel,
    currencyDecimals: shop.currencyDecimals,
    openBills: bills.filter((b) => b.openCents > 0),
    totalCreditCents: bills.reduce((n, b) => n + b.creditCents, 0),
    totalReceivedCents: bills.reduce((n, b) => n + b.receivedCents, 0),
    totalOpenCents: bills.reduce((n, b) => n + b.openCents, 0),
    advanceCents: safeAdvance(db, shopId, customerId),
    receipts: receiptRows(db, shopId, "AND r.customer_id = ?", [customerId], 30),
  };
}

/**
 * input: { submissionId, cashCents, bankCents, bankAccountId, orderIds?, note, print }
 * Applies to the ticked orders (in order) or to the oldest open bills first.
 */
export function createCreditReceipt(shopId, customerId, input, actor) {
  const submissionId = String(input?.submissionId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submissionId)) fail(400, "A unique submission ID is required.", "SUBMISSION_REQUIRED");
  const cash = Number(input?.cashCents || 0);
  const bank = Number(input?.bankCents || 0);
  const advance = Number(input?.advanceCents || 0);
  if (![cash, bank, advance].every((n) => Number.isSafeInteger(n) && n >= 0)) fail(400, "Amounts must be whole minor units.", "INVALID_AMOUNT");
  const total = cash + bank + advance;
  if (total <= 0) fail(400, "Enter the amount received.", "EMPTY_RECEIPT");
  const bankAccountId = bank ? String(input?.bankAccountId || "").trim() : "";
  if (bank && !bankAccountId) fail(400, "Select a bank account.", "BANK_REQUIRED");
  const note = String(input?.note || "").trim().slice(0, 200);
  const db = getDb();
  let receiptId = "";
  const run = db.transaction(() => {
    const prev = db.prepare(`SELECT receipt_id FROM credit_receipts WHERE shop_id = ? AND submission_id = ?`).get(shopId, submissionId);
    if (prev) {
      receiptId = prev.receipt_id;
      return { replayed: true };
    }
    const customer = db.prepare(`SELECT customer_id FROM shop_customers WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId);
    if (!customer) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
    if (bank) {
      const b = db.prepare(`SELECT shop_id, account_type, is_active FROM shop_bank_accounts WHERE account_id = ?`).get(bankAccountId);
      if (!b || b.shop_id !== shopId || b.account_type !== "OPERATIONAL" || Number(b.is_active) !== 1)
        fail(400, "Choose an active operational bank account.", "BANK_NOT_OPERATIONAL");
    }
    let open = creditBills(db, shopId, customerId).filter((b) => b.openCents > 0);
    const picked = Array.isArray(input?.orderIds) ? input.orderIds.map(String) : [];
    if (picked.length) {
      const byId = new Map(open.map((b) => [b.orderId, b]));
      const chosen = picked.map((id) => byId.get(id)).filter(Boolean);
      if (chosen.length !== picked.length) fail(409, "A chosen bill is no longer open on credit. Refresh.", "BILL_NOT_OPEN");
      open = chosen;
    }
    if (advance) requireAdvance(db, shopId, customerId, advance);
    const due = open.reduce((n, b) => n + b.openCents, 0);
    if (!due) fail(409, "This customer has no open credit.", "NO_OPEN_CREDIT");
    if (total > due) fail(400, `Amount is more than the credit due (${due}).`, "OVER_DUE");
    const currency = open[0].currencyCode;
    const shiftInfo = getBusinessShift(shopId);
    const shift = shiftInfo.active;
    const businessDate = shift?.businessDate || shiftInfo.suggestedBusinessDate;
    const no = Number(db.prepare(`SELECT COALESCE(MAX(receipt_no), 0) AS n FROM credit_receipts WHERE shop_id = ?`).get(shopId).n) + 1;
    receiptId = newId("rcpt");
    db.prepare(
      `INSERT INTO credit_receipts (receipt_id, shop_id, receipt_no, customer_id, business_date, business_shift_id,
         currency_code, cash_cents, bank_cents, bank_account_id, total_cents, note, submission_id, status,
         created_by_user_id, created_at, advance_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`
    ).run(receiptId, shopId, no, customerId, businessDate, shift?.shiftId || null, currency,
      cash, bank, bankAccountId || null, cash + bank, note, submissionId, actor.userId || "", nowIso(), advance);
    let left = total;
    const ins = db.prepare(`INSERT INTO credit_receipt_lines (receipt_id, order_id, amount_cents) VALUES (?, ?, ?)`);
    const applied = [];
    for (const b of open) {
      if (left <= 0) break;
      const amt = Math.min(left, b.openCents);
      ins.run(receiptId, b.orderId, amt);
      applied.push({ orderId: b.orderId, amountCents: amt });
      left -= amt;
    }
    recordAudit({
      actorRole: actor.role || "",
      actorUserId: actor.userId || "",
      action: "credit.receipt.create",
      entityType: "credit_receipt",
      entityId: receiptId,
      detail: { shopId, customerId, receiptNo: formatReceiptNo(no), cash, bank, advance, bankAccountId: bankAccountId || null, applied, note },
    });
    return { replayed: false };
  });
  const out = run.immediate();
  const receipt = mapReceipt(db, db.prepare(`SELECT r.*, c.name AS customer_name, c.phone AS customer_phone, c.customer_no,
      b.display_name AS bank_display, b.bank_name, COALESCE(NULLIF(u.full_name,''), u.username, '') AS created_by_name
    FROM credit_receipts r LEFT JOIN shop_customers c ON c.customer_id = r.customer_id AND c.shop_id = r.shop_id
    LEFT JOIN shop_bank_accounts b ON b.account_id = r.bank_account_id LEFT JOIN staff_users u ON u.user_id = r.created_by_user_id
    WHERE r.receipt_id = ?`).get(receiptId));
  let print = null;
  if (input?.print && !out.replayed) {
    try {
      print = enqueueReceiptPrint(db, shopId, receipt, getCustomerCredit(shopId, customerId).totalOpenCents);
    } catch (err) {
      log.error("Credit receipt print failed", { receiptId, error: err instanceof Error ? err.message : String(err) });
      print = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: true, replayed: out.replayed, receipt, print, balance: getCustomerCredit(shopId, customerId).totalOpenCents };
}

export function cancelCreditReceipt(shopId, receiptId, input, actor) {
  const reason = String(input?.reason || "").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Write the reason for cancelling this receipt.", "REASON_REQUIRED");
  const db = getDb();
  db.transaction(() => {
    const r = db.prepare(`SELECT * FROM credit_receipts WHERE shop_id = ? AND receipt_id = ?`).get(shopId, receiptId);
    if (!r) fail(404, "Receipt not found.", "RECEIPT_NOT_FOUND");
    if (r.status !== "ACTIVE") fail(409, "This receipt is already cancelled.", "RECEIPT_CANCELLED");
    db.prepare(
      `UPDATE credit_receipts SET status = 'CANCELLED', cancelled_by_user_id = ?, cancelled_at = ?, cancel_reason = ? WHERE receipt_id = ?`
    ).run(actor.userId || "", nowIso(), reason, receiptId);
    recordAudit({
      actorRole: actor.role || "",
      actorUserId: actor.userId || "",
      action: "credit.receipt.cancel",
      entityType: "credit_receipt",
      entityId: receiptId,
      detail: { shopId, receiptNo: formatReceiptNo(r.receipt_no), reason, totalCents: r.total_cents },
    });
  })();
  return { ok: true };
}

/** Receipts collected in a report range (for Reports). */
export function listReceiptsInRange(shopId, from, to, shiftId = "") {
  const db = getDb();
  try {
    if (shiftId) return receiptRows(db, shopId, "AND r.business_shift_id = ?", [shiftId], 1000);
    return receiptRows(db, shopId, "AND r.business_date >= ? AND r.business_date <= ?", [from, to], 1000);
  } catch {
    return [];
  }
}

function enqueueReceiptPrint(db, shopId, receipt, balanceCents) {
  const firstOrder = receipt.lines[0]?.orderId;
  if (!firstOrder) return null;
  const printer =
    db.prepare(`SELECT p.* FROM station_printers sp JOIN printers p ON p.printer_id = sp.printer_id
      WHERE sp.station_id = 'station_cashier' AND p.is_active = 1 LIMIT 1`).get() ||
    db.prepare(`SELECT * FROM printers WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1`).get();
  if (!printer) throw new Error("No active printer for receipts.");
  const shop = getShopSettings(shopId);
  const payload = {
    creditReceipt: { ...receipt, balanceCents, advanceLeftCents: safeAdvance(db, shopId, receipt.customerId) },
    shopDisplayName: shop.displayName,
    restaurantDisplayName: shop.displayName,
    shopLegalName: shop.legalName || "",
    addressText: shop.addressText || "",
    phone: shop.phone || "",
    currencyCode: shop.currencyCode,
    currencyLabel: shop.currencyLabel,
    currencyDecimals: shop.currencyDecimals,
    totalCents: receipt.totalCents,
    receipt: shop.receipt,
    stationName: "CASHIER",
    orderNumber: receipt.receiptNo,
    ticketId: receipt.receiptNo,
  };
  const jobId = newId("job");
  const ts = nowIso();
  db.prepare(
    `INSERT INTO print_jobs (job_id, tenant_id, order_id, station_id, printer_id, ticket_revision, job_type,
       idempotency_key, payload_snapshot, status, attempt_count, last_error, is_reprint, created_at, updated_at)
     VALUES (?, ?, ?, 'station_cashier', ?, 1, 'CASHIER', ?, ?, 'PENDING', 0, NULL, 0, ?, ?)`
  ).run(jobId, shopId, firstOrder, printer.printer_id, `credit-receipt::${receipt.receiptId}::${ts}`, JSON.stringify(payload), ts, ts);
  db.prepare(
    `INSERT INTO print_job_events (event_id, job_id, from_status, to_status, note, created_at) VALUES (?, ?, NULL, 'PENDING', ?, ?)`
  ).run(newId("evt"), jobId, `Payment receipt ${receipt.receiptNo}`, ts);
  return { ok: true, jobId };
}

/** Open credit per customer (for customer lists): Map customerId -> cents. */
export function creditOpenByCustomer(shopId, customerIds) {
  const out = new Map();
  if (!customerIds.length) return out;
  const db = getDb();
  try {
    const marks = customerIds.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT a.credit_customer_id AS cid, SUM(a.credit_cents) AS credit,
                COALESCE((SELECT SUM(l.amount_cents) FROM credit_receipt_lines l
                  JOIN credit_receipts r ON r.receipt_id = l.receipt_id AND r.status = 'ACTIVE'
                  JOIN orders o2 ON o2.order_id = l.order_id
                  WHERE r.shop_id = a.shop_id AND r.customer_id = a.credit_customer_id AND o2.status = 'OPEN'), 0) AS received
         FROM order_payment_allocations a
         JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
         WHERE a.shop_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN' AND a.credit_customer_id IN (${marks})
         GROUP BY a.credit_customer_id`
      )
      .all(shopId, ...customerIds);
    for (const r of rows) out.set(r.cid, Math.max(0, Number(r.credit || 0) - Number(r.received || 0)));
    // Opening balances still to collect.
    const ob = openingBalances(db, shopId, "COLLECT", customerIds);
    const got = openingCollected(db, shopId, [...ob.keys()]);
    for (const [cid, o] of ob) out.set(cid, (out.get(cid) || 0) + Math.max(0, o.amountCents - (got.get(cid) || 0)));
  } catch {
    /* older DB */
  }
  return out;
}

/** Receipts page: customers who owe credit (search by name / phone / C-no). */
export function listCreditCustomers(shopId, q = "") {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.credit_customer_id AS cid, COUNT(DISTINCT a.order_id) AS bills, SUM(a.credit_cents) AS credit,
              MIN(COALESCE(o.business_date, substr(o.created_at, 1, 10))) AS oldest
       FROM order_payment_allocations a
       JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
       WHERE a.shop_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN' AND a.credit_customer_id IS NOT NULL
       GROUP BY a.credit_customer_id`
    )
    .all(shopId);
  // Customers with an opening balance to collect count too.
  const obAll = openingBalances(db, shopId, "COLLECT");
  for (const [cid, o] of obAll) {
    const r = rows.find((x) => x.cid === cid);
    if (r) {
      r.credit = Number(r.credit || 0) + o.amountCents;
      r.bills = Number(r.bills || 0) + 1;
      if (o.asOfDate < String(r.oldest || "9999")) r.oldest = o.asOfDate;
    } else rows.push({ cid, bills: 1, credit: o.amountCents, oldest: o.asOfDate });
  }
  const ids = rows.map((r) => r.cid);
  const open = creditOpenByCustomer(shopId, ids);
  const cust = new Map();
  if (ids.length) {
    const marks = ids.map(() => "?").join(",");
    for (const c of db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers WHERE shop_id = ? AND customer_id IN (${marks})`).all(shopId, ...ids)) {
      cust.set(c.customer_id, c);
    }
  }
  const lastReceipt = new Map(
    db.prepare(`SELECT customer_id, MAX(created_at) AS at FROM credit_receipts WHERE shop_id = ? AND status = 'ACTIVE' GROUP BY customer_id`)
      .all(shopId).map((r) => [r.customer_id, r.at])
  );
  let advances = new Map();
  try { advances = advanceBalances(db, shopId, ids); } catch { /* older DB */ }
  const term = String(q || "").trim().toLowerCase();
  const digits = term.replace(/\D/g, "");
  return rows
    .map((r) => {
      const c = cust.get(r.cid) || {};
      return {
        customerId: r.cid,
        customerCode: formatCustomerCode(c.customer_no),
        name: c.name || "",
        phone: c.phone || "",
        openCents: open.get(r.cid) || 0,
        creditCents: Number(r.credit || 0),
        billCount: Number(r.bills || 0),
        oldestBillDate: r.oldest || "",
        lastReceiptAt: lastReceipt.get(r.cid) || null,
        advanceCents: Math.max(0, advances.get(r.cid) || 0),
      };
    })
    .filter((r) => {
      if (!term) return r.openCents > 0;
      const hay = `${r.customerCode} ${r.name} ${r.phone}`.toLowerCase();
      return hay.includes(term) || (digits.length >= 3 && r.phone.replace(/\D/g, "").includes(digits));
    })
    .sort((a, b) => b.openCents - a.openCents || a.name.localeCompare(b.name));
}

/** Recent receipts (Receipts page). */
export function listRecentReceipts(shopId, limit = 50) {
  return receiptRows(getDb(), shopId, "", [], Math.min(200, Number(limit) || 50));
}

/** Print (or print again) a receipt. */
export function printCreditReceipt(shopId, receiptId) {
  const db = getDb();
  const row = db.prepare(`SELECT r.*, c.name AS customer_name, c.phone AS customer_phone, c.customer_no,
      b.display_name AS bank_display, b.bank_name, COALESCE(NULLIF(u.full_name,''), u.username, '') AS created_by_name
    FROM credit_receipts r LEFT JOIN shop_customers c ON c.customer_id = r.customer_id AND c.shop_id = r.shop_id
    LEFT JOIN shop_bank_accounts b ON b.account_id = r.bank_account_id LEFT JOIN staff_users u ON u.user_id = r.created_by_user_id
    WHERE r.shop_id = ? AND r.receipt_id = ?`).get(shopId, receiptId);
  if (!row) fail(404, "Receipt not found.", "RECEIPT_NOT_FOUND");
  if (row.status !== "ACTIVE") fail(409, "This receipt is cancelled.", "RECEIPT_CANCELLED");
  const receipt = mapReceipt(db, row);
  return enqueueReceiptPrint(db, shopId, receipt, getCustomerCredit(shopId, row.customer_id).totalOpenCents);
}
