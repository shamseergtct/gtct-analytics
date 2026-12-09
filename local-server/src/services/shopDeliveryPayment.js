/**
 * Shop marks a delivery delivered AND says how it was paid (Orders card and
 * Rider cash → Pending delivery), or sets the payment later for a bill that
 * was marked delivered without one ("Payment not set" in Rider cash).
 *
 *   RIDER_CASH  the rider has the cash → his Rider cash collection
 *   SHOP_CASH   paid at the counter    → normal shop cash payment
 *   BANK        Benefit / transfer     → normal shop bank payment
 *   CREDIT      customer's account     → normal credit
 *   SPLIT       amounts for each of the above (must add up to what is due)
 *
 * Shop money / credit goes through recordPaymentAllocation (the normal payment),
 * the rider's cash part is written as the rider's payment report (entered by
 * the shop), so Rider cash, reports and the rider app all read the usual records.
 * Everything runs in one transaction: either all of it is saved or nothing.
 */
import { createHash } from "node:crypto";
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { readAllocationSummary, recordPaymentAllocation } from "./paymentAllocations.js";
import { shopMarkDelivered, readDeliveryLifecycle } from "./deliveryLifecycle.js";

const MODES = new Set(["RIDER_CASH", "SHOP_CASH", "BANK", "CREDIT", "SPLIT"]);

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function shopGuard(actor) {
  if (!actor?.userId || !["admin", "cashier"].includes(actor?.role) ||
      !(actor.permissions || []).includes("sales.orders.view")) {
    fail(403, "Cashier/Admin order permission required.", "SHOP_FORBIDDEN");
  }
}

function has(db, sql, ...params) {
  try {
    return Boolean(db.prepare(sql).get(...params));
  } catch {
    return false;
  }
}

function deliveryOrder(db, shopId, orderId) {
  const id = String(orderId || "").trim();
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(id)) fail(404, "Order not found.", "ORDER_NOT_FOUND");
  const o = db.prepare(
    `SELECT o.*, c.driver_user_id,
            COALESCE(NULLIF(u.full_name, ''), u.username, c.driver_user_id) AS rider_name,
            sc.name AS cust_name
     FROM orders o
     LEFT JOIN order_delivery_claims c ON c.shop_id = o.tenant_id AND c.order_id = o.order_id
     LEFT JOIN staff_users u ON u.shop_id = c.shop_id AND u.user_id = c.driver_user_id
     LEFT JOIN shop_customers sc ON sc.shop_id = o.tenant_id AND sc.customer_id = o.customer_id
     WHERE o.tenant_id = ? AND o.order_id = ?`
  ).get(shopId, id);
  if (!o) fail(404, "Order not found.", "ORDER_NOT_FOUND");
  if (Number(o.is_test) !== 1 || o.status !== "OPEN" || o.fulfillment_behavior !== "DELIVERY") {
    fail(409, "Only open TEST delivery orders can be updated.", "TEST_DELIVERY_REQUIRED");
  }
  if (!o.driver_user_id) fail(409, "Give this order to a rider first.", "NOT_ACCEPTED");
  return o;
}

/** What is still open on the bill, and whether the shop may choose a payment. */
function paymentState(db, shopId, o) {
  const total = Number(o.total_cents || 0);
  const report = db.prepare(
    `SELECT report_type, amount_cents, cash_cents, shop_paid_cents, credit_cents, version, entered_by_role
     FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`
  ).get(shopId, o.order_id) || null;
  const summary = readAllocationSummary(db, shopId, o.order_id, total, { lenient: true });
  const legacyCredit =
    has(db, `SELECT 1 FROM delivery_shop_credit_authorizations WHERE shop_id = ? AND order_id = ? AND state = 'APPROVED'`, shopId, o.order_id) ||
    has(db, `SELECT 1 FROM delivery_credit_reviews WHERE shop_id = ? AND order_id = ? AND decision = 'CREDIT_APPROVED'`, shopId, o.order_id);
  const dueMinor = report || legacyCredit ? 0 : Math.max(0, summary.unallocatedCents);
  return { total, report, summary, legacyCredit, dueMinor };
}

/** Delivery payment window: what is due and which choices make sense. */
export function readDeliveryPaymentOptions(shopId, orderId, actor) {
  shopGuard(actor);
  const db = getDb();
  const o = deliveryOrder(db, shopId, orderId);
  const st = paymentState(db, shopId, o);
  const life = readDeliveryLifecycle(db, shopId, o.order_id);
  let bankAccounts = [];
  try {
    bankAccounts = db.prepare(
      `SELECT account_id, COALESCE(NULLIF(display_name, ''), bank_name, account_id) AS name
       FROM shop_bank_accounts WHERE shop_id = ? AND account_type = 'OPERATIONAL' AND is_active = 1
       ORDER BY name`
    ).all(shopId).map((r) => ({ accountId: r.account_id, name: r.name }));
  } catch {
    bankAccounts = db.prepare(
      `SELECT account_id FROM shop_bank_accounts WHERE shop_id = ? AND account_type = 'OPERATIONAL' AND is_active = 1`
    ).all(shopId).map((r) => ({ accountId: r.account_id, name: r.account_id }));
  }
  return {
    orderId: o.order_id,
    orderNumber: o.order_number,
    tokenNumber: o.token_number == null || o.token_number === "" ? null : Number(o.token_number),
    customerId: o.customer_id || "",
    customerName: o.cust_name || o.customer_name || "",
    blockNumber: o.block_number || "",
    riderUserId: o.driver_user_id,
    riderName: o.rider_name || "",
    totalMinor: st.total,
    dueMinor: st.dueMinor,
    shopPaidMinor: st.summary.paidCents,
    creditMinor: st.summary.creditCents,
    riderReport: st.report
      ? {
          type: st.report.report_type,
          cashMinor: st.report.report_type === "CASH_WITH_BOY" ? Number(st.report.amount_cents) : Number(st.report.cash_cents || 0),
          byShop: ["admin", "cashier"].includes(String(st.report.entered_by_role || "")),
        }
      : null,
    legacyCredit: st.legacyCredit,
    currencyCode: o.currency_code || "BHD",
    currencyDecimals: o.currency_decimals == null ? 3 : Number(o.currency_decimals),
    deliveryStatus: life.status,
    deliveryVersion: life.version,
    bankAccounts,
  };
}

/** payment → { rider, cash, bank, credit } in minor units; must add up to `due`. */
function splitFor(payment, due) {
  const mode = String(payment?.mode || "").toUpperCase();
  if (!MODES.has(mode)) fail(400, "Choose how this bill was paid.", "PAYMENT_REQUIRED");
  if (mode === "RIDER_CASH") return { mode, rider: due, cash: 0, bank: 0, credit: 0 };
  if (mode === "SHOP_CASH") return { mode, rider: 0, cash: due, bank: 0, credit: 0 };
  if (mode === "BANK") return { mode, rider: 0, cash: 0, bank: due, credit: 0 };
  if (mode === "CREDIT") return { mode, rider: 0, cash: 0, bank: 0, credit: due };
  const part = (k) => {
    const n = payment?.[k] ?? 0;
    if (!Number.isSafeInteger(n) || n < 0) fail(400, "Amounts must be whole, non-negative minor units.", "INVALID_SPLIT");
    return n;
  };
  const s = { mode, rider: part("riderCashMinor"), cash: part("shopCashMinor"), bank: part("bankMinor"), credit: part("creditMinor") };
  if (s.rider + s.cash + s.bank + s.credit !== due) {
    fail(409, "The amounts must add up to what is due on the bill.", "SPLIT_TOTAL_MISMATCH");
  }
  if ([s.rider, s.cash, s.bank, s.credit].filter((n) => n > 0).length < 2) {
    fail(400, "Multiple payment needs at least two parts.", "INVALID_SPLIT");
  }
  return s;
}

function recordPaymentInTx(db, shopId, o, st, payment, actor) {
  const due = st.dueMinor;
  if (due <= 0) return { recorded: false, reason: st.report ? "RIDER_REPORTED" : "ALREADY_SETTLED" };
  const s = splitFor(payment, due);
  const shopPart = s.cash + s.bank + s.credit;
  if (shopPart > 0) {
    if (s.credit > 0 && !o.customer_id) {
      fail(409, "Add the customer to this bill to put it on credit.", "CREDIT_CUSTOMER_REQUIRED");
    }
    const bankAccountId = s.bank > 0 ? String(payment?.bankAccountId || "").trim() : "";
    if (s.bank > 0 && !bankAccountId) fail(400, "Choose the bank account.", "BANK_REQUIRED");
    const submissionId = `dlv_${createHash("sha256")
      .update(`${shopId}|${o.order_id}|${due}|${s.cash}|${s.bank}|${s.credit}|${s.rider}|${Number(st.summary.allocationCount)}`)
      .digest("hex")
      .slice(0, 40)}`;
    recordPaymentAllocation(
      shopId,
      o.order_id,
      {
        submissionId,
        cashCents: s.cash,
        bankCents: s.bank,
        creditCents: s.credit,
        ...(s.bank ? { bankAccountId } : {}),
        ...(s.credit ? { creditCustomerId: o.customer_id } : {}),
        currencyCode: o.currency_code,
        printCashier: false,
      },
      actor
    );
  }
  if (s.rider > 0) {
    const after = readAllocationSummary(db, shopId, o.order_id, st.total);
    const full = s.rider === st.total;
    const at = nowIso();
    db.prepare(
      `INSERT INTO delivery_order_payment_reports
        (shop_id, order_id, driver_user_id, report_type, amount_cents, currency_code, currency_decimals,
         version, reported_at, updated_at, cash_cents, shop_paid_cents, credit_cents, entered_by_user_id, entered_by_role)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      shopId, o.order_id, o.driver_user_id, full ? "CASH_WITH_BOY" : "PARTIAL_SHOP", st.total,
      o.currency_code || "", Number(o.currency_decimals ?? 3), at, at,
      full ? null : s.rider, full ? null : after.paidCents, full ? null : after.creditCents,
      actor.userId, actor.role
    );
  }
  recordAudit({
    actorRole: actor.role,
    actorUserId: actor.userId,
    action: "delivery.payment.shop_set",
    entityType: "order",
    entityId: o.order_id,
    detail: {
      shopId, orderId: o.order_id, orderNumber: o.order_number, riderUserId: o.driver_user_id,
      mode: s.mode, dueMinor: due, riderCashMinor: s.rider, shopCashMinor: s.cash, bankMinor: s.bank, creditMinor: s.credit,
    },
  });
  return { recorded: true, ...s };
}

/** Mark delivered (expectedVersion = delivery status version) with the payment. */
export function shopMarkDeliveredWithPayment(shopId, orderId, input, actor) {
  shopGuard(actor);
  const db = getDb();
  return db.transaction(() => {
    const o = deliveryOrder(db, shopId, orderId);
    const st = paymentState(db, shopId, o);
    if (st.dueMinor > 0 && !input?.payment) {
      fail(400, "Choose how this bill was paid.", "PAYMENT_REQUIRED");
    }
    const delivered = shopMarkDelivered(shopId, o.order_id, input?.expectedVersion, actor);
    const payment = recordPaymentInTx(db, shopId, o, st, input?.payment, actor);
    return { ...delivered, payment };
  }).immediate();
}

/** "Payment not set": a delivered bill with nothing recorded. */
export function shopSetDeliveryPayment(shopId, orderId, input, actor) {
  shopGuard(actor);
  const db = getDb();
  return db.transaction(() => {
    const o = deliveryOrder(db, shopId, orderId);
    const life = readDeliveryLifecycle(db, shopId, o.order_id);
    if (life.status !== "DELIVERED") fail(409, "Mark the bill delivered first.", "NOT_DELIVERED");
    const st = paymentState(db, shopId, o);
    if (st.dueMinor <= 0) fail(409, "The payment for this bill is already recorded. Refresh.", "PAYMENT_ALREADY_SET");
    return { orderId: o.order_id, payment: recordPaymentInTx(db, shopId, o, st, input?.payment, actor) };
  }).immediate();
}

/**
 * Call back → Change payment: everything recorded before has already been
 * cleared by the caller (inside its transaction); record the new payment.
 */
export function recordDeliveryPaymentInTx(db, shopId, orderId, payment, actor) {
  const o = deliveryOrder(db, shopId, orderId);
  const st = paymentState(db, shopId, o);
  if (st.dueMinor <= 0) fail(409, "Nothing is due on this bill. Refresh.", "NOTHING_DUE");
  return recordPaymentInTx(db, shopId, o, st, payment, actor);
}
