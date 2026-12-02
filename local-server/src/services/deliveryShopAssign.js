/**
 * Shop gives delivery orders to a rider from the POS (Orders board).
 * Same claim ledger the rider app uses, so cash, commission, handover and the
 * cloud bridge treat a shop-assigned order exactly like a rider-accepted one.
 * The bridge publishes the claim so the order shows in that rider's app.
 */
import { getDb } from '../db/db.js';
import { nowIso } from '../util/time.js';
import { recordAudit } from './audit.js';
import { readOrderOperationalState } from './orderOperationalState.js';
import { releaseBlocker } from './deliveryReleaseRequests.js';
import { readShopPaymentSnapshot } from './cloudDeliveryBridge.js';
import { enqueueCashierReceiptAfterPayment } from './printQueue.js';

const MAX_ORDERS = 20;

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function shopGuard(actor) {
  if (!actor?.userId || !['admin', 'cashier'].includes(actor.role)) {
    fail(403, 'Cashier or Admin privileges required.', 'ASSIGN_FORBIDDEN');
  }
}

function tokenLabel(order) {
  return order.token_number == null ? order.order_number : `Token ${order.token_number}`;
}

const RIDER_SQL = `SELECT u.user_id, u.full_name, u.username
  FROM staff_users u JOIN staff_user_roles r
    ON r.shop_id = u.shop_id AND r.user_id = u.user_id
  WHERE u.shop_id = ? AND u.is_active = 1
    AND r.role_id = 'role_delivery' AND r.revoked_at IS NULL`;

/** Active riders with how many undelivered orders each one holds now. */
export function listShopRiders(shopId) {
  const db = getDb();
  const riders = db.prepare(RIDER_SQL).all(shopId);
  const loads = new Map(
    db.prepare(`SELECT c.driver_user_id AS id, COUNT(*) AS n
      FROM order_delivery_claims c
      JOIN orders o ON o.tenant_id = c.shop_id AND o.order_id = c.order_id
      LEFT JOIN delivery_order_lifecycle l ON l.shop_id = c.shop_id AND l.order_id = c.order_id
      WHERE c.shop_id = ? AND o.status = 'OPEN' AND COALESCE(l.status, 'PENDING') = 'PENDING'
      GROUP BY c.driver_user_id`).all(shopId).map((r) => [r.id, Number(r.n)])
  );
  const lastClaim = new Map(
    db.prepare(`SELECT driver_user_id AS id, MAX(accepted_at) AS at
      FROM order_delivery_claims WHERE shop_id = ? GROUP BY driver_user_id`)
      .all(shopId).map((r) => [r.id, r.at])
  );
  const list = riders.map((r) => ({
    userId: r.user_id,
    name: r.full_name || r.username || 'Rider',
    // Riders from the GTCT rider app (they also see shop-assigned orders there).
    inRiderApp: String(r.user_id).startsWith('cdb_'),
    onRoad: loads.get(r.user_id) || 0,
    lastOrderAt: lastClaim.get(r.user_id) || null,
  }));
  // Riders who worked most recently first; never-used rider rows last.
  list.sort((a, b) => String(b.lastOrderAt || '').localeCompare(String(a.lastOrderAt || '')) ||
    a.name.localeCompare(b.name));
  return { riders: list };
}

/**
 * Give one or more delivery orders to a rider. An order already with another
 * rider changes rider only while nothing happened on it yet (not delivered,
 * no payment report, no cash handed over).
 */
export function shopAssignDeliveries(shopId, input, actor) {
  shopGuard(actor);
  const riderUserId = String(input?.riderUserId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(riderUserId)) fail(400, 'Choose a rider.', 'RIDER_REQUIRED');
  const raw = Array.isArray(input?.orderIds) ? input.orderIds : [input?.orderId];
  const orderIds = [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!orderIds.length) fail(400, 'Choose at least one order.', 'ORDERS_REQUIRED');
  if (orderIds.length > MAX_ORDERS) fail(400, `Up to ${MAX_ORDERS} orders at a time.`, 'TOO_MANY_ORDERS');
  if (orderIds.some((id) => !/^[A-Za-z0-9_-]{1,120}$/.test(id))) fail(404, 'Order not found.', 'ORDER_NOT_FOUND');

  const db = getDb();
  return db.transaction(() => {
    const rider = db.prepare(`${RIDER_SQL} AND u.user_id = ?`).get(shopId, riderUserId);
    if (!rider) fail(404, 'This rider is not active any more. Refresh and choose again.', 'RIDER_INACTIVE');
    const at = nowIso();
    const orders = [];
    for (const orderId of orderIds) {
      const o = db.prepare(`SELECT * FROM orders WHERE tenant_id = ? AND order_id = ?`).get(shopId, orderId);
      if (!o) fail(404, 'Order not found. Refresh and try again.', 'ORDER_NOT_FOUND');
      const label = tokenLabel(o);
      if (Number(o.is_test) !== 1) fail(403, 'Only TEST orders can be assigned.', 'REAL_ORDER_DISABLED');
      if (o.fulfillment_behavior !== 'DELIVERY') fail(400, `${label} is not a delivery order.`, 'NOT_DELIVERY');
      if (o.status !== 'OPEN') fail(409, `${label} is no longer open.`, 'ORDER_NOT_OPEN');
      const claim = db.prepare(`SELECT driver_user_id FROM order_delivery_claims
        WHERE shop_id = ? AND order_id = ?`).get(shopId, orderId);
      if (claim?.driver_user_id === riderUserId) {
        orders.push({ orderId, tokenNumber: o.token_number, changed: false });
        continue;
      }
      if (claim) {
        const blocker = releaseBlocker(db, shopId, orderId);
        if (blocker) fail(409, `${label}: ${blocker}`, 'CHANGE_RIDER_BLOCKED');
        db.prepare(`UPDATE order_delivery_claims
          SET driver_user_id = ?, accepted_at = ?, assigned_by_user_id = ?
          WHERE shop_id = ? AND order_id = ?`).run(riderUserId, at, actor.userId, shopId, orderId);
        // The previous rider's open "give back" request is answered by the change.
        db.prepare(`UPDATE delivery_release_requests
          SET status = 'APPROVED', decided_by_user_id = ?, decided_at = ?, note = 'Given to another rider', decision_sent = 0
          WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`).run(actor.userId, at, shopId, orderId);
      } else {
        const state = readOrderOperationalState(db, shopId, o);
        if (!state.dispatch.ready) {
          fail(409, `${label} is not ready yet. Confirm packing first.`, 'NOT_READY');
        }
        db.prepare(`INSERT INTO order_delivery_claims
          (shop_id, order_id, driver_user_id, accepted_at, prep_revision, assigned_by_user_id)
          VALUES (?, ?, ?, ?, ?, ?)`).run(shopId, orderId, riderUserId, at, state.dispatch.revision, actor.userId);
      }
      recordAudit({ actorRole: actor.role, actorUserId: actor.userId,
        action: 'delivery.order.shop_assign', entityType: 'order_delivery_claim', entityId: orderId,
        detail: { shopId, orderId, riderUserId, previousRiderUserId: claim?.driver_user_id || null } });
      orders.push({ orderId, tokenNumber: o.token_number, changed: true,
        previousRiderUserId: claim?.driver_user_id || null });
    }
    return { riderUserId, riderName: rider.full_name || rider.username || 'Rider', orders };
  }).immediate();
}

/**
 * Rider copy of the bill for each order (cashier printer): rider name and the
 * amount to collect. A print problem never undoes the assignment.
 */
export function printRiderSlips(shopId, orderIds, riderName, config) {
  const db = getDb();
  return (orderIds || []).map((orderId) => {
    try {
      const o = db.prepare(`SELECT total_cents FROM orders WHERE tenant_id = ? AND order_id = ?`)
        .get(shopId, orderId);
      if (!o) return { orderId, printed: false, error: 'Order not found.' };
      const pay = readShopPaymentSnapshot(shopId, orderId);
      const covered = String(pay.status || '').toUpperCase() === 'PAID'
        ? Number(o.total_cents || 0)
        : Number(pay.cashCents || 0) + Number(pay.bankCents || 0) + Number(pay.creditCents || 0);
      const collectCents = Math.max(0, Number(o.total_cents || 0) - covered);
      const job = enqueueCashierReceiptAfterPayment(orderId, null, config, {
        riderSlip: { riderName: String(riderName || '').slice(0, 60), collectCents },
      });
      return { orderId, printed: true, jobId: job?.job_id || null };
    } catch (err) {
      return { orderId, printed: false, error: err.message };
    }
  });
}
