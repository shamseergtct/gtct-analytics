/**
 * Rider "undo delivered" requests from the cloud rider app (marked delivered by mistake).
 *
 * Allow  -> same as Call back → Undo delivered: out for delivery again with the
 *           same rider (the bridge sends the call-back id, the rider app reopens it).
 * Refuse -> it stays delivered; the rider app shows the refusal.
 * Allow is blocked once money has moved for the bill (same rule as Call back).
 */
import { getDb } from "../db/db.js";
import { nowIso } from "../util/time.js";
import { recordAudit } from "./audit.js";
import { callBackDelivery } from "./deliveryCallback.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}
function clean(value, max) {
  return String(value ?? "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, max);
}

/** Store a request from the cloud (idempotent). Returns true when stored or already known. */
export function recordUndoRequest(shopId, row) {
  const db = getDb();
  const ur = row?.undoRequest || {};
  const requestId = clean(ur.requestId, 80);
  const orderId = clean(row?.localOrderId, 120);
  if (!requestId || !orderId) return false;
  const order = db.prepare(`SELECT order_id FROM orders WHERE tenant_id = ? AND order_id = ?`).get(shopId, orderId);
  if (!order) return true; // unknown here: acknowledge so the cloud stops resending
  const boyId = clean(ur.deliveryBoyId || row.claimedByDeliveryBoyId, 80).replace(/[^a-zA-Z0-9_-]/g, "");
  db.prepare(
    `INSERT OR IGNORE INTO delivery_undo_requests
      (shop_id, request_id, order_id, cloud_doc_id, driver_user_id, rider_name, reason, status, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
  ).run(
    shopId,
    requestId,
    orderId,
    clean(row.id, 200),
    boyId ? `cdb_${boyId}`.slice(0, 120) : "",
    clean(ur.deliveryBoyName || row.claimedByName, 120),
    clean(ur.reason, 200),
    ur.requestedAt ? new Date(Number(ur.requestedAt)).toISOString() : nowIso()
  );
  return true;
}

/**
 * Cashier / admin answer. decision: 'ALLOW' | 'REFUSE'.
 * actor: { role, userId, permissions }
 */
export function decideUndoRequest(shopId, orderId, input, actor) {
  if (!actor?.userId || !["admin", "cashier"].includes(actor.role)) {
    fail(403, "Only a cashier or admin can answer.", "UNDO_FORBIDDEN");
  }
  const requestId = clean(input?.requestId, 80);
  const decision = String(input?.decision || "").toUpperCase();
  if (!requestId) fail(400, "Request id required.", "REQUEST_REQUIRED");
  if (!["ALLOW", "REFUSE"].includes(decision)) fail(400, "Choose Allow or Refuse.", "INVALID_DECISION");
  const note = clean(input?.note, 200);
  const db = getDb();
  return db.transaction(() => {
    const req = db
      .prepare(`SELECT * FROM delivery_undo_requests WHERE shop_id = ? AND request_id = ? AND order_id = ?`)
      .get(shopId, requestId, orderId);
    if (!req) fail(404, "Request not found.", "REQUEST_NOT_FOUND");
    if (req.status !== "PENDING") fail(409, "This request was already answered.", "ALREADY_DECIDED");
    const at = nowIso();
    let callback = null;
    if (decision === "ALLOW") {
      const life = db
        .prepare(`SELECT status FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ?`)
        .get(shopId, orderId);
      const claim = db.prepare(`SELECT driver_user_id FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId);
      if (claim && req.driver_user_id && claim.driver_user_id !== req.driver_user_id) {
        fail(409, "This order is now with another rider.", "OTHER_RIDER");
      }
      // Already undone (e.g. by Call back): just answer yes.
      if (life?.status === "DELIVERED") {
        callback = callBackDelivery(
          shopId,
          orderId,
          { kind: "UNDO_DELIVERED", reason: `Rider asked: ${req.reason || "marked delivered by mistake"}`.slice(0, 200) },
          actor
        );
      }
    }
    db.prepare(
      `UPDATE delivery_undo_requests SET status = ?, decided_by_user_id = ?, decided_at = ?, note = ?, decision_sent = 0
       WHERE shop_id = ? AND request_id = ?`
    ).run(decision === "ALLOW" ? "APPROVED" : "REJECTED", actor.userId, at, note, shopId, requestId);
    // Older open requests for the same order are settled by this answer.
    db.prepare(
      `UPDATE delivery_undo_requests SET status = 'REJECTED', decided_by_user_id = ?, decided_at = ?, note = 'Superseded', decision_sent = 1
       WHERE shop_id = ? AND order_id = ? AND status = 'PENDING' AND request_id <> ?`
    ).run(actor.userId, at, shopId, orderId, requestId);
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: decision === "ALLOW" ? "delivery.undo_request.allow" : "delivery.undo_request.refuse",
      entityType: "delivery_undo_request",
      entityId: requestId,
      detail: { shopId, orderId, riderUserId: req.driver_user_id, reason: req.reason, note, callbackId: callback?.callbackId || null },
    });
    return { requestId, status: decision === "ALLOW" ? "APPROVED" : "REJECTED", callback };
  })();
}

/** Decisions the cloud has not applied yet (sent on every sync until confirmed). */
export function unsentUndoDecisions(shopId) {
  try {
    return getDb()
      .prepare(
        `SELECT request_id, cloud_doc_id, order_id, status, note FROM delivery_undo_requests
         WHERE shop_id = ? AND decision_sent = 0 AND status IN ('APPROVED', 'REJECTED') LIMIT 100`
      )
      .all(shopId)
      .map((r) => ({ id: r.cloud_doc_id, requestId: r.request_id, localOrderId: r.order_id, decision: r.status, note: r.note }));
  } catch {
    return [];
  }
}

export function markUndoDecisionsSent(shopId, requestIds) {
  if (!Array.isArray(requestIds) || !requestIds.length) return;
  const stmt = getDb().prepare(`UPDATE delivery_undo_requests SET decision_sent = 1 WHERE shop_id = ? AND request_id = ?`);
  for (const id of requestIds.slice(0, 200)) stmt.run(shopId, String(id));
}
