/**
 * Admin "Call back" on a delivery order (order Details → ↩ Call back).
 *
 *   UNDO_DELIVERED  The Delivered mark is removed; the order is out for
 *                   delivery again with the same rider.
 *   RECALL          The rider is removed (and Delivered, if it was marked);
 *                   the order is ready for delivery again, to assign again.
 *
 * Never once money has moved for the bill: rider cash handed over, a rider
 * collection (settlement) or an approved commission that includes it. Those
 * must be undone first, so cash and commission figures stay right.
 *
 * Every screen reads the same tables (claims, lifecycle), so Orders, Rider
 * cash and Reports update on their next refresh; the rider app follows
 * through the cloud bridge (posCallbackId).
 */
import { getDb } from "../db/db.js";
import { newId } from "../util/ids.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";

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

/** Why a call back is not allowed now ("" = allowed). */
export function callbackMoneyBlocker(db, shopId, orderId) {
  if (has(db, `SELECT 1 FROM delivery_cash_handovers WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "The rider's cash for this bill was already handed over. Undo that first.";
  }
  if (has(db, `SELECT 1 FROM delivery_rider_net_settlement_orders WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "This bill is already in a rider collection (Rider cash). Undo the collection first.";
  }
  if (has(db, `SELECT 1 FROM delivery_commission_accrual_orders WHERE shop_id = ? AND order_id = ?`, shopId, orderId)) {
    return "Rider commission that includes this bill was already approved. Undo that first.";
  }
  return "";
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
  return {
    available: true,
    delivered,
    canUndoDelivered: delivered,
    blocker: callbackMoneyBlocker(db, shopId, orderId),
  };
}

/** input: { kind: "UNDO_DELIVERED" | "RECALL", reason } */
export function callBackDelivery(shopId, orderId, input, actor) {
  if (!actor?.userId || actor.role !== "admin") fail(403, "Only an admin can call back an order.", "CALLBACK_FORBIDDEN");
  const kind = String(input?.kind || "").toUpperCase();
  if (!["UNDO_DELIVERED", "RECALL"].includes(kind)) fail(400, "Choose what to call back.", "CALLBACK_KIND");
  const reason = String(input?.reason || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (reason.length < 3) fail(400, "Enter a reason for the call back.", "REASON_REQUIRED");
  const db = getDb();
  return db.transaction(() => {
    const o = db
      .prepare(`SELECT order_id, order_number, status, is_test, fulfillment_behavior FROM orders WHERE tenant_id = ? AND order_id = ?`)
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
    if (kind === "RECALL" && has(db, `SELECT 1 FROM delivery_order_payment_reports WHERE shop_id = ? AND order_id = ?`, shopId, o.order_id)) {
      fail(409, "The rider already reported how this bill was paid. Use “Undo delivered” to keep it with the same rider.", "RIDER_REPORTED_PAYMENT");
    }

    const at = nowIso();
    if (kind === "UNDO_DELIVERED") {
      db.prepare(
        `UPDATE delivery_order_lifecycle
         SET status = 'PENDING', version = version + 1, reason = ?, updated_at = ?, updated_by_user_id = ?, updated_by_role = ?
         WHERE shop_id = ? AND order_id = ?`
      ).run(`Called back by shop: ${reason}`, at, actor.userId, actor.role, shopId, o.order_id);
    } else {
      // Same records the shop "release rider" path writes, so the rider app drops it.
      db.prepare(`DELETE FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
      db.prepare(`DELETE FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`).run(shopId, o.order_id);
      try {
        const pending = db
          .prepare(`SELECT request_id FROM delivery_release_requests WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`)
          .all(shopId, o.order_id);
        if (pending.length) {
          db.prepare(
            `UPDATE delivery_release_requests SET status = 'APPROVED', decided_by_user_id = ?, decided_at = ?, note = ?, decision_sent = 0
             WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`
          ).run(actor.userId, at, `Called back by shop: ${reason}`, shopId, o.order_id);
        } else {
          const requestId = `shop-callback-${String(o.order_id).slice(0, 40)}-${Date.now()}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
          db.prepare(
            `INSERT INTO delivery_release_requests
              (shop_id, request_id, order_id, cloud_doc_id, driver_user_id, rider_name,
               reason, status, requested_at, decided_by_user_id, decided_at, note, decision_sent)
             VALUES (?, ?, ?, '', ?, ?, 'Called back by shop', 'APPROVED', ?, ?, ?, ?, 0)`
          ).run(shopId, requestId, o.order_id, claim.driver_user_id || "", claim.rider_name || "", at, actor.userId, at, `Called back by shop: ${reason}`);
        }
      } catch {
        /* older database without release requests */
      }
    }
    const callbackId = newId("dcb");
    db.prepare(
      `INSERT INTO delivery_callbacks
        (callback_id, shop_id, order_id, kind, rider_user_id, rider_name, from_status, reason, by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(callbackId, shopId, o.order_id, kind, claim.driver_user_id || "", claim.rider_name || "", fromStatus, reason, actor.userId, at);
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: kind === "UNDO_DELIVERED" ? "delivery.callback.undo_delivered" : "delivery.callback.recall",
      entityType: "order",
      entityId: o.order_id,
      detail: { shopId, orderId: o.order_id, orderNumber: o.order_number, riderUserId: claim.driver_user_id, fromStatus, reason, callbackId },
    });
    return {
      ok: true,
      orderId: o.order_id,
      kind,
      callbackId,
      riderName: claim.rider_name || "",
      status: kind === "UNDO_DELIVERED" ? "OUT_FOR_DELIVERY" : "READY_FOR_DELIVERY",
    };
  })();
}

/** Latest call back per order (cloud bridge → rider app reopens it once). */
export function latestCallback(db, shopId, orderId) {
  try {
    return (
      db
        .prepare(`SELECT callback_id, kind, created_at FROM delivery_callbacks WHERE shop_id = ? AND order_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(shopId, orderId) || null
    );
  } catch {
    return null;
  }
}
