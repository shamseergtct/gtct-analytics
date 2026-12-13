/**
 * Customer opening balance: what a customer owed (or was owed) before the POS.
 * COLLECT → credit due (a pseudo-bill 'OB:<customer>' that credit receipts settle first).
 * PAY     → customer advance (usable on bills, can be given back).
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { getShopSettings } from "./shopSettings.js";

export const OPENING_PREFIX = "OB:";
export const openingOrderId = (customerId) => `${OPENING_PREFIX}${customerId}`;
export const isOpeningOrderId = (id) => String(id || "").startsWith(OPENING_PREFIX);

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function hasOpeningTable(db) {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_opening_balances'`).get());
  } catch {
    return false;
  }
}

/** Opening balances of one side, Map customerId → { amountCents, asOfDate }. */
export function openingBalances(db, shopId, side, customerIds = null) {
  const out = new Map();
  if (!hasOpeningTable(db)) return out;
  if (Array.isArray(customerIds) && !customerIds.length) return out;
  const filter = Array.isArray(customerIds) ? ` AND customer_id IN (${customerIds.map(() => "?").join(",")})` : "";
  for (const r of db.prepare(`SELECT customer_id, amount_cents, as_of_date FROM customer_opening_balances
      WHERE shop_id = ? AND side = ? AND amount_cents > 0${filter}`).all(shopId, side, ...(customerIds || []))) {
    out.set(r.customer_id, { amountCents: Number(r.amount_cents), asOfDate: r.as_of_date });
  }
  return out;
}

/** Collected so far on opening balances (active receipts), Map customerId → cents. */
export function openingCollected(db, shopId, customerIds = null) {
  const out = new Map();
  try {
    const filter = Array.isArray(customerIds)
      ? (customerIds.length ? ` AND r.customer_id IN (${customerIds.map(() => "?").join(",")})` : " AND 0")
      : "";
    for (const r of db.prepare(`SELECT r.customer_id AS cid, SUM(l.amount_cents) AS n FROM credit_receipt_lines l
        JOIN credit_receipts r ON r.receipt_id = l.receipt_id
        WHERE r.shop_id = ? AND r.status = 'ACTIVE' AND l.order_id LIKE 'OB:%'${filter}
        GROUP BY r.customer_id`).all(shopId, ...(customerIds || []))) {
      out.set(r.cid, Number(r.n || 0));
    }
  } catch {
    /* older DB */
  }
  return out;
}

export function getOpeningBalance(shopId, customerId) {
  const db = getDb();
  const shop = getShopSettings(shopId);
  const row = hasOpeningTable(db)
    ? db.prepare(`SELECT * FROM customer_opening_balances WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId)
    : null;
  const collected = openingCollected(db, shopId, [customerId]).get(customerId) || 0;
  return {
    customerId,
    side: row?.side || "COLLECT",
    amountCents: Number(row?.amount_cents || 0),
    asOfDate: row?.as_of_date || "",
    note: row?.note || "",
    collectedCents: row?.side === "COLLECT" ? collected : 0,
    updatedAt: row?.updated_at || null,
    currencyDecimals: Number(shop.currencyDecimals ?? 3),
    exists: Boolean(row),
  };
}

/**
 * Set / change the opening balance (Admin). Guards:
 *  COLLECT: not below what receipts already collected on it.
 *  PAY: the customer's advance may not go below zero (already used).
 */
export function setOpeningBalance(shopId, customerId, input, actor, advanceBalanceFn) {
  const db = getDb();
  if (!hasOpeningTable(db)) fail(503, "Update the POS database first.", "NO_TABLE");
  const side = String(input?.side || "").toUpperCase();
  if (!["COLLECT", "PAY"].includes(side)) fail(400, "Choose To collect or To pay.", "BAD_SIDE");
  const amount = Number(input?.amountCents);
  if (!Number.isSafeInteger(amount) || amount < 0) fail(400, "Enter the opening balance (zero or more).", "BAD_AMOUNT");
  const asOf = String(input?.asOfDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) fail(400, "Choose the date of the opening balance.", "BAD_DATE");
  const note = String(input?.note || "").trim().slice(0, 200);
  const run = db.transaction(() => {
    const customer = db.prepare(`SELECT customer_id FROM shop_customers WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId);
    if (!customer) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
    const prev = db.prepare(`SELECT * FROM customer_opening_balances WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId);
    const prevSide = prev?.side || "";
    const prevAmount = Number(prev?.amount_cents || 0);
    const collected = openingCollected(db, shopId, [customerId]).get(customerId) || 0;
    if (prevSide === "COLLECT" && collected > 0) {
      if (side !== "COLLECT") fail(409, "Part of the opening balance is already collected. It cannot be changed to To pay.", "ALREADY_COLLECTED");
      if (amount < collected) fail(409, `Already collected ${collected}: the opening balance cannot be less than that.`, "BELOW_COLLECTED");
    }
    if (prevSide === "PAY" && (side !== "PAY" || amount < prevAmount)) {
      const advNow = advanceBalanceFn(db, shopId, customerId);
      const after = advNow - prevAmount + (side === "PAY" ? amount : 0);
      if (after < 0) fail(409, "The customer already used this advance on bills. It cannot be reduced that much.", "ADVANCE_USED");
    }
    const ts = nowIso();
    const currency = getShopSettings(shopId).currencyCode;
    db.prepare(`INSERT INTO customer_opening_balances (shop_id, customer_id, side, amount_cents, as_of_date, currency_code,
        note, updated_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (shop_id, customer_id) DO UPDATE SET side = excluded.side, amount_cents = excluded.amount_cents,
        as_of_date = excluded.as_of_date, currency_code = excluded.currency_code, note = excluded.note,
        updated_by_user_id = excluded.updated_by_user_id, updated_at = excluded.updated_at`)
      .run(shopId, customerId, side, amount, asOf, currency, note, actor?.userId || null, ts, ts);
    recordAudit({
      actorRole: actor?.role || "",
      actorUserId: actor?.userId || "",
      action: "customer.opening_balance.set",
      entityType: "customer",
      entityId: customerId,
      detail: { shopId, from: prev ? { side: prevSide, amountCents: prevAmount, asOfDate: prev.as_of_date } : null,
        to: { side, amountCents: amount, asOfDate: asOf }, note },
    });
  });
  run.immediate();
  return getOpeningBalance(shopId, customerId);
}
