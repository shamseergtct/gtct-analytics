/**
 * P2-E1: Central order monitor. TEST order-only dispatch readiness.
 * Kitchen state is DERIVED from existing station ticket logic; payment is
 * read-only from the existing settlement model. Nothing posts to ledgers.
 * Delivery assignment, driver collection, credit and commission are future phases.
 */
import { dbChangeVersion, getDb } from '../db/db.js';
import { nowIso } from '../util/time.js';
import { recordAudit } from './audit.js';
import {
  REQUIRE_PREP_FINISHED_FOR_DISPATCH,
  readOrderOperationalState,
} from './orderOperationalState.js';
import { countOrdersByType, getOrderRegisterDetail, listOrderRegister } from './orderRegister.js';
import { readCallbackOptions } from './deliveryCallback.js';

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function orderRow(db, shopId, orderId) {
  const row = db.prepare(`SELECT order_id, tenant_id, status, is_test, fulfillment_behavior,
      updated_at, order_number FROM orders WHERE tenant_id = ? AND order_id = ?`
  ).get(shopId, String(orderId || '').trim());
  if (!row) fail(404, 'Order not found.', 'ORDER_NOT_FOUND');
  return row;
}


function withOperationalState(db, shopId, orders) {
  return orders.map((item) => {
    const row = orderRow(db, shopId, item.orderId);
    return { ...item, ...readOrderOperationalState(db, shopId, row) };
  });
}

const HANDOFF_BEHAVIORS = new Set(['TAKEAWAY', 'COUNTER', 'CAR_HOP']);

/** Same lanes as the Orders board (public/orderBoard.js boardLane): pending | ready | out | done. */
function boardLane(order) {
  // Voided bill: nothing left to do — counted with Done, never as Pending.
  if (order.fulfillmentStatus === 'VOID') return 'done';
  const type = String(order.fulfillmentBehavior || order.orderTypeName || 'OTHER').toUpperCase();
  const life = order.deliveryLifecycle || {};
  const dispatch = order.dispatch || {};
  if (type === 'DELIVERY') {
    if (life.status === 'DELIVERED') return 'done';
    if (['CANCELLED', 'CANCEL_REQUESTED'].includes(life.status)) return 'pending';
    // Match public/orderBoard.js: claimed without packing confirmation is not "out".
    if (order.deliveryBoyName && dispatch.ready) return 'out';
    if (order.deliveryBoyName && !dispatch.ready) return 'ready';
    if (dispatch.ready) return 'ready';
    return 'pending';
  }
  if (HANDOFF_BEHAVIORS.has(type)) return dispatch.ready ? 'done' : 'pending';
  const prep = order.preparation?.stage || 'NEW';
  // Done when nothing is left to pay: paid, on credit, or paid in parts with credit / advance.
  const nothingDue = String(order.paymentStatus || '').toUpperCase() === 'PAID' ||
    (order.hasAllocations && Number(order.unallocatedCents ?? 1) <= 0);
  // Dine in marked Served: Done once paid, otherwise Ready (served · unpaid).
  if (dispatch.ready || prep === 'FINISHED') return nothingDue ? 'done' : 'ready';
  return 'pending';
}

const BOARD_LANES = new Set(['pending', 'ready', 'out', 'done']);

function boardSortDesc(a, b) {
  const dayA = String(a.businessDate || a.createdAt || '').slice(0, 10);
  const dayB = String(b.businessDate || b.createdAt || '').slice(0, 10);
  if (dayA !== dayB) return dayB.localeCompare(dayA);
  const ta = Number.isFinite(Number(a.tokenNumber)) && a.tokenNumber != null ? Number(a.tokenNumber) : -1;
  const tb = Number.isFinite(Number(b.tokenNumber)) && b.tokenNumber != null ? Number(b.tokenNumber) : -1;
  if (ta !== tb) return tb - ta;
  return String(b.orderNumber || '').localeCompare(String(a.orderNumber || ''), undefined, { numeric: true });
}

/**
 * Board list. Extra read-only board options (summary=1, lane=..., hideDone=1) load every
 * matching order of the period so counts and lane filters are complete, then page here.
 */
/** Every Orders screen polls the same lists; answer from memory until data changes. */
const monitorListCache = new Map();
const MONITOR_CACHE_MS = 20000;

export function listOrderMonitor(shopId, query) {
  let version = '';
  try {
    version = dbChangeVersion();
  } catch {
    return buildOrderMonitorList(shopId, query);
  }
  const params = new URLSearchParams(query);
  params.sort();
  const key = `${shopId}|${params.toString()}`;
  const hit = monitorListCache.get(key);
  const now = Date.now();
  if (hit && hit.version === version && now - hit.at < MONITOR_CACHE_MS) {
    return structuredClone(hit.value);
  }
  const value = buildOrderMonitorList(shopId, query);
  if (monitorListCache.size >= 200) monitorListCache.clear();
  monitorListCache.set(key, { version, at: now, value });
  return structuredClone(value);
}

function buildOrderMonitorList(shopId, query) {
  const db = getDb();
  const lane = String(query.get('lane') || '').toLowerCase();
  const hideDone = query.get('hideDone') === '1';
  const wantSummary = query.get('summary') === '1';
  if (!wantSummary && !BOARD_LANES.has(lane) && !hideDone) {
    const register = listOrderRegister(shopId, query);
    return { ...register, orders: withOperationalState(db, shopId, register.orders) };
  }
  const page = Math.max(1, Number(query.get('page')) || 1);
  const pageSize = Math.min(80, Math.max(1, Number(query.get('pageSize')) || 40));
  const all = [];
  let first = null;
  for (let p = 1; p <= 200; p += 1) {
    const q = new URLSearchParams(query);
    q.set('page', String(p));
    q.set('pageSize', '80');
    const chunk = listOrderRegister(shopId, q);
    if (!first) first = chunk;
    all.push(...withOperationalState(db, shopId, chunk.orders));
    if (p * 80 >= chunk.total) break;
  }
  const lanes = { pending: 0, ready: 0, out: 0, done: 0 };
  let unpaidCents = 0;
  let unpaidCount = 0;
  for (const order of all) {
    order.boardLane = boardLane(order);
    lanes[order.boardLane] += 1;
    const pay = String(order.paymentStatus || 'UNPAID').toUpperCase();
    if (order.fulfillmentStatus !== 'VOID' && pay !== 'PAID' && Number(order.unallocatedCents || 0) > 0) {
      unpaidCents += Number(order.unallocatedCents || 0);
      unpaidCount += 1;
    }
  }
  let rows = all;
  if (BOARD_LANES.has(lane)) rows = rows.filter((o) => o.boardLane === lane);
  else if (hideDone) rows = rows.filter((o) => o.boardLane !== 'done');
  if (!query.get('behavior') || query.get('sort') !== 'block-road') rows = [...rows].sort(boardSortDesc);
  const start = (page - 1) * pageSize;
  return {
    ...first,
    page,
    pageSize,
    total: rows.length,
    orders: rows.slice(start, start + pageSize),
    summary: {
      all: all.length,
      lanes,
      unpaidCents,
      unpaidCount,
      byType: wantSummary ? countOrdersByType(shopId, query) : null,
    },
  };
}

export function getOrderMonitorDetail(shopId, orderId) {
  const db = getDb();
  const row = orderRow(db, shopId, orderId);
  return {
    ...getOrderRegisterDetail(shopId, orderId),
    ...readOrderOperationalState(db, shopId, row),
    // Admin ↩ Call back (Details): what is allowed now.
    deliveryCallback: readCallbackOptions(shopId, row?.order_id || orderId),
  };
}

/** Requires server-authorized Admin/Cashier staff; caller checks permissions.
 * BEGIN IMMEDIATE + revision validation protects against stale Kitchen edits
 * and competing packing confirmations. Repeated identical requests are safe.
 */
export function markOrderReadyForDelivery(shopId, orderId, expectedRevision, actor) {
  if (!/^[a-f0-9]{64}$/.test(String(expectedRevision || ''))) {
    fail(400, 'Refresh the order monitor before confirming packing.', 'MONITOR_REVISION_REQUIRED');
  }
  if (!actor?.userId || !['admin', 'cashier'].includes(actor.role)) {
    fail(403, 'Cashier or Admin privileges required.', 'DISPATCH_FORBIDDEN');
  }
  const db = getDb();
  const transaction = db.transaction(() => {
    const order = orderRow(db, shopId, orderId);
    if (Number(order.is_test) !== 1) fail(403, 'Only TEST orders are supported.', 'REAL_ORDER_DISABLED');
    if (order.status !== 'OPEN') fail(409, 'Order is no longer open.', 'ORDER_NOT_OPEN');
    const behavior = order.fulfillment_behavior;
    const isHandoff = ['TAKEAWAY', 'COUNTER', 'CAR_HOP'].includes(behavior);
    const isService = behavior === 'TABLE';
    if (behavior !== 'DELIVERY' && !isHandoff && !isService) {
      fail(400, 'Ready / collected / served applies only to delivery, pickup or dine-in orders.', 'NOT_DISPATCHABLE');
    }
    const monitor = readOrderOperationalState(db, shopId, order);
    if (monitor.dispatch.revision !== expectedRevision) {
      fail(409, 'Order or kitchen status changed. Refresh and review again.', 'MONITOR_STALE');
    }
    if (REQUIRE_PREP_FINISHED_FOR_DISPATCH && !monitor.preparation.allFinished) {
      fail(409, 'All preparation stations must finish before packing confirmation.', 'KITCHEN_NOT_FINISHED');
    }
    const nextStatus = isHandoff ? 'COLLECTED' : isService ? 'SERVED' : 'READY_FOR_DELIVERY';
    if (monitor.dispatch.ready) {
      return { orderId, status: nextStatus, alreadyReady: true };
    }
    const ts = nowIso();
    // DB status stays READY_FOR_DELIVERY (schema check); board maps it to Collected for pickup.
    db.prepare(`INSERT INTO order_dispatch_readiness
        (shop_id, order_id, status, prep_revision, confirmed_by_user_id, confirmed_at)
      VALUES (?, ?, 'READY_FOR_DELIVERY', ?, ?, ?)
      ON CONFLICT (shop_id, order_id) DO UPDATE SET
        status = excluded.status,
        prep_revision = excluded.prep_revision,
        confirmed_by_user_id = excluded.confirmed_by_user_id,
        confirmed_at = excluded.confirmed_at`
    ).run(shopId, order.order_id, monitor.dispatch.revision, actor.userId, ts);
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: isHandoff ? 'order.dispatch.collected' : isService ? 'order.dispatch.served' : 'order.dispatch.ready',
      entityType: 'order_dispatch_readiness',
      entityId: order.order_id,
      detail: { shopId, orderId: order.order_id, from: monitor.dispatch.status, to: nextStatus,
        fulfillmentBehavior: behavior },
    });
    return { orderId: order.order_id, status: nextStatus, alreadyReady: false };
  });
  return transaction.immediate();
}

/** Revert packing confirmation so the order returns to Pending on Monitor.
 * If a rider already accepted, the claim is released automatically.
 * Delivered orders cannot move back to Pending.
 */
export function unmarkOrderReadyForDelivery(shopId, orderId, expectedRevision, actor) {
  if (!/^[a-f0-9]{64}$/.test(String(expectedRevision || ''))) {
    fail(400, 'Refresh the order monitor before changing status.', 'MONITOR_REVISION_REQUIRED');
  }
  if (!actor?.userId || !['admin', 'cashier'].includes(actor.role)) {
    fail(403, 'Cashier or Admin privileges required.', 'DISPATCH_FORBIDDEN');
  }
  const db = getDb();
  const transaction = db.transaction(() => {
    const order = orderRow(db, shopId, orderId);
    if (Number(order.is_test) !== 1) fail(403, 'Only TEST orders are supported.', 'REAL_ORDER_DISABLED');
    if (order.status !== 'OPEN') fail(409, 'Order is no longer open.', 'ORDER_NOT_OPEN');
    const behavior = order.fulfillment_behavior;
    const isHandoff = ['TAKEAWAY', 'COUNTER', 'CAR_HOP'].includes(behavior);
    const isService = behavior === 'TABLE';
    if (behavior !== 'DELIVERY' && !isHandoff && !isService) {
      fail(400, 'Ready / collected / served applies only to delivery, pickup or dine-in orders.', 'NOT_DISPATCHABLE');
    }
    const monitor = readOrderOperationalState(db, shopId, order);
    if (monitor.dispatch.revision !== expectedRevision) {
      fail(409, 'Order or kitchen status changed. Refresh and review again.', 'MONITOR_STALE');
    }
    const life = String(monitor.deliveryLifecycle?.status || '');
    if (life === 'DELIVERED' || monitor.operationalStatus === 'DELIVERY_DELIVERED') {
      fail(409, 'Delivered orders cannot move back to Pending.', 'ALREADY_DELIVERED');
    }
    const hadReady = Boolean(monitor.dispatch.ready);
    const claim = db.prepare(
      `SELECT driver_user_id FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`
    ).get(shopId, order.order_id);
    if (!hadReady && !claim) {
      return { orderId: order.order_id, status: monitor.dispatch.status, alreadyUnmarked: true };
    }
    if (hadReady) {
      db.prepare(`DELETE FROM order_dispatch_readiness WHERE shop_id = ? AND order_id = ?`)
        .run(shopId, order.order_id);
    }
    let releasedRider = false;
    if (claim) {
      db.prepare(
        `DELETE FROM delivery_order_lifecycle WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`
      ).run(shopId, order.order_id);
      db.prepare(`DELETE FROM order_delivery_claims WHERE shop_id = ? AND order_id = ?`)
        .run(shopId, order.order_id);
      releasedRider = true;
      const at = nowIso();
      const pending = db.prepare(
        `SELECT request_id FROM delivery_release_requests
         WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`
      ).all(shopId, order.order_id);
      if (pending.length) {
        db.prepare(
          `UPDATE delivery_release_requests
           SET status = 'APPROVED', decided_by_user_id = ?, decided_at = ?,
               note = 'Shop moved order to Pending', decision_sent = 0
           WHERE shop_id = ? AND order_id = ? AND status = 'PENDING'`
        ).run(actor.userId, at, shopId, order.order_id);
      } else {
        const requestId = `shop-unready-${String(order.order_id).slice(0, 40)}-${Date.now()}`
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 80);
        db.prepare(
          `INSERT INTO delivery_release_requests
            (shop_id, request_id, order_id, cloud_doc_id, driver_user_id, rider_name,
             reason, status, requested_at, decided_by_user_id, decided_at, note, decision_sent)
           VALUES (?, ?, ?, '', ?, '', 'Shop moved to Pending', 'APPROVED', ?, ?, ?,
                   'Shop moved order to Pending', 0)`
        ).run(
          shopId,
          requestId,
          order.order_id,
          claim.driver_user_id || '',
          at,
          actor.userId,
          at
        );
      }
    }
    const revertTo = isHandoff ? 'AWAITING_COLLECTION' : isService ? 'AWAITING_SERVICE' : 'AWAITING_PACKING_CONFIRMATION';
    recordAudit({
      actorRole: actor.role,
      actorUserId: actor.userId,
      action: isHandoff ? 'order.dispatch.uncollected' : isService ? 'order.dispatch.unserved' : 'order.dispatch.unready',
      entityType: 'order_dispatch_readiness',
      entityId: order.order_id,
      detail: {
        shopId,
        orderId: order.order_id,
        from: isHandoff ? 'COLLECTED' : isService ? 'SERVED' : 'READY_FOR_DELIVERY',
        to: revertTo,
        fulfillmentBehavior: behavior,
        releasedRider,
      },
    });
    return {
      orderId: order.order_id,
      status: revertTo,
      alreadyUnmarked: false,
      releasedRider,
    };
  });
  return transaction.immediate();
}
