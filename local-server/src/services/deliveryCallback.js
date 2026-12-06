/**
 * "Call back" on a delivery order (order Details → ↩ Call back). Admin or cashier.
 *
 *   CHANGE_RIDER    take it from the rider and give it to another rider (one step)
 *   EDIT_ORDER      take it from the rider, back to Pending, so it can be edited
 *   CHANGE_PAYMENT  change how the bill was paid (rider cash / shop / bank / credit / multiple)
 *   UNDO_DELIVERED  the Delivered mark is removed; out for delivery again, same rider
 *   RECALL          the rider is removed; ready for delivery again, to assign later
 *
 * Taking an order from a rider clears what that rider reported about the payment
 * (he no longer has the bill). Money the shop recorded stays, unless the payment
 * itself is changed.
 *
 * Never once money has really moved for the bill: rider cash handed over, a rider
 * collection (settlement), an approved commission that includes it, or (for a
 * payment change) credit already collected with a payment receipt. Those must be
 * undone first, so cash and commission figures stay right.
 *
 * Every screen reads the same tables (claims, lifecycle, payments), so Orders,
 * Rider cash and Reports update on their next refresh; the rider app follows
 * through the cloud bridge (claim changes, and posCallbackId for delivered orders).
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { listShopRiders, shopAssignDeliveries } from "./deliveryShopAssign.js";
import { recordDeliveryPaymentInTx } from "./shopDeliveryPayment.js";

const KINDS = ["UNDO_DELIVERED", "RECALL", "CHANGE_RIDER", "EDIT_ORDER", "CHANGE_PAYMENT"];
// Kinds that change who has the order or its delivered state (sent to the rider app).
const RIDER_KINDS = ["UNDO_DELIVERED", "RECALL", "CHANGE_RIDER", "EDIT_ORDER"];

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function has(db, sql, ...params) {
  try {
    return Boolean(db.prepare(sql).get(...params));
  } catch {
    return false; // table not there on an older database
  }
}

function run(db, sql, ...params) {
  try {
    db.prepare(sql).run(...params);
  } catch (err) {
    if (!/no such table/i.test(String(err?.message || ""))) throw err;
  }
}

/** Why a call back is not allowed now ("" = allowed). */
export function callbackMoneyBlocker(db, shopId, orderId) {
  if (has(db, `SELECT 1 FROM delivery_cash_handovers WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "The rider's cash for this bill was already handed over. Undo that first (Rider cash).";
  }
  if (has(db, `SELECT 1 FROM delivery_rider_net_settlement_orders WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "This bill is already in a rider collection (Rider cash). Undo the collection first.";
  }
  if (has(db, `SELECT 1 FROM delivery_commission_accrual_orders WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "Rider commission that includes this bill was already approved. Undo that first (Rider cash).";
  }
  return "";
}

function creditCollectedBlocker(db, orderId) {
  if (has(db, `SELECT 1 FROM credit_receipt_lines l JOIN credit_receipts r ON r.receipt_id = l.receipt_id
      WHERE l.order_id = ? AND r.status = 'ACTIVE'`, orderId)) {
    return "Credit on this bill was already collected (payment receipt). Cancel that receipt first.";
  }
  return "";
}

/** What the rider reported (or the shop entered for him) — cleared when he loses the bill. */
function clearRiderMarks(db, shopId, orderId) {
  run(db, `DELETE FROM delivery_credit_reviews WHERE shop_id = ? AND order_id = ?`, shopId, orderId);
  run(db, `DELETE FROM delivery_split_credit_decisions WHERE shop_id = ? AND order_id = ?`, shopId, orderId);
  run(db, `DELETE FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`, shopId, orderId);
}

/** Remove the rider (same records the shop "release rider" path writes). */
function removeRider(db, shopId, o, claim, actor, note, at) {
  db.prepare(`DELETE FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
  db.prepare(`DELETE FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
  clearRiderMarks(db, shopId, o.order_id);
  try {
    const pending = db
      .prepare(`SELECT request_id FROM delivery_release_requests WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`)
      .all(shopId, o.order_id);
    if (pending.length) {
      db.prepare(
        `UPDATE delivery_release_requests SET status = 'APPROVED', decided_by_user_id = ?, decided_at = ?, note = ?, decision_sent = 0
         WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`
      ).run(actor.userId, at, note, shopId, o.order_id);
    } else {
      const requestId = `shop-callback-${String(o.order_id).slice(0, 40)}-${Date.now()}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
      db.prepare(
        `INSERT INTO delivery_release_requests
          (shop_id, request_id, order_id, cloud_doc_id, driver_user_id, rider_name,
           reason, status, requested_at, decided_by_user_id, decided_at, note, decision_sent)
         VALUES (?, ?, ?, '', ?, ?, 'Called back by shop', 'APPROVED', ?, ?, ?, ?, 0)`
      ).run(shopId, requestId, o.order_id, claim.driver_user_id || "", claim.rider_name || "", at, actor.userId, at, note);
    }
  } catch {
    /* older database without release requests */
  }
}

/** What the Details screen may offer for this order. */
export function readCallbackOptions(shopId, orderId) {
  const db = getDb();
  const o = db
    .prepare(`SELECT order_id, status, fulfillment_behavior FROM orders WHERE tenant_id = ? AND order_id = ?`)
    .get(shopId, orderId);
  if (!o || o.status !== "OPEN" || o.fulfillment_behavior !== "DELIVERY") return { available: false };
  const claim = db.prepare(`SELECT driver_user_id FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId);
  if (!claim) return { available: false };
  const life = db.prepare(`SELECT status FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId);
  const delivered = life?.status === "DELIVERED";
  let report = null;
  try {
    report = db.prepare(`SELECT report_type FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId);
  } catch {
    report = null;
  }
  let riders = [];
  try {
    riders = listShopRiders(shopId).riders.filter((r) => r.userId !== claim.driver_user_id);
  } catch {
    riders = [];
  }
  return {
    available: true,
    delivered,
    canUndoDelivered: delivered,
    riderUserId: claim.driver_user_id,
    riderReported: report?.report_type || "",
    blocker: callbackMoneyBlocker(db, shopId, orderId),
    paymentBlocker: creditCollectedBlocker(db, orderId),
    riders,
  };
}

/**
 * input: { kind, reason, riderUserId? (CHANGE_RIDER), payment? (CHANGE_PAYMENT) }
 * actor: { role, userId, permissions }
 */
export function callBackDelivery(shopId, orderId, input, actor) {
  if (!actor?.userId || !["admin", "cashier"].includes(actor.role)) {
    fail(403, "Only a cashier or admin can call back an order.", "CALLBACK_FORBIDDEN");
  }
  const kind = String(input?.kind || "").toUpperCase();
  if (!KINDS.includes(kind)) fail(400, "Choose what to change.", "CALLBACK_KIND");
  const reason = String(input?.reason || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Enter a reason.", "REASON_REQUIRED");
  const db = getDb();
  return db.transaction(() => {
    const o = db
      .prepare(`SELECT order_id, order_number, status, is_test, fulfillment_behavior, total_cents FROM orders WHERE tenant_id = ? AND order_id = ?`)
      .get(shopId, String(orderId || "").trim());
    if (!o) fail(404, "Order not found.", "ORDER_NOT_FOUND");
    if (Number(o.is_test) !== 1) fail(403, "Only TEST orders are supported.", "REAL_ORDER_DISABLED");
    if (o.status !== "OPEN") fail(409, "This order is no longer open (void or closed).", "ORDER_NOT_OPEN");
    if (o.fulfillment_behavior !== "DELIVERY") fail(400, "Only delivery orders can be called back.", "NOT_DELIVERY");
    const claim = db
      .prepare(
        `SELECT c.driver_user_id, COALESCE(NULLIF(u.full_name, ''), u.username, c.driver_user_id) AS rider_name
         FROM order_delivery_claims c LEFT JOIN staff_users u ON u.user_id = c.driver_user_id AND u.shop_id = c.shop_id
         WHERE c.shop_id = ? AND c.order_id = ?`
      )
      .get(shopId, o.order_id);
    if (!claim) fail(409, "No rider has this order. Nothing to call back.", "NO_CLAIM");
    const life = db
      .prepare(`SELECT status, version FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ?`)
      .get(shopId, o.order_id);
    const fromStatus = life?.status || "PENDING";
    if (kind === "UNDO_DELIVERED" && fromStatus !== "DELIVERED") {
      fail(409, "This order is not marked delivered.", "NOT_DELIVERED");
    }
    const blocker = callbackMoneyBlocker(db, shopId, o.order_id);
    if (blocker) fail(409, blocker, "CALLBACK_BLOCKED");

    const at = nowIso();
    const note = `Called back by shop: ${reason}`;
    let newRider = null;
    let payment = null;

    if (kind === "UNDO_DELIVERED") {
      db.prepare(
        `UPDATE delivery_order_lifecycle
         SET status = 'PENDING', version = version + 1, reason = ?, updated_at = ?, updated_by_user_id = ?, updated_by_role = ?
         WHERE shop_id = ? AND order_id = ?`
      ).run(note, at, actor.userId, actor.role, shopId, o.order_id);
    } else if (kind === "RECALL" || kind === "EDIT_ORDER") {
      removeRider(db, shopId, o, claim, actor, note, at);
      // Edit: back to Pending (packing is confirmed again after the change).
      if (kind === "EDIT_ORDER") run(db, `DELETE FROM order_dispatch_readiness WHERE shop_id = ? AND order_id = ?`, shopId, o.order_id);
    } else if (kind === "CHANGE_RIDER") {
      const riderUserId = String(input?.riderUserId || "").trim();
      if (!riderUserId) fail(400, "Choose the new rider.", "RIDER_REQUIRED");
      if (riderUserId === claim.driver_user_id) fail(409, `${claim.rider_name || "This rider"} already has this order.`, "SAME_RIDER");
      removeRider(db, shopId, o, claim, actor, note, at);
      const assigned = shopAssignDeliveries(shopId, { riderUserId, orderIds: [o.order_id] }, actor);
      newRider = { userId: riderUserId, name: assigned?.riderName || "" };
    } else if (kind === "CHANGE_PAYMENT") {
      const credit = creditCollectedBlocker(db, o.order_id);
      if (credit) fail(409, credit, "CALLBACK_BLOCKED");
      if (!input?.payment) fail(400, "Choose how this bill was paid.", "PAYMENT_REQUIRED");
      // Keep a copy of what was recorded before (payment corrections history).
      let riderReport = null;
      try {
        riderReport = db.prepare(`SELECT * FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`).get(shopId, o.order_id) || null;
      } catch {
        riderReport = null;
      }
      const old = {
        allocations: db.prepare(`SELECT * FROM order_payment_allocations WHERE shop_id = ? AND order_id = ?`).all(shopId, o.order_id),
        settlement: db.prepare(`SELECT * FROM order_settlements WHERE shop_id = ? AND order_id = ?`).get(shopId, o.order_id) || null,
        riderReport,
      };
      const correctionId = newId("pcorr");
      run(
        db,
        `INSERT INTO order_payment_corrections
          (correction_id, shop_id, order_id, old_payment_json, reason, created_by_user_id, created_by_role, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        correctionId, shopId, o.order_id, JSON.stringify(old), note, actor.userId, actor.role, at
      );
      db.prepare(`DELETE FROM order_payment_allocations WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
      db.prepare(`DELETE FROM order_settlements WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
      run(
        db,
        `UPDATE order_payment_balances SET paid_cents = 0, balance_cents = order_total_cents, payment_status = 'UNPAID', updated_at = ?
         WHERE shop_id = ? AND order_id = ?`,
        at, shopId, o.order_id
      );
      run(db, `DELETE FROM delivery_shop_credit_authorizations WHERE shop_id = ? AND order_id = ?`, shopId, o.order_id);
      clearRiderMarks(db, shopId, o.order_id);
      payment = recordDeliveryPaymentInTx(db, shopId, o.order_id, input.payment, actor);
      run(db, `UPDATE order_payment_corrections SET new_payment_json = ? WHERE correction_id = ?`, JSON.stringify(payment), correctionId);
    }

    const callbackId = newId("dcb");
    db.prepare(
      `INSERT INTO delivery_callbacks
        (callback_id, shop_id, order_id, kind, rider_user_id, rider_name, from_status, reason, by_user_id, created_at,
         new_rider_user_id, new_rider_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      callbackId, shopId, o.order_id, kind, claim.driver_user_id || "", claim.rider_name || "", fromStatus, reason,
      actor.userId, at, newRider?.userId || "", newRider?.name || ""
    );
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: `delivery.callback.${kind.toLowerCase()}`,
      entityType: "order",
      entityId: o.order_id,
      detail: { shopId, orderId: o.order_id, orderNumber: o.order_number, riderUserId: claim.driver_user_id, newRider, fromStatus, reason, callbackId, payment },
    });
    return {
      ok: true,
      orderId: o.order_id,
      kind,
      callbackId,
      riderName: claim.rider_name || "",
      newRiderName: newRider?.name || "",
      payment,
      status:
        kind === "UNDO_DELIVERED" || kind === "CHANGE_RIDER"
          ? "OUT_FOR_DELIVERY"
          : kind === "EDIT_ORDER"
            ? "PENDING"
            : kind === "RECALL"
              ? "READY_FOR_DELIVERY"
              : fromStatus === "DELIVERED" ? "DELIVERED" : "OUT_FOR_DELIVERY",
    };
  })();
}

/** Latest call back per order that the rider app must follow (reopen a delivered order once). */
export function latestCallback(db, shopId, orderId) {
  try {
    return (
      db
        .prepare(
          `SELECT callback_id, kind, created_at FROM delivery_callbacks
           WHERE shop_id = ? AND order_id = ? AND kind IN (${RIDER_KINDS.map(() => "?").join(",")})
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(shopId, orderId, ...RIDER_KINDS) || null
    );
  } catch {
    return null;
  }
}
