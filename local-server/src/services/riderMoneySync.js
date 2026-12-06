/**
 * Rider money the POS sends to the rider app (cloud bridge), so the rider app
 * shows exactly the POS figures instead of recalculating them.
 *
 *   per bill      posMoney     — same split the Rider cash page uses
 *   per rider-day posRiderDay  — same totals as Rider cash → Balance to pay
 *
 * The POS is the single source of truth for money; the rider app only displays.
 * All amounts are integer minor units (fils).
 */
import { dailySummary, accrualFor } from "./deliveryRiderNetSettlement.js";
import { previewCommissionAccrual } from "./deliveryCommissionAccruals.js";

export const MONEY_SYNC_VERSION = 1;

// Read-only previews need an admin actor; this one only reads.
const SYSTEM_READER = {
  role: "admin",
  staff: true,
  userId: "system-rider-money-sync",
  permissions: ["staff.manage", "sales.payment.receive"],
};

/** One bill, from a dailySummary() bill row (Rider cash page rules). */
export function billMoney(bill) {
  const total = Number(bill.amountMinor || bill.orderTotalMinor || 0);
  const cash = Number(bill.cashWithRiderMinor || 0);
  const shop = Number(bill.shopPaidMinor || 0);
  const credit = Number(bill.creditMinor || 0);
  const notSet = bill.paymentNotSet ? Number(bill.notSetMinor || Math.max(0, total - shop - credit)) : 0;
  // Old bills with nothing recorded but not flagged "not set" count as rider cash (page rule).
  const riderCash = !bill.paymentNotSet && !cash && !shop && !credit ? total : cash;
  const collected = bill.settled && riderCash > 0 ? riderCash : 0;
  return {
    v: MONEY_SYNC_VERSION,
    totalCents: total,
    riderCashCents: riderCash,
    collectedCents: collected,
    shopPaidCents: shop,
    creditCents: credit,
    notSetCents: notSet,
  };
}

function sumCommissionDeducted(db, shopId, riderId, day) {
  try {
    return Number(
      db
        .prepare(
          `SELECT COALESCE(SUM(commission_minor), 0) AS n FROM delivery_rider_net_settlements
           WHERE shop_id = ? AND rider_user_id = ? AND business_date = ?`
        )
        .get(shopId, riderId, day).n || 0
    );
  } catch {
    return 0;
  }
}

/** Commission still to deduct (Rider cash page: batchAvailable). */
function commissionDue(db, shopId, riderId, day) {
  const accrual = accrualFor(db, shopId, riderId, day);
  if (accrual && !accrual.paid) return { due: Number(accrual.amountMinor || 0), known: true };
  let closing = null;
  try {
    closing = previewCommissionAccrual(shopId, riderId, day, SYSTEM_READER);
  } catch {
    closing = null;
  }
  if (closing?.canAccrue) {
    const d = Number.isSafeInteger(closing.remainingCommissionMinor)
      ? closing.remainingCommissionMinor
      : Number(closing.estimatedCommissionMinor || 0);
    if (d > 0) return { due: d, known: true };
  }
  return { due: 0, known: Boolean(closing) || Boolean(accrual) };
}

/**
 * Day totals for one rider, exactly as Rider cash shows them:
 *   balance = cash still with the rider (not collected) − commission still due
 * (negative = the shop owes the rider).
 */
export function riderDayMoney(db, shopId, riderId, day) {
  const ov = dailySummary(db, shopId, riderId, day);
  let total = 0;
  let riderCash = 0;
  let collected = 0;
  let shop = 0;
  let credit = 0;
  let notSet = 0;
  for (const b of ov.bills || []) {
    const m = billMoney(b);
    total += m.totalCents;
    riderCash += m.riderCashCents;
    collected += m.collectedCents;
    shop += m.shopPaidCents;
    credit += m.creditCents;
    notSet += m.notSetCents;
  }
  const toCollect = riderCash - collected;
  const c = commissionDue(db, shopId, riderId, day);
  const deducted = sumCommissionDeducted(db, shopId, riderId, day);
  return {
    v: MONEY_SYNC_VERSION,
    businessDate: day,
    billCount: Number(ov.totalDeliveredBills || 0),
    totalCents: total,
    riderCashCents: riderCash,
    collectedCents: collected,
    toCollectCents: toCollect,
    shopPaidCents: shop,
    creditCents: credit,
    notSetCents: notSet,
    commissionDueCents: c.due,
    commissionDeductedCents: deducted,
    commissionKnown: c.known,
    balanceCents: toCollect - c.due,
    currencyCode: ov.currencyCode || null,
    currencyDecimals: ov.currencyDecimals ?? null,
  };
}

/**
 * Per sync: cache of rider-day totals and per-bill money (one dailySummary per
 * rider-day, not per order).
 */
export function createMoneyCache(db, shopId) {
  const days = new Map();
  const day = (riderId, date) => {
    const key = `${riderId}|${date}`;
    if (!days.has(key)) {
      let out = null;
      try {
        const totals = riderDayMoney(db, shopId, riderId, date);
        const bills = new Map();
        for (const b of dailySummary(db, shopId, riderId, date).bills || []) bills.set(b.orderId, billMoney(b));
        out = { totals, bills };
      } catch {
        out = null;
      }
      days.set(key, out);
    }
    return days.get(key);
  };
  return {
    /** { posMoney, posRiderDay } for a claimed order (null parts when unknown). */
    forOrder(riderId, date, orderId) {
      if (!riderId || !date) return { posMoney: null, posRiderDay: null };
      const d = day(riderId, date);
      if (!d) return { posMoney: null, posRiderDay: null };
      return { posMoney: d.bills.get(orderId) || null, posRiderDay: d.totals };
    },
  };
}
