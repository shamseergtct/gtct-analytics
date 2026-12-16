/**
 * TEST shop reports — read-only aggregations over orders / payments / shifts.
 * Not accounting day-end and not cloud Analytics.
 */
import { getDb } from "../db/db.js";
import { getShopSettings } from "./shopSettings.js";
import { readAllocationSummary } from "./paymentAllocations.js";
import { formatCustomerCode } from "./customers.js";
import { riderDayReport } from "./deliveryRiderNetSettlement.js";
import { creditCollectedForOrder, listReceiptsInRange, creditOpenByCustomer } from "./creditReceipts.js";
import { previewCommissionAccrual } from "./deliveryCommissionAccruals.js";
import { advanceReport, advanceBalances } from "./customerAdvances.js";
import { listShopRiders } from "./deliveryShopAssign.js";
import { openingBalances } from "./customerOpening.js";
import { payoutTotals } from "./posPayouts.js";
import { officeTotals } from "./officeSync.js";
import { transferTotals } from "./posTransfers.js";
import { countsInRange } from "./shiftCounts.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

function requireDate(value, label) {
  const str = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    fail(400, `${label} must be YYYY-MM-DD.`, "INVALID_DATE");
  }
  const dt = new Date(`${str}T00:00:00Z`);
  if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== str) {
    fail(400, `${label} is not a valid calendar date.`, "INVALID_DATE");
  }
  return str;
}

function shopToday(shopId) {
  const zone = getShopSettings(shopId).timezone || "UTC";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function moneyMeta(shopId) {
  try {
    const shop = getShopSettings(shopId);
    return {
      currencyCode: shop.currencyCode || "",
      currencyLabel: shop.currencyLabel || shop.currencyCode || "",
      currencyDecimals: Number(shop.currencyDecimals ?? 2),
      timezone: shop.timezone || "UTC",
      displayName: shop.displayName || "",
    };
  } catch {
    return {
      currencyCode: "",
      currencyLabel: "",
      currencyDecimals: 2,
      timezone: "UTC",
      displayName: "",
    };
  }
}

/** The shop's working day: the open shift's business date (it can run past midnight), else the calendar date. */
function workingDay(shopId) {
  try {
    const open = getDb().prepare(`SELECT business_date FROM shop_business_shifts
      WHERE shop_id = ? AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1`).get(shopId);
    if (open?.business_date) return open.business_date;
  } catch {
    // no shift table yet
  }
  return shopToday(shopId);
}

function parseFilters(shopId, query = {}) {
  const today = workingDay(shopId);
  const from = query.from ? requireDate(query.from, "From date") : today;
  const to = query.to ? requireDate(query.to, "To date") : from;
  if (from > to) fail(400, "From date must be on or before to date.", "INVALID_RANGE");
  const shiftId = String(query.shiftId || "").trim() || null;
  return { from, to, shiftId, today };
}

function orderDateExpr() {
  return `COALESCE(NULLIF(o.business_date, ''), substr(o.created_at, 1, 10))`;
}

function orderScopeSql(filters, { includeVoid = false } = {}) {
  const clauses = [`o.tenant_id = ?`, `o.is_test = 1`];
  if (!includeVoid) clauses.push(`o.status != 'VOID'`);
  const params = [];
  if (filters.shiftId) {
    clauses.push(`o.business_shift_id = ?`);
    params.push(filters.shiftId);
  } else {
    clauses.push(`${orderDateExpr()} >= ?`);
    clauses.push(`${orderDateExpr()} <= ?`);
    params.push(filters.from, filters.to);
  }
  return { sql: clauses.join(" AND "), params };
}

function hourInZone(iso, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).formatToParts(new Date(iso));
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    return Number.isFinite(hour) ? hour % 24 : null;
  } catch {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d.getUTCHours();
  }
}

function buildStationVolume(db, shopId, filters) {
  const scope = orderScopeSql(filters);
  const rows = db
    .prepare(
      `SELECT COALESCE(NULLIF(s.name, ''), NULLIF(ol.station_id, ''), 'No station') AS station_name,
              ol.station_id AS station_id,
              COUNT(DISTINCT ol.order_id) AS order_count,
              SUM(ol.quantity) AS item_qty,
              SUM(ol.line_total_cents) AS revenue_cents,
              COUNT(ol.line_id) AS line_count
       FROM order_lines ol
       INNER JOIN orders o ON o.order_id = ol.order_id
       LEFT JOIN stations s ON s.station_id = ol.station_id
       WHERE ${scope.sql}
       GROUP BY ol.station_id, station_name
       ORDER BY item_qty DESC, revenue_cents DESC, station_name ASC`
    )
    .all(shopId, ...scope.params);

  const kitchenJobs = db
    .prepare(
      `SELECT COALESCE(NULLIF(s.name, ''), NULLIF(pj.station_id, ''), 'No station') AS station_name,
              COUNT(*) AS kitchen_tickets,
              SUM(CASE WHEN pj.status IN ('DISPATCHED','CONFIRMED') THEN 1 ELSE 0 END) AS dispatched_tickets,
              SUM(CASE WHEN pj.status IN ('FAILED','UNKNOWN','NEEDS_REVIEW') THEN 1 ELSE 0 END) AS problem_tickets
       FROM print_jobs pj
       INNER JOIN orders o ON o.order_id = pj.order_id
       LEFT JOIN stations s ON s.station_id = pj.station_id
       WHERE ${scope.sql}
         AND pj.job_type = 'KITCHEN'
       GROUP BY pj.station_id, station_name
       ORDER BY kitchen_tickets DESC, station_name ASC`
    )
    .all(shopId, ...scope.params);

  const jobMap = new Map(kitchenJobs.map((r) => [r.station_name, r]));
  return rows.map((r) => {
    const jobs = jobMap.get(r.station_name) || {};
    return {
      stationId: r.station_id || "",
      stationName: r.station_name,
      orderCount: Number(r.order_count || 0),
      itemQty: Number(r.item_qty || 0),
      lineCount: Number(r.line_count || 0),
      revenueCents: Number(r.revenue_cents || 0),
      kitchenTickets: Number(jobs.kitchen_tickets || 0),
      dispatchedTickets: Number(jobs.dispatched_tickets || 0),
      problemTickets: Number(jobs.problem_tickets || 0),
    };
  });
}

function buildHourlyHeat(orders, timeZone) {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, "0")}:00`,
    orderCount: 0,
    totalCents: 0,
  }));
  for (const order of orders) {
    const hour = hourInZone(order.created_at, timeZone);
    if (hour == null) continue;
    buckets[hour].orderCount += 1;
    buckets[hour].totalCents += Number(order.total_cents || 0);
  }
  const peak = buckets.reduce(
    (best, row) => (row.orderCount > best.orderCount ? row : best),
    buckets[0]
  );
  return {
    timezone: timeZone,
    peakHour: peak.orderCount > 0 ? peak.label : null,
    peakOrderCount: peak.orderCount,
    hours: buckets,
  };
}

function buildOpsAudit(db, shopId, filters) {
  const voidParams = [shopId, filters.from, filters.to];
  let voidSql = `SELECT v.order_id, v.invoice_number, v.reason, v.voided_at, v.voided_by_user_id,
                        o.business_date, o.order_type_name, o.order_type, o.total_cents,
                        o.customer_name, u.username AS voided_by_username
                 FROM order_void_events v
                 INNER JOIN orders o ON o.order_id = v.order_id
                 LEFT JOIN staff_users u ON u.user_id = v.voided_by_user_id
                 WHERE v.shop_id = ?
                   AND o.is_test = 1
                   AND substr(v.voided_at, 1, 10) >= ?
                   AND substr(v.voided_at, 1, 10) <= ?`;
  if (filters.shiftId) {
    voidSql += ` AND o.business_shift_id = ?`;
    voidParams.push(filters.shiftId);
  }
  voidSql += ` ORDER BY v.voided_at DESC`;

  const voids = db
    .prepare(voidSql)
    .all(...voidParams)
    .map((r) => ({
      orderId: r.order_id,
      orderNumber: r.invoice_number,
      businessDate: r.business_date || "",
      orderType: r.order_type_name || r.order_type || "",
      customerName: r.customer_name || "",
      totalCents: Number(r.total_cents || 0),
      reason: r.reason || "",
      voidedAt: r.voided_at,
      voidedBy: r.voided_by_username || r.voided_by_user_id || "",
    }));

  const scope = orderScopeSql(filters, { includeVoid: true });
  const edits = db
    .prepare(
      `SELECT o.order_id, o.order_number, o.business_date, o.order_type_name, o.order_type,
              o.customer_name, o.total_cents, o.created_at, o.updated_at, o.status,
              COALESCE(MAX(pj.ticket_revision), 1) AS max_revision,
              SUM(CASE WHEN pj.job_type = 'KITCHEN' THEN 1 ELSE 0 END) AS kitchen_jobs
       FROM orders o
       LEFT JOIN print_jobs pj ON pj.order_id = o.order_id
       WHERE ${scope.sql}
       GROUP BY o.order_id
       HAVING max_revision > 1 OR o.updated_at > o.created_at
       ORDER BY o.updated_at DESC`
    )
    .all(shopId, ...scope.params)
    .map((r) => ({
      orderId: r.order_id,
      orderNumber: r.order_number,
      businessDate: r.business_date || "",
      orderType: r.order_type_name || r.order_type || "",
      customerName: r.customer_name || "",
      totalCents: Number(r.total_cents || 0),
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      ticketRevision: Number(r.max_revision || 1),
      kitchenJobs: Number(r.kitchen_jobs || 0),
      edited: Number(r.max_revision || 1) > 1 || r.updated_at > r.created_at,
    }));

  const priceAudits = db
    .prepare(
      `SELECT a.event_id, a.action, a.entity_id, a.actor_role, a.actor_user_id,
              a.created_at, a.detail_json, u.username AS actor_username
       FROM audit_events a
       LEFT JOIN staff_users u ON u.user_id = a.actor_user_id
       WHERE a.action IN (
           'order.line.base_price_adjust',
           'order.addon.price_adjust',
           'order.addon.price_entered',
           'order.delivery_fee.override',
           'sales.invoice.void'
         )
         AND substr(a.created_at, 1, 10) >= ?
         AND substr(a.created_at, 1, 10) <= ?
       ORDER BY a.created_at DESC
       LIMIT 200`
    )
    .all(filters.from, filters.to)
    .map((r) => {
      let detail = {};
      try {
        detail = JSON.parse(r.detail_json || "{}");
      } catch {
        detail = {};
      }
      return {
        eventId: r.event_id,
        action: r.action,
        entityId: r.entity_id,
        actorRole: r.actor_role || "",
        actor: r.actor_username || r.actor_user_id || r.actor_role || "",
        createdAt: r.created_at,
        detail,
      };
    });

  // Discounts: bills in range that carry a whole-bill discount now.
  let discounts = [];
  try {
    const dScope = orderScopeSql(filters);
    discounts = db
      .prepare(
        `SELECT o.order_id, o.order_number, o.token_number, ${orderDateExpr()} AS d, o.order_type_name, o.order_type,
                o.customer_name, o.total_cents, o.discount_type, o.discount_value, o.discount_cents,
                o.discount_reason, o.discount_note, o.discount_at,
                COALESCE(NULLIF(u.full_name, ''), u.username, '') AS by_name
         FROM orders o LEFT JOIN staff_users u ON u.user_id = o.discount_by_user_id
         WHERE ${dScope.sql} AND o.discount_cents > 0
         ORDER BY o.discount_at DESC`
      )
      .all(shopId, ...dScope.params)
      .map((r) => ({
        orderId: r.order_id,
        orderNumber: r.order_number,
        tokenNumber: r.token_number == null || r.token_number === "" ? null : Number(r.token_number),
        businessDate: r.d || "",
        orderType: r.order_type_name || r.order_type || "",
        customerName: r.customer_name || "",
        totalCents: Number(r.total_cents || 0),
        discountType: r.discount_type,
        discountValue: Number(r.discount_value || 0),
        discountCents: Number(r.discount_cents || 0),
        reason: r.discount_reason || "",
        note: r.discount_note || "",
        at: r.discount_at || "",
        by: r.by_name || "",
      }));
  } catch {
    discounts = [];
  }

  // Delivery call-backs (admin undid Delivered, or took the order back from the rider).
  let callbacks = [];
  try {
    callbacks = db
      .prepare(
        `SELECT cb.callback_id, cb.order_id, cb.kind, cb.rider_name, cb.from_status, cb.reason, cb.created_at,
                cb.new_rider_name,
                o.order_number, o.token_number, o.customer_name, o.total_cents, o.block_number,
                COALESCE(NULLIF(u.full_name, ''), u.username, cb.by_user_id) AS by_name
         FROM delivery_callbacks cb
         JOIN orders o ON o.order_id = cb.order_id
         LEFT JOIN staff_users u ON u.user_id = cb.by_user_id
         WHERE cb.shop_id = ? AND ${filters.shiftId ? "o.business_shift_id = ?" : "substr(cb.created_at, 1, 10) >= ? AND substr(cb.created_at, 1, 10) <= ?"}
         ORDER BY cb.created_at DESC LIMIT 300`
      )
      .all(shopId, ...(filters.shiftId ? [filters.shiftId] : [filters.from, filters.to]))
      .map((r) => ({
        callbackId: r.callback_id,
        orderId: r.order_id,
        orderNumber: r.order_number,
        tokenNumber: r.token_number == null || r.token_number === "" ? null : Number(r.token_number),
        customerName: r.customer_name || "",
        blockNumber: r.block_number || "",
        totalCents: Number(r.total_cents || 0),
        kind: r.kind,
        riderName: r.rider_name || "",
        newRiderName: r.new_rider_name || "",
        fromStatus: r.from_status || "",
        reason: r.reason || "",
        at: r.created_at,
        by: r.by_name || "",
      }));
  } catch {
    callbacks = [];
  }

  return {
    discounts,
    callbacks,
    voidCount: voids.length,
    editCount: edits.length,
    voids,
    edits,
    priceAudits,
  };
}

function deliveryDateClause(filters, columnSql) {
  if (filters.shiftId) {
    return {
      sql: `o.business_shift_id = ?`,
      params: [filters.shiftId],
    };
  }
  return {
    sql: `${columnSql} >= ? AND ${columnSql} <= ?`,
    params: [filters.from, filters.to],
  };
}

function buildRiderCashHandover(db, shopId, filters) {
  const handedScope = deliveryDateClause(
    filters,
    `COALESCE(NULLIF(o.business_date, ''), substr(h.created_at, 1, 10))`
  );
  const handedRows = db
    .prepare(
      `SELECT h.driver_user_id AS rider_user_id,
              COALESCE(NULLIF(u.full_name, ''), u.username, h.driver_user_id) AS rider_name,
              COUNT(*) AS handover_count,
              SUM(h.amount_cents) AS amount_cents,
              MIN(h.created_at) AS first_at,
              MAX(h.created_at) AS last_at
       FROM delivery_cash_handovers h
       INNER JOIN orders o ON o.order_id = h.order_id AND o.tenant_id = h.shop_id
       LEFT JOIN staff_users u ON u.shop_id = h.shop_id AND u.user_id = h.driver_user_id
       WHERE h.shop_id = ?
         AND o.is_test = 1
         AND ${handedScope.sql}
       GROUP BY h.driver_user_id, rider_name
       ORDER BY amount_cents DESC, rider_name ASC`
    )
    .all(shopId, ...handedScope.params)
    .map((r) => ({
      riderUserId: r.rider_user_id,
      riderName: r.rider_name,
      handoverCount: Number(r.handover_count || 0),
      amountCents: Number(r.amount_cents || 0),
      firstAt: r.first_at || "",
      lastAt: r.last_at || "",
    }));

  const pendingScope = deliveryDateClause(
    filters,
    `COALESCE(NULLIF(o.business_date, ''), substr(r.reported_at, 1, 10))`
  );
  const pendingRows = db
    .prepare(
      `SELECT r.driver_user_id AS rider_user_id,
              COALESCE(NULLIF(u.full_name, ''), u.username, r.driver_user_id) AS rider_name,
              COUNT(*) AS pending_count,
              SUM(r.amount_cents) AS amount_cents
       FROM delivery_order_payment_reports r
       INNER JOIN orders o ON o.order_id = r.order_id AND o.tenant_id = r.shop_id
       INNER JOIN order_delivery_claims c
         ON c.shop_id = r.shop_id AND c.order_id = r.order_id
         AND c.driver_user_id = r.driver_user_id
       LEFT JOIN delivery_order_lifecycle l
         ON l.shop_id = r.shop_id AND l.order_id = r.order_id
       LEFT JOIN staff_users u ON u.shop_id = r.shop_id AND u.user_id = r.driver_user_id
       WHERE r.shop_id = ?
         AND r.report_type = 'CASH_WITH_BOY'
         AND o.is_test = 1
         AND o.status = 'OPEN'
         AND o.fulfillment_behavior = 'DELIVERY'
         AND l.status = 'DELIVERED'
         AND NOT EXISTS (
           SELECT 1 FROM delivery_cash_handovers h
           WHERE h.shop_id = r.shop_id AND h.order_id = r.order_id
         )
         AND ${pendingScope.sql}
       GROUP BY r.driver_user_id, rider_name
       ORDER BY amount_cents DESC, rider_name ASC`
    )
    .all(shopId, ...pendingScope.params)
    .map((r) => ({
      riderUserId: r.rider_user_id,
      riderName: r.rider_name,
      pendingCount: Number(r.pending_count || 0),
      amountCents: Number(r.amount_cents || 0),
    }));

  const handedTotal = handedRows.reduce((n, r) => n + r.amountCents, 0);
  const pendingTotal = pendingRows.reduce((n, r) => n + r.amountCents, 0);
  return {
    handedOver: handedRows,
    pendingWithBoy: pendingRows,
    totals: {
      handedOverCents: handedTotal,
      handedOverCount: handedRows.reduce((n, r) => n + r.handoverCount, 0),
      pendingCents: pendingTotal,
      pendingCount: pendingRows.reduce((n, r) => n + r.pendingCount, 0),
    },
    note: "Cashier-confirmed rider cash handovers vs still-pending CASH_WITH_BOY. Not a ledger Z-report.",
  };
}

function buildCommissionStatus(db, shopId, filters) {
  const dateSql = filters.shiftId
    ? `a.business_date = (
         SELECT business_date FROM shop_business_shifts
         WHERE shop_id = ? AND shift_id = ?
       )`
    : `a.business_date >= ? AND a.business_date <= ?`;
  const dateParams = filters.shiftId
    ? [shopId, filters.shiftId]
    : [filters.from, filters.to];

  const rows = db
    .prepare(
      `SELECT a.rider_user_id,
              COALESCE(NULLIF(u.full_name, ''), u.username, a.rider_user_id) AS rider_name,
              a.business_date,
              a.accrual_id,
              a.eligible_delivery_count,
              a.total_bill_minor,
              a.delivery_charge_minor,
              a.amount_minor AS accrued_minor,
              COALESCE(s.commission_minor, 0) AS paid_minor,
              CASE WHEN s.settlement_id IS NULL THEN 0 ELSE 1 END AS settled
       FROM delivery_commission_accruals a
       LEFT JOIN delivery_rider_net_settlements s ON s.accrual_id = a.accrual_id
       LEFT JOIN staff_users u ON u.shop_id = a.shop_id AND u.user_id = a.rider_user_id
       WHERE a.shop_id = ?
         AND ${dateSql}
       ORDER BY a.business_date DESC, rider_name ASC`
    )
    .all(shopId, ...dateParams)
    .map((r) => {
      const accrued = Number(r.accrued_minor || 0);
      const paid = Number(r.paid_minor || 0);
      return {
        accrualId: r.accrual_id,
        riderUserId: r.rider_user_id,
        riderName: r.rider_name,
        businessDate: r.business_date,
        deliveryCount: Number(r.eligible_delivery_count || 0),
        billCents: Number(r.total_bill_minor || 0),
        deliveryChargeCents: Number(r.delivery_charge_minor || 0),
        accruedCents: accrued,
        paidCents: paid,
        payableCents: Math.max(0, accrued - paid),
        settled: Boolean(r.settled),
      };
    });

  const byRiderMap = new Map();
  for (const row of rows) {
    if (!byRiderMap.has(row.riderUserId)) {
      byRiderMap.set(row.riderUserId, {
        riderUserId: row.riderUserId,
        riderName: row.riderName,
        accrualCount: 0,
        deliveryCount: 0,
        accruedCents: 0,
        paidCents: 0,
        payableCents: 0,
      });
    }
    const agg = byRiderMap.get(row.riderUserId);
    agg.accrualCount += 1;
    agg.deliveryCount += row.deliveryCount;
    agg.accruedCents += row.accruedCents;
    agg.paidCents += row.paidCents;
    agg.payableCents += row.payableCents;
  }

  return {
    accruals: rows,
    byRider: [...byRiderMap.values()].sort(
      (a, b) => b.accruedCents - a.accruedCents || a.riderName.localeCompare(b.riderName)
    ),
    totals: {
      accrualCount: rows.length,
      deliveryCount: rows.reduce((n, r) => n + r.deliveryCount, 0),
      accruedCents: rows.reduce((n, r) => n + r.accruedCents, 0),
      paidCents: rows.reduce((n, r) => n + r.paidCents, 0),
      payableCents: rows.reduce((n, r) => n + r.payableCents, 0),
    },
    note: "Commission subledger only — accrued vs paid via rider net settlement. Not shop general ledger.",
  };
}

function listScopedOrders(db, shopId, filters) {
  const scope = orderScopeSql(filters);
  return db
    .prepare(
      `SELECT o.order_id, o.order_number, o.order_type, o.order_type_name,
              o.fulfillment_behavior, o.status, o.total_cents, o.goods_cents,
              o.net_cents, o.tax_cents, o.delivery_charge_cents,
              o.currency_code, o.currency_label, o.currency_decimals,
              o.customer_name, o.customer_phone, o.created_at, o.business_date,
              o.business_shift_id, o.token_number, o.customer_id, o.discount_cents,
              ${orderDateExpr()} AS report_date
       FROM orders o
       WHERE ${scope.sql}
       ORDER BY o.created_at ASC, o.order_number ASC`
    )
    .all(shopId, ...scope.params);
}

function paymentSnapshot(db, shopId, order) {
  try {
    const summary = readAllocationSummary(
      db,
      shopId,
      order.order_id,
      Number(order.total_cents || 0)
    );
    return {
      cashCents: summary.cashCents,
      bankCents: summary.bankCents,
      creditCents: summary.creditCents,
      advanceCents: summary.advanceCents || 0,
      paidCents: summary.paidCents,
      balanceCents: summary.balanceCents,
      unallocatedCents: summary.unallocatedCents,
      paymentStatus: summary.paymentStatus,
    };
  } catch {
    return {
      cashCents: 0,
      bankCents: 0,
      creditCents: 0,
      advanceCents: 0,
      paidCents: 0,
      balanceCents: Number(order.total_cents || 0),
      unallocatedCents: Number(order.total_cents || 0),
      paymentStatus: "UNPAID",
    };
  }
}

export function listReportShifts(shopId, limit = 30) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT shift_id, business_date, status, opened_at, closed_at, last_token_number
       FROM shop_business_shifts
       WHERE shop_id = ?
       ORDER BY opened_at DESC
       LIMIT ?`
    )
    .all(shopId, Math.min(Math.max(Number(limit) || 30, 1), 100));
  return rows.map((r) => ({
    shiftId: r.shift_id,
    businessDate: r.business_date,
    status: r.status,
    openedAt: r.opened_at,
    closedAt: r.closed_at || null,
    lastTokenNumber: Number(r.last_token_number || 0),
  }));
}

/** Short names ("Ila", "Al salam") for the Payment mode column; filled with the labels. */
let bankShortLabels = new Map();

/** Bank account names for this shop: "BBK · Shop current". */
function bankAccountLabels(db, shopId) {
  const map = new Map();
  bankShortLabels = new Map();
  try {
    for (const r of db
      .prepare(`SELECT account_id, display_name, bank_name FROM shop_bank_accounts WHERE shop_id = ?`)
      .all(shopId)) {
      const label = [r.bank_name, r.display_name].map((x) => String(x || "").trim()).filter(Boolean);
      map.set(r.account_id, [...new Set(label)].join(" · ") || "Bank");
      bankShortLabels.set(r.account_id, String(r.bank_name || r.display_name || "Bank").trim());
    }
  } catch {
    /* older DB */
  }
  return map;
}

/** Bank money of one order, per bank account (split allocations + legacy one-shot payment). */
function makeOrderBankParts(db, shopId) {
  const alloc = db.prepare(
    `SELECT bank_account_id, SUM(bank_cents) AS cents FROM order_payment_allocations
     WHERE shop_id = ? AND order_id = ? AND bank_cents > 0 GROUP BY bank_account_id`
  );
  const legacy = db.prepare(
    `SELECT bank_account_id, amount_cents FROM order_settlements
     WHERE shop_id = ? AND order_id = ? AND tender = 'BANK'`
  );
  return (orderId) => {
    const parts = new Map();
    for (const r of alloc.all(shopId, orderId)) {
      const id = r.bank_account_id || "";
      parts.set(id, (parts.get(id) || 0) + Number(r.cents || 0));
    }
    const l = legacy.get(shopId, orderId);
    if (l && Number(l.amount_cents) > 0) {
      const id = l.bank_account_id || "";
      parts.set(id, (parts.get(id) || 0) + Number(l.amount_cents || 0));
    }
    return [...parts.entries()].map(([accountId, cents]) => ({ accountId, cents }));
  };
}

/** Rider settlements paid by bank (latest tender version), in the report scope. */
function riderBankTransfers(db, shopId, filters) {
  try {
    let where = `s.shop_id = ? AND s.business_date >= ? AND s.business_date <= ?`;
    let params = [shopId, filters.from, filters.to];
    if (filters.shiftId) {
      const sh = db
        .prepare(`SELECT business_date FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`)
        .get(shopId, filters.shiftId);
      if (!sh?.business_date) return [];
      where = `s.shop_id = ? AND s.business_date = ?`;
      params = [shopId, sh.business_date];
    }
    return db
      .prepare(
        `SELECT s.settlement_id, s.business_date, s.created_at,
                COALESCE(NULLIF(u.full_name, ''), u.username, s.rider_user_id) AS rider_name,
                t.bank_minor, t.bank_account_id, t.created_at AS tender_at
         FROM delivery_rider_net_settlements s
         JOIN delivery_rider_tender_events t ON t.settlement_id = s.settlement_id AND t.shop_id = s.shop_id
         LEFT JOIN staff_users u ON u.user_id = s.rider_user_id AND u.shop_id = s.shop_id
         WHERE ${where}
           AND t.version = (SELECT MAX(version) FROM delivery_rider_tender_events x WHERE x.settlement_id = s.settlement_id)
           AND t.bank_minor > 0
         ORDER BY s.business_date, s.created_at`
      )
      .all(...params)
      .map((r) => ({
        settlementId: r.settlement_id,
        businessDate: r.business_date,
        riderName: r.rider_name || "",
        cents: Number(r.bank_minor || 0),
        accountId: r.bank_account_id || "",
        at: r.tender_at || r.created_at || "",
      }));
  } catch {
    return [];
  }
}

/**
 * Rider cash (standard report): one row per rider per delivery day, from the
 * daily rider settlements — bills, total, shop paid, credit, commission
 * (deducted at settlement; for unsettled days the commission earned so far),
 * cash / bank received and cash still with the rider.
 */
function buildRiderDays(db, shopId, filters, actor, riderFilter) {
  const scope = filters.shiftId
    ? { sql: "o.business_shift_id = ?", params: [filters.shiftId] }
    : { sql: "o.business_date >= ? AND o.business_date <= ?", params: [filters.from, filters.to] };
  let pairs = [];
  try {
    pairs = db
      .prepare(
        `SELECT DISTINCT c.driver_user_id AS rider, o.business_date AS day
         FROM orders o
         JOIN order_delivery_claims c ON c.shop_id = o.tenant_id AND c.order_id = o.order_id
         JOIN delivery_order_lifecycle l ON l.shop_id = o.tenant_id AND l.order_id = o.order_id
         WHERE o.tenant_id = ? AND o.is_test = 1 AND o.status = 'OPEN'
           AND o.fulfillment_behavior = 'DELIVERY' AND l.status = 'DELIVERED'
           AND o.business_date IS NOT NULL AND ${scope.sql}
         UNION
         SELECT s.rider_user_id AS rider, s.business_date AS day
         FROM delivery_rider_net_settlements s
         WHERE s.shop_id = ? AND ${
           filters.shiftId
             ? "s.business_date = (SELECT business_date FROM shop_business_shifts WHERE shift_id = ?)"
             : "s.business_date >= ? AND s.business_date <= ?"
         }`
      )
      .all(shopId, ...scope.params, shopId, ...(filters.shiftId ? [filters.shiftId] : [filters.from, filters.to]));
  } catch {
    pairs = [];
  }
  const names = new Map();
  try {
    for (const r of db.prepare(`SELECT user_id, full_name, username FROM staff_users WHERE shop_id = ?`).all(shopId)) {
      names.set(r.user_id, r.full_name || r.username || r.user_id);
    }
  } catch {
    /* ignore */
  }
  const bankLabels = bankAccountLabels(db, shopId);
  let riders = [];
  try {
    riders = (listShopRiders(shopId).riders || []).map((r) => ({ userId: r.userId, name: r.name }));
  } catch {
    riders = [];
  }
  for (const p of pairs) {
    if (!riders.some((r) => r.userId === p.rider)) riders.push({ userId: p.rider, name: names.get(p.rider) || p.rider });
  }
  riders.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const rows = [];
  for (const p of pairs) {
    if (riderFilter && p.rider !== riderFilter) continue;
    let day;
    try {
      day = riderDayReport(shopId, p.rider, p.day);
    } catch (err) {
      rows.push({ riderUserId: p.rider, riderName: names.get(p.rider) || p.rider, businessDate: p.day, error: err.message });
      continue;
    }
    let commission = day.commissionSettledMinor;
    let commissionPending = false;
    if (day.stillWithRiderMinor > 0 || day.settlementCount === 0) {
      // Not (fully) settled: show the commission earned so far for that day.
      try {
        const pv = previewCommissionAccrual(shopId, p.rider, p.day, actor);
        const earned = Number(pv.earnedCommissionMinor || 0);
        if (earned > commission) {
          commission = earned;
          commissionPending = true;
        }
      } catch {
        /* no commission rule / no permission: keep settled commission */
      }
    }
    const status = day.billCount === 0 ? "No deliveries" : day.stillWithRiderMinor > 0 ? (day.settlementCount ? "Part settled" : "Pending") : "Settled";
    rows.push({
      riderUserId: p.rider,
      riderName: names.get(p.rider) || p.rider,
      businessDate: p.day,
      billCount: day.billCount,
      totalCents: day.totalMinor,
      shopPaidCents: day.shopPaidMinor,
      creditCents: day.creditMinor,
      commissionCents: commission,
      commissionPending,
      cashCents: day.cashReceivedMinor,
      bankCents: day.bankReceivedMinor,
      bankParts: day.bankParts.map((b) => ({ ...b, label: bankShortLabels.get(b.accountId) || bankLabels.get(b.accountId) || "Bank" })),
      netReceivedCents: day.cashReceivedMinor + day.bankReceivedMinor,
      stillWithRiderCents: day.stillWithRiderMinor,
      status,
      lastSettledAt: day.lastSettledAt,
      bills: day.bills.map((b) => ({
        tokenNumber: b.tokenNumber,
        orderNumber: b.orderNumber,
        customerName: b.customerName || "",
        blockNumber: b.blockNumber || "",
        totalCents: b.orderTotalMinor,
        shopPaidCents: b.shopPaidMinor,
        creditCents: b.creditMinor,
        cashWithRiderCents: b.cashWithRiderMinor,
        settled: Boolean(b.settled),
      })),
    });
  }
  rows.sort((a, b) => String(b.businessDate).localeCompare(String(a.businessDate)) || String(a.riderName).localeCompare(String(b.riderName)));
  const sum = (k) => rows.reduce((n, r) => n + Number(r[k] || 0), 0);
  return {
    riders,
    riderFilter: riderFilter || "",
    rows,
    totals: {
      billCount: sum("billCount"),
      totalCents: sum("totalCents"),
      shopPaidCents: sum("shopPaidCents"),
      creditCents: sum("creditCents"),
      commissionCents: sum("commissionCents"),
      cashCents: sum("cashCents"),
      bankCents: sum("bankCents"),
      netReceivedCents: sum("netReceivedCents"),
      stillWithRiderCents: sum("stillWithRiderCents"),
    },
  };
}

export function getShopReports(shopId, query = {}, options = {}) {
  const filters = parseFilters(shopId, query);
  const db = getDb();
  const money = moneyMeta(shopId);
  const orders = listScopedOrders(db, shopId, filters);
  const riderFilterId = String(query.riderId || "").trim();
  const riderDays = buildRiderDays(db, shopId, filters, options.actor || null, riderFilterId);

  const dailyMap = new Map();
  const typeMap = new Map();
  const payments = {
    cashCents: 0,
    bankCents: 0,
    creditCents: 0,
    advanceCents: 0,
    paidCents: 0,
    outstandingCents: 0,
    byStatus: { PAID: 0, CREDIT: 0, PARTIAL: 0, UNPAID: 0 },
  };
  const unpaid = [];
  const paymentBills = [];
  // Bank money per account (counter bills + rider bank transfers).
  const bankLabels = bankAccountLabels(db, shopId);
  const orderBankParts = makeOrderBankParts(db, shopId);
  const bankMap = new Map();
  const bankRow = (accountId) => {
    if (!bankMap.has(accountId)) {
      bankMap.set(accountId, {
        accountId,
        label: bankLabels.get(accountId) || (accountId ? "Bank account" : "Bank (no account)"),
        counterBills: 0,
        counterCents: 0,
        riderCount: 0,
        riderCents: 0,
        receiptCents: 0,
        advanceCents: 0,
        totalCents: 0,
        payoutCents: 0,
        officeCents: 0,
        transferCents: 0,
        bills: [],
        riderTransfers: [],
        receipts: [],
        advances: [],
      });
    }
    return bankMap.get(accountId);
  };
  let goodsCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  let deliveryCents = 0;
  let totalCents = 0;

  // Customer for each bill: the order's customer, or (sold without one) the
  // customer the credit was given to at payment time.
  const creditCustomerStmt = db.prepare(
    `SELECT c.name, c.phone, c.customer_no FROM order_payment_allocations a
     JOIN shop_customers c ON c.customer_id = a.credit_customer_id AND c.shop_id = a.shop_id
     WHERE a.shop_id = ? AND a.order_id = ? AND a.credit_cents > 0
     ORDER BY a.created_at LIMIT 1`
  );
  const orderCustomerStmt = db.prepare(
    `SELECT c.customer_no FROM orders o JOIN shop_customers c ON c.customer_id = o.customer_id AND c.shop_id = o.tenant_id
     WHERE o.order_id = ?`
  );
  const customerOf = (order, pay) => {
    let name = String(order.customer_name || "").trim();
    let phone = String(order.customer_phone || "").trim();
    let code = "";
    try {
      const own = orderCustomerStmt.get(order.order_id);
      if (own?.customer_no != null) code = formatCustomerCode(own.customer_no);
      if (!name && pay.creditCents > 0) {
        const c = creditCustomerStmt.get(shopId, order.order_id);
        if (c) {
          name = String(c.name || "").trim();
          phone = phone || String(c.phone || "").trim();
          if (c.customer_no != null) code = formatCustomerCode(c.customer_no);
        }
      }
    } catch {
      /* older DB */
    }
    return { name, phone, code };
  };

  // Customers tab: per-customer totals (the order's customer, else the credit customer).
  // "+credit_customer_id" keeps SQLite on the (shop, order) index: one bill's rows, not every credit row.
  const creditCidStmt = db.prepare(
    `SELECT credit_customer_id AS cid FROM order_payment_allocations
     WHERE shop_id = ? AND order_id = ? AND credit_cents > 0 AND +credit_customer_id IS NOT NULL
     ORDER BY created_at LIMIT 1`
  );
  const customerMap = new Map();

  for (const order of orders) {
    const pay = paymentSnapshot(db, shopId, order);
    const cust = customerOf(order, pay);
    let cid = order.customer_id || "";
    if (!cid && pay.creditCents > 0) {
      try {
        cid = creditCidStmt.get(shopId, order.order_id)?.cid || "";
      } catch {
        cid = "";
      }
    }
    if (cid) {
      if (!customerMap.has(cid)) {
        customerMap.set(cid, {
          customerId: cid, customerCode: cust.code, name: cust.name, phone: cust.phone,
          billCount: 0, totalCents: 0, paidCents: 0, creditCents: 0, collectedCents: 0, creditDueCents: 0, lastOrderAt: "",
        });
      }
      const cr = customerMap.get(cid);
      cr.billCount += 1;
      cr.totalCents += Number(order.total_cents || 0);
      cr.paidCents += pay.paidCents;
      cr.creditCents += pay.creditCents;
      if (!cr.customerCode && cust.code) cr.customerCode = cust.code;
      if (!cr.name && cust.name) cr.name = cust.name;
      if (!cr.phone && cust.phone) cr.phone = cust.phone;
      if (String(order.created_at || "") > cr.lastOrderAt) cr.lastOrderAt = order.created_at || "";
    }
    const creditCollected = pay.creditCents > 0 ? Math.min(pay.creditCents, creditCollectedForOrder(db, shopId, order.order_id)) : 0;
    const day = order.report_date || filters.from;
    if (!dailyMap.has(day)) {
      dailyMap.set(day, {
        businessDate: day,
        orderCount: 0,
        goodsCents: 0,
        taxCents: 0,
        deliveryCents: 0,
        totalCents: 0,
        paidCents: 0,
        creditCents: 0,
        outstandingCents: 0,
      });
    }
    const daily = dailyMap.get(day);
    daily.orderCount += 1;
    daily.goodsCents += Number(order.goods_cents || 0);
    daily.taxCents += Number(order.tax_cents || 0);
    daily.deliveryCents += Number(order.delivery_charge_cents || 0);
    daily.totalCents += Number(order.total_cents || 0);
    daily.paidCents += pay.paidCents;
    daily.creditCents += pay.creditCents;
    daily.outstandingCents += pay.unallocatedCents;

    const typeKey =
      String(order.order_type_name || order.order_type || "UNKNOWN").trim() ||
      "UNKNOWN";
    if (!typeMap.has(typeKey)) {
      typeMap.set(typeKey, {
        orderType: typeKey,
        orderCount: 0,
        totalCents: 0,
        paidCents: 0,
        creditCents: 0,
        outstandingCents: 0,
      });
    }
    const typeRow = typeMap.get(typeKey);
    typeRow.orderCount += 1;
    typeRow.totalCents += Number(order.total_cents || 0);
    typeRow.paidCents += pay.paidCents;
    typeRow.creditCents += pay.creditCents;
    typeRow.outstandingCents += pay.unallocatedCents;

    payments.cashCents += pay.cashCents;
    payments.bankCents += pay.bankCents;
    payments.creditCents += pay.creditCents;
    payments.advanceCents += pay.advanceCents || 0;
    payments.paidCents += pay.paidCents;
    payments.outstandingCents += pay.unallocatedCents;
    payments.byStatus[pay.paymentStatus] =
      (payments.byStatus[pay.paymentStatus] || 0) + 1;

    goodsCents += Number(order.goods_cents || 0);
    discountCents += Number(order.discount_cents || 0);
    taxCents += Number(order.tax_cents || 0);
    deliveryCents += Number(order.delivery_charge_cents || 0);
    totalCents += Number(order.total_cents || 0);

    const bankParts = pay.bankCents > 0 ? orderBankParts(order.order_id) : [];
    for (const part of bankParts) {
      const row = bankRow(part.accountId);
      row.counterBills += 1;
      row.counterCents += part.cents;
      row.totalCents += part.cents;
      row.bills.push({
        orderId: order.order_id,
        orderNumber: order.order_number,
        tokenNumber: order.token_number == null || order.token_number === "" ? null : Number(order.token_number),
        businessDate: day,
        customerName: cust.name,
        customerCode: cust.code,
        cents: part.cents,
        createdAt: order.created_at,
      });
    }
    paymentBills.push({
      bankAccounts: bankParts.map((part) => ({
        accountId: part.accountId,
        label: bankRow(part.accountId).label,
        shortLabel: bankShortLabels.get(part.accountId) || "Bank",
        cents: part.cents,
      })),
      orderId: order.order_id,
      orderNumber: order.order_number,
      tokenNumber:
        order.token_number == null || order.token_number === ""
          ? null
          : Number(order.token_number),
      businessDate: day,
      orderType: typeKey,
      customerName: cust.name,
        customerCode: cust.code,
      customerPhone: cust.phone,
      totalCents: Number(order.total_cents || 0),
      goodsCents: Number(order.goods_cents || 0),
      taxCents: Number(order.tax_cents || 0),
      deliveryCents: Number(order.delivery_charge_cents || 0),
      discountCents: Number(order.discount_cents || 0),
      cashCents: pay.cashCents,
      bankCents: pay.bankCents,
      advanceCents: pay.advanceCents || 0,
      paidCents: pay.paidCents,
      creditCents: pay.creditCents,
      creditCollectedCents: creditCollected,
      outstandingCents: pay.unallocatedCents,
      paymentStatus: pay.paymentStatus,
      createdAt: order.created_at,
    });

    if (pay.unallocatedCents > 0 || pay.creditCents - creditCollected > 0) {
      unpaid.push({
        orderId: order.order_id,
        orderNumber: order.order_number,
        businessDate: day,
        orderType: typeKey,
        customerName: cust.name,
        customerCode: cust.code,
        customerPhone: cust.phone,
        totalCents: Number(order.total_cents || 0),
        paidCents: pay.paidCents,
        creditCents: pay.creditCents,
        creditCollectedCents: creditCollected,
        creditOpenCents: pay.creditCents - creditCollected,
        outstandingCents: pay.unallocatedCents,
        paymentStatus: pay.paymentStatus,
        createdAt: order.created_at,
      });
    }
  }

  // Rider handed the day's cash over by bank: those bills were cash with the rider,
  // but the money reached the shop's bank, so it moves from Cash to Bank in the totals.
  let riderBankCents = 0;
  for (const t of riderBankTransfers(db, shopId, filters)) {
    riderBankCents += t.cents;
    const row = bankRow(t.accountId);
    row.riderCount += 1;
    row.riderCents += t.cents;
    row.totalCents += t.cents;
    row.riderTransfers.push(t);
  }
  // Credit collected (payment receipts) in this range: cash, and bank per account.
  const creditReceipts = listReceiptsInRange(shopId, filters.from, filters.to, filters.shiftId || "");
  const creditCollected = { cashCents: 0, bankCents: 0, advanceCents: 0, totalCents: 0, count: 0 };
  for (const r of creditReceipts) {
    if (r.status !== "ACTIVE") continue;
    creditCollected.cashCents += r.cashCents;
    creditCollected.bankCents += r.bankCents;
    creditCollected.advanceCents += Number(r.advanceCents || 0);
    creditCollected.totalCents += r.totalCents;
    creditCollected.count += 1;
    if (r.bankCents > 0) {
      const row = bankRow(r.bankAccountId || "");
      row.receiptCents += r.bankCents;
      row.totalCents += r.bankCents;
      row.receipts.push({ receiptNo: r.receiptNo, customerName: r.customerName, businessDate: r.businessDate, cents: r.bankCents });
    }
  }
  // Customer advance in this range: received / used / given back.
  let advance = null;
  try {
    advance = advanceReport(db, shopId, filters.from, filters.to);
  } catch {
    advance = null;
  }
  for (const m of advance?.movements || []) {
    if (!(m.bankCents > 0) || (m.kind !== "RECEIVED" && m.kind !== "RETURNED")) continue;
    const row = bankRow(m.bankAccountId || "");
    const signed = m.kind === "RECEIVED" ? m.bankCents : -m.bankCents;
    row.advanceCents += signed;
    row.totalCents += signed;
    row.advances.push({ businessDate: m.businessDate, customerName: m.name || "", ref: m.ref || "", kind: m.kind, cents: signed });
  }
  // Cash in hand = cash from bills + credit collected in cash + advance received in cash
  //   − advance given back in cash − rider cash paid into the bank.
  const cashInHand = {
    billsCents: payments.cashCents,
    creditCollectedCents: creditCollected.cashCents,
    advanceInCents: advance?.receivedCashCents || 0,
    advanceOutCents: advance?.returnedCashCents || 0,
    riderBankCents,
  };
  // Money paid out (Admin payouts): drawer cash leaves cash in hand; petty cash is its own pot;
  // bank parts are shown per account (money in to the bank stays as it is).
  let payouts = null;
  try {
    payouts = payoutTotals(shopId, { from: filters.from, to: filters.to, shiftId: filters.shiftId || "" });
  } catch {
    payouts = null;
  }
  cashInHand.payoutsCents = payouts?.cashCents || 0;
  for (const [accountId, cents] of Object.entries(payouts?.byBank || {})) bankRow(accountId).payoutCents += cents;
  // Money the office recorded for the shop (not from this POS), signed: out is negative.
  let office = null;
  try {
    office = officeTotals(shopId, { from: filters.from, to: filters.to, shiftId: filters.shiftId || "" });
  } catch {
    office = null;
  }
  cashInHand.officeCents = office?.cashCents || 0;
  for (const [accountId, cents] of Object.entries(office?.byBank || {})) if (accountId) bankRow(accountId).officeCents += cents;
  // Transfers between the shop's own accounts (signed: money out of an account is negative).
  let transfers = null;
  try {
    transfers = transferTotals(shopId, { from: filters.from, to: filters.to, shiftId: filters.shiftId || "" });
  } catch {
    transfers = null;
  }
  cashInHand.transfersCents = transfers?.drawerCents || 0;
  for (const [accountId, cents] of Object.entries(transfers?.byBank || {})) if (accountId) bankRow(accountId).transferCents += cents;
  cashInHand.totalCents =
    cashInHand.billsCents + cashInHand.creditCollectedCents + cashInHand.advanceInCents - cashInHand.advanceOutCents - riderBankCents
    - cashInHand.payoutsCents + cashInHand.officeCents + cashInHand.transfersCents;
  // Money actually received, by where it went (bills paid by bank + rider hand-over by bank).
  const receivedCashCents = payments.cashCents - riderBankCents;
  const receivedBankCents = payments.bankCents + riderBankCents;
  // Opening per bank = the first shift's opening amounts in this range; balance = opening + money in
  // − paid out ± office entries ± transfers. Banks with only an opening still get a row.
  const moneyCounts = (() => {
    try {
      return countsInRange(shopId, { from: filters.from, to: filters.to, shiftId: filters.shiftId || "" });
    } catch {
      return [];
    }
  })();
  const firstOpen = moneyCounts.find((c) => c.open);
  if (firstOpen) {
    for (const l of firstOpen.open.lines || []) {
      if (!String(l.key).startsWith("BANK:")) continue;
      const row = bankRow(l.key.slice(5));
      row.openingCents = Number(l.cents || 0);
    }
  }
  for (const row of bankMap.values()) {
    row.openingFrom = firstOpen && row.openingCents != null ? firstOpen.businessDate : "";
    row.balanceCents = row.openingCents == null ? null
      : row.openingCents + row.totalCents - Number(row.payoutCents || 0) + Number(row.officeCents || 0) + Number(row.transferCents || 0);
  }
  const bankAccounts = [...bankMap.values()].sort((a, b) => b.totalCents - a.totalCents);
  // Drawer / locker / petty: opening (first shift) + this range's movements = balance (same sums as the count).
  const cashAccounts = (() => {
    if (!firstOpen) return [];
    const openBy = new Map((firstOpen.open.lines || []).map((l) => [l.key, Number(l.cents || 0)]));
    const move = {
      DRAWER: cashInHand.totalCents,
      LOCKER: Number(transfers?.lockerCents || 0),
      PETTY: -Number(payouts?.pettyCents || 0) + Number(office?.pettyCents || 0) + Number(transfers?.pettyCents || 0),
    };
    // Money in and money out shown apart (In − Out = the movement above).
    const gross = { DRAWER: { in: 0, out: 0 }, LOCKER: { in: 0, out: 0 }, PETTY: { in: 0, out: 0 } };
    for (const t of transfers?.list || []) {
      if (t.status !== "ACTIVE") continue;
      if (gross[t.from?.account]) gross[t.from.account].out += Number(t.amountCents || 0);
      if (gross[t.to?.account]) gross[t.to.account].in += Number(t.amountCents || 0);
    }
    for (const e of office?.list || []) {
      const k = e.where === "cash" ? "DRAWER" : e.where === "petty" ? "PETTY" : "";
      if (!k) continue;
      if (e.signedCents > 0) gross[k].in += e.signedCents;
      else gross[k].out -= e.signedCents;
    }
    gross.DRAWER.in += cashInHand.billsCents - riderBankCents + cashInHand.creditCollectedCents + cashInHand.advanceInCents;
    gross.DRAWER.out += cashInHand.advanceOutCents + cashInHand.payoutsCents;
    gross.PETTY.out += Number(payouts?.pettyCents || 0);
    const labels = { DRAWER: "Drawer cash", LOCKER: "Locker", PETTY: "Petty cash" };
    return Object.keys(labels).filter((k) => openBy.has(k) || move[k]).map((k) => {
      const openingCents = openBy.has(k) ? openBy.get(k) : null;
      return { key: k, label: labels[k], openingCents, movementCents: move[k], inCents: gross[k].in, outCents: gross[k].out,
        balanceCents: openingCents == null ? null : openingCents + move[k], openingFrom: firstOpen.businessDate };
    });
  })();
  const credit = buildCreditReport(db, shopId, filters, creditCollected, creditReceipts);

  // Customers tab: receipts in range, credit due now, and the shop's master name/code.
  for (const r of creditReceipts) {
    if (r.status !== "ACTIVE" || !r.customerId) continue;
    if (!customerMap.has(r.customerId)) {
      customerMap.set(r.customerId, {
        customerId: r.customerId, customerCode: r.customerCode, name: r.customerName, phone: r.customerPhone,
        billCount: 0, totalCents: 0, paidCents: 0, creditCents: 0, collectedCents: 0, creditDueCents: 0, lastOrderAt: "",
      });
    }
    customerMap.get(r.customerId).collectedCents += r.totalCents;
  }
  const customerIds = [...customerMap.keys()];
  const dueNow = creditOpenByCustomer(shopId, customerIds);
  if (customerIds.length) {
    try {
      const marks = customerIds.map(() => "?").join(",");
      for (const c of db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers WHERE shop_id = ? AND customer_id IN (${marks})`).all(shopId, ...customerIds)) {
        const row = customerMap.get(c.customer_id);
        row.name = c.name || row.name;
        row.phone = c.phone || row.phone;
        if (c.customer_no != null) row.customerCode = formatCustomerCode(c.customer_no);
      }
    } catch {
      /* older DB */
    }
  }
  for (const row of customerMap.values()) row.creditDueCents = dueNow.get(row.customerId) || 0;
  const customers = [...customerMap.values()].sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name));

  const scope = orderScopeSql(filters);
  const itemRows = db
    .prepare(
      `SELECT ol.item_id,
              ol.item_name,
              COALESCE(ol.variant_id, '') AS variant_id,
              COALESCE(NULLIF(ol.variant_name, ''), '') AS variant_name,
              COALESCE(NULLIF(mi.category, ''), 'Uncategorized') AS category,
              SUM(ol.quantity) AS quantity,
              SUM(ol.line_total_cents) AS revenue_cents,
              COUNT(DISTINCT ol.order_id) AS order_count
       FROM order_lines ol
       INNER JOIN orders o ON o.order_id = ol.order_id
       LEFT JOIN menu_items mi ON mi.item_id = ol.item_id
       WHERE ${scope.sql}
       GROUP BY ol.item_id, ol.item_name, COALESCE(ol.variant_id, ''),
                COALESCE(NULLIF(ol.variant_name, ''), ''), category
       ORDER BY revenue_cents DESC, quantity DESC, ol.item_name ASC,
                variant_name ASC`
    )
    .all(shopId, ...scope.params)
    .map((r) => {
      const variantName = r.variant_name || "";
      const itemName = variantName
        ? `${r.item_name} (${variantName})`
        : r.item_name;
      return {
        itemId: r.item_id,
        variantId: r.variant_id || "",
        variantName,
        itemName,
        baseItemName: r.item_name,
        category: r.category,
        quantity: Number(r.quantity || 0),
        revenueCents: Number(r.revenue_cents || 0),
        orderCount: Number(r.order_count || 0),
      };
    });

  const categoryMap = new Map();
  for (const item of itemRows) {
    if (!categoryMap.has(item.category)) {
      categoryMap.set(item.category, {
        category: item.category,
        quantity: 0,
        revenueCents: 0,
        itemCount: 0,
      });
    }
    const cat = categoryMap.get(item.category);
    cat.quantity += item.quantity;
    cat.revenueCents += item.revenueCents;
    cat.itemCount += 1;
  }

  let shift = null;
  if (filters.shiftId) {
    const row = db
      .prepare(
        `SELECT shift_id, business_date, status, opened_at, closed_at, last_token_number
         FROM shop_business_shifts WHERE shop_id = ? AND shift_id = ?`
      )
      .get(shopId, filters.shiftId);
    if (row) {
      shift = {
        shiftId: row.shift_id,
        businessDate: row.business_date,
        status: row.status,
        openedAt: row.opened_at,
        closedAt: row.closed_at || null,
        lastTokenNumber: Number(row.last_token_number || 0),
        orderCount: orders.length,
        totalCents,
        paidCents: payments.paidCents,
        creditCents: payments.creditCents,
        outstandingCents: payments.outstandingCents,
        cashCents: receivedCashCents,
        bankCents: receivedBankCents,
        riderBankCents,
        bankAccounts: bankAccounts.map(({ accountId, label, counterCents, riderCents, totalCents }) => ({
          accountId,
          label,
          counterCents,
          riderCents,
          totalCents,
        })),
      };
    }
  } else {
    const open = db
      .prepare(
        `SELECT shift_id, business_date, status, opened_at, closed_at, last_token_number
         FROM shop_business_shifts WHERE shop_id = ? AND status = 'OPEN'`
      )
      .get(shopId);
    if (open) {
      shift = {
        shiftId: open.shift_id,
        businessDate: open.business_date,
        status: open.status,
        openedAt: open.opened_at,
        closedAt: null,
        lastTokenNumber: Number(open.last_token_number || 0),
        note: "Open shift snapshot (not limited to the selected date range).",
      };
    }
  }

  return {
    filters: {
      from: filters.from,
      to: filters.to,
      shiftId: filters.shiftId,
      today: filters.today,
    },
    money,
    summary: {
      orderCount: orders.length,
      goodsCents,
      discountCents,
      taxCents,
      deliveryCents,
      totalCents,
      paidCents: payments.paidCents,
      creditCents: payments.creditCents,
      outstandingCents: payments.outstandingCents,
      cashCents: receivedCashCents,
      bankCents: receivedBankCents,
      riderBankCents,
      advanceUsedCents: payments.advanceCents,
      creditCollectedCents: creditCollected.totalCents,
      advanceReceivedCents: advance?.receivedCents || 0,
      cashInHandCents: cashInHand.totalCents,
      payoutsCents: payouts?.totalCents || 0,
      payoutsCashCents: payouts?.cashCents || 0,
      payoutsPettyCents: payouts?.pettyCents || 0,
      payoutsBankCents: payouts?.bankCents || 0,
      officeCashCents: office?.cashCents || 0,
      officePettyCents: office?.pettyCents || 0,
      officeBankCents: office?.bankCents || 0,
      transfersDrawerCents: transfers?.drawerCents || 0,
      transfersPettyCents: transfers?.pettyCents || 0,
      transfersLockerCents: transfers?.lockerCents || 0,
    },
    cashInHand,
    cashAccounts,
    payouts,
    office,
    transfers,
    moneyCounts,
    advance,
    credit,
    daily: [...dailyMap.values()].sort((a, b) =>
      a.businessDate.localeCompare(b.businessDate)
    ),
    payments,
    bankAccounts,
    creditReceipts,
    creditCollected,
    customers,
    paymentBills: paymentBills.sort((a, b) => {
      const dayCmp = String(b.businessDate || "").localeCompare(String(a.businessDate || ""));
      if (dayCmp) return dayCmp;
      const tokenA = Number(a.tokenNumber);
      const tokenB = Number(b.tokenNumber);
      const aOk = Number.isFinite(tokenA) && a.tokenNumber != null;
      const bOk = Number.isFinite(tokenB) && b.tokenNumber != null;
      if (aOk && bOk && tokenA !== tokenB) return tokenB - tokenA;
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    }),
    byOrderType: [...typeMap.values()].sort((a, b) => b.totalCents - a.totalCents),
    items: itemRows,
    categories: [...categoryMap.values()].sort(
      (a, b) => b.revenueCents - a.revenueCents
    ),
    unpaid: unpaid.sort((a, b) => b.outstandingCents - a.outstandingCents),
    shift,
    shifts: listReportShifts(shopId),
    stations: buildStationVolume(db, shopId, filters),
    hourly: buildHourlyHeat(orders, money.timezone || "UTC"),
    opsAudit: buildOpsAudit(db, shopId, filters),
    riderCash: buildRiderCashHandover(db, shopId, filters),
    riderDays,
    commission: buildCommissionStatus(db, shopId, filters),
    delivery: buildDeliveryReport(
      db,
      shopId,
      filters,
      money.timezone || "UTC",
      riderFilterId ? buildRiderDays(db, shopId, filters, options.actor || null, "") : riderDays
    ),
  };
}

/**
 * Credit tab: opening due, credit given, collected (cash / bank / advance), closing
 * due for the date range, and each customer's figures. Only bills that are not voided.
 */
function buildCreditReport(db, shopId, filters, collected, receipts) {
  try {
    const dateOf = "COALESCE(NULLIF(o.business_date,''), substr(o.created_at,1,10))";
    const givenBefore = (day) => Number(db.prepare(`SELECT COALESCE(SUM(a.credit_cents),0) AS n
        FROM order_payment_allocations a JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
        WHERE a.shop_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN' AND ${dateOf} < ?`).get(shopId, day).n || 0);
    const collectedBefore = (day) => Number(db.prepare(`SELECT COALESCE(SUM(l.amount_cents),0) AS n
        FROM credit_receipt_lines l JOIN credit_receipts r ON r.receipt_id = l.receipt_id
        JOIN orders o ON o.order_id = l.order_id
        WHERE r.shop_id = ? AND r.status = 'ACTIVE' AND o.status = 'OPEN' AND r.business_date < ?`).get(shopId, day).n || 0);
    const next = new Date(`${filters.to}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const after = next.toISOString().slice(0, 10);
    // Opening balances "to collect" count as credit given on their date.
    const obAll = openingBalances(db, shopId, "COLLECT");
    const obBefore = (day) => [...obAll.values()].reduce((n, o) => n + (o.asOfDate < day ? o.amountCents : 0), 0);
    const obCollectedBefore = (day) => Number(db.prepare(`SELECT COALESCE(SUM(l.amount_cents),0) AS n
        FROM credit_receipt_lines l JOIN credit_receipts r ON r.receipt_id = l.receipt_id
        WHERE r.shop_id = ? AND r.status = 'ACTIVE' AND l.order_id LIKE 'OB:%' AND r.business_date < ?`).get(shopId, day).n || 0);
    const opening = givenBefore(filters.from) + obBefore(filters.from) - collectedBefore(filters.from) - obCollectedBefore(filters.from);
    const closing = givenBefore(after) + obBefore(after) - collectedBefore(after) - obCollectedBefore(after);
    const byCustomer = new Map();
    const row = (id) => {
      if (!byCustomer.has(id)) byCustomer.set(id, { customerId: id, givenCents: 0, collectedCents: 0 });
      return byCustomer.get(id);
    };
    for (const r of db.prepare(`SELECT a.credit_customer_id AS cid, SUM(a.credit_cents) AS n
        FROM order_payment_allocations a JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
        WHERE a.shop_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN' AND a.credit_customer_id IS NOT NULL
          AND ${dateOf} >= ? AND ${dateOf} <= ? GROUP BY a.credit_customer_id`).all(shopId, filters.from, filters.to)) {
      row(r.cid).givenCents += Number(r.n || 0);
    }
    for (const [cid, o] of obAll) {
      if (o.asOfDate >= filters.from && o.asOfDate <= filters.to) row(cid).givenCents += o.amountCents;
    }
    for (const r of receipts) {
      if (r.status !== "ACTIVE" || !r.customerId) continue;
      row(r.customerId).collectedCents += Number(r.totalCents || 0);
    }
    const ids = [...byCustomer.keys()];
    const due = creditOpenByCustomer(shopId, ids);
    const adv = ids.length ? advanceBalances(db, shopId, ids) : new Map();
    const names = new Map();
    if (ids.length) {
      for (const c of db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers
          WHERE shop_id = ? AND customer_id IN (${ids.map(() => "?").join(",")})`).all(shopId, ...ids)) {
        names.set(c.customer_id, { name: c.name || "", phone: c.phone || "", customerCode: c.customer_no != null ? formatCustomerCode(c.customer_no) : "" });
      }
    }
    const given = [...byCustomer.values()].reduce((n, r) => n + r.givenCents, 0);
    return {
      openingDueCents: opening,
      givenCents: given,
      collectedCents: collected.totalCents,
      collectedCashCents: collected.cashCents,
      collectedBankCents: collected.bankCents,
      collectedAdvanceCents: collected.advanceCents || 0,
      closingDueCents: closing,
      customers: [...byCustomer.values()].map((r) => ({
        ...r,
        ...(names.get(r.customerId) || { name: "", phone: "", customerCode: "" }),
        dueNowCents: due.get(r.customerId) || 0,
        advanceCents: Math.max(0, adv.get(r.customerId) || 0),
      })).sort((a, b) => b.dueNowCents - a.dueNowCents || b.givenCents - a.givenCents),
    };
  } catch {
    return null;
  }
}

/**
 * Delivery tab: one compact row per delivery order (the page groups them by
 * day / rider / customer / block / hour / weekday and applies filters),
 * rider-day commission, and the previous period of the same length.
 */
function buildDeliveryReport(db, shopId, filters, timeZone, riderDays) {
  const scope = orderScopeSql(filters);
  let rows = [];
  try {
    rows = db
      .prepare(
        `SELECT o.order_id, o.order_number, o.token_number, ${orderDateExpr()} AS d, o.created_at,
                o.total_cents, o.goods_cents, o.delivery_charge_cents, o.configured_delivery_cents,
                o.delivery_fee_override, o.block_number, o.road_number, o.building_number,
                o.order_type_name, o.order_type, o.customer_id, o.customer_name, o.customer_phone,
                c.driver_user_id, l.status AS life_status, l.updated_at AS life_at,
                sc.name AS cust_name, sc.phone AS cust_phone, sc.customer_no
         FROM orders o
         LEFT JOIN order_delivery_claims c ON c.shop_id = o.tenant_id AND c.order_id = o.order_id
         LEFT JOIN delivery_order_lifecycle l ON l.shop_id = o.tenant_id AND l.order_id = o.order_id
         LEFT JOIN shop_customers sc ON sc.shop_id = o.tenant_id AND sc.customer_id = o.customer_id
         WHERE ${scope.sql} AND o.fulfillment_behavior = 'DELIVERY'
         ORDER BY o.created_at`
      )
      .all(shopId, ...scope.params);
  } catch {
    rows = [];
  }
  const names = new Map();
  try {
    for (const r of db.prepare(`SELECT user_id, full_name, username FROM staff_users WHERE shop_id = ?`).all(shopId)) {
      names.set(r.user_id, r.full_name || r.username || r.user_id);
    }
  } catch {
    /* ignore */
  }
  const orders = rows.map((r) => {
    const delivered = r.life_status === "DELIVERED";
    let minutes = null;
    if (delivered && r.life_at && r.created_at) {
      const m = Math.round((Date.parse(r.life_at) - Date.parse(r.created_at)) / 60000);
      if (Number.isFinite(m) && m >= 0 && m <= 24 * 60) minutes = m;
    }
    const configured = r.configured_delivery_cents == null ? null : Number(r.configured_delivery_cents);
    const charge = Number(r.delivery_charge_cents || 0);
    return {
      orderId: r.order_id,
      orderNumber: r.order_number,
      tokenNumber: r.token_number == null || r.token_number === "" ? null : Number(r.token_number),
      date: r.d || "",
      hour: hourInZone(r.created_at, timeZone),
      weekday: r.d ? new Date(`${r.d}T12:00:00Z`).getUTCDay() : null,
      type: r.order_type_name || r.order_type || "",
      totalCents: Number(r.total_cents || 0),
      goodsCents: Number(r.goods_cents || 0),
      chargeCents: charge,
      // Free / reduced: charged less than the block's normal rate.
      waivedCents: configured != null && configured > charge ? configured - charge : 0,
      block: String(r.block_number || "").trim(),
      customerId: r.customer_id || "",
      customerCode: r.customer_no != null ? formatCustomerCode(r.customer_no) : "",
      customerName: r.cust_name || r.customer_name || "",
      customerPhone: r.cust_phone || r.customer_phone || "",
      riderId: r.driver_user_id || "",
      riderName: r.driver_user_id ? names.get(r.driver_user_id) || r.driver_user_id : "",
      status: r.life_status || (r.driver_user_id ? "ASSIGNED" : "NOT ASSIGNED"),
      minutes,
    };
  });

  const commission = (riderDays?.rows || riderDays || [])
    .filter((r) => r && !r.error && Number(r.commissionCents || 0) > 0)
    .map((r) => ({
      riderId: r.riderUserId,
      riderName: r.riderName,
      date: r.businessDate,
      commissionCents: Number(r.commissionCents || 0),
      pending: Boolean(r.commissionPending),
    }));

  // Previous period of the same length (date ranges only).
  let previous = null;
  if (!filters.shiftId && filters.from && filters.to) {
    const from = new Date(`${filters.from}T12:00:00Z`);
    const to = new Date(`${filters.to}T12:00:00Z`);
    const days = Math.round((to - from) / 86400000) + 1;
    if (days > 0 && days <= 400) {
      const pTo = new Date(from.getTime() - 86400000).toISOString().slice(0, 10);
      const pFrom = new Date(from.getTime() - days * 86400000).toISOString().slice(0, 10);
      try {
        const r = db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(o.total_cents), 0) AS total, COALESCE(SUM(o.delivery_charge_cents), 0) AS charge
             FROM orders o WHERE o.tenant_id = ? AND o.is_test = 1 AND o.status != 'VOID'
               AND o.fulfillment_behavior = 'DELIVERY' AND ${orderDateExpr()} >= ? AND ${orderDateExpr()} <= ?`
          )
          .get(shopId, pFrom, pTo);
        previous = { from: pFrom, to: pTo, orderCount: Number(r.n || 0), totalCents: Number(r.total || 0), chargeCents: Number(r.charge || 0) };
      } catch {
        previous = null;
      }
    }
  }
  return { orders, commission, previous };
}


/**
 * Customer statement for a date range: opening credit balance, every bill
 * (paid bills shown, only credit moves the balance), receipts, closing balance.
 */
export function getCustomerStatement(shopId, customerId, query = {}) {
  const filters = parseFilters(shopId, { from: query.from, to: query.to });
  const db = getDb();
  const money = moneyMeta(shopId);
  const c = db.prepare(`SELECT customer_id, name, phone, customer_no FROM shop_customers WHERE shop_id = ? AND customer_id = ?`).get(shopId, customerId);
  if (!c) fail(404, "Customer not found.", "CUSTOMER_NOT_FOUND");
  const dateOf = `COALESCE(NULLIF(o.business_date, ''), substr(o.created_at, 1, 10))`;

  // Credit given (per bill) and receipt lines, on bills that are not void.
  const creditRows = db
    .prepare(
      `SELECT a.order_id, ${dateOf} AS d, SUM(a.credit_cents) AS credit
       FROM order_payment_allocations a JOIN orders o ON o.order_id = a.order_id AND o.tenant_id = a.shop_id
       WHERE a.shop_id = ? AND a.credit_customer_id = ? AND a.credit_cents > 0 AND o.status = 'OPEN'
       GROUP BY a.order_id`
    )
    .all(shopId, customerId);
  const creditByOrder = new Map(creditRows.map((r) => [r.order_id, Number(r.credit || 0)]));
  let receipts = [];
  try {
    receipts = db
      .prepare(
        `SELECT r.receipt_id, r.receipt_no, r.business_date, r.created_at, r.cash_cents, r.bank_cents, r.bank_account_id, r.note,
                COALESCE((SELECT SUM(l.amount_cents) FROM credit_receipt_lines l JOIN orders o2 ON o2.order_id = l.order_id
                  WHERE l.receipt_id = r.receipt_id AND o2.status = 'OPEN'), 0)
                + COALESCE((SELECT SUM(l.amount_cents) FROM credit_receipt_lines l
                  WHERE l.receipt_id = r.receipt_id AND l.order_id LIKE 'OB:%'), 0) AS applied
         FROM credit_receipts r WHERE r.shop_id = ? AND r.customer_id = ? AND r.status = 'ACTIVE'
         ORDER BY r.created_at`
      )
      .all(shopId, customerId);
  } catch {
    receipts = [];
  }
  let opening = 0;
  // Opening balance "to collect" (before the POS) counts as credit on its date.
  const ob = openingBalances(db, shopId, "COLLECT", [customerId]).get(customerId);
  if (ob && ob.asOfDate < filters.from) opening += ob.amountCents;
  for (const r of creditRows) if (r.d < filters.from) opening += Number(r.credit || 0);
  for (const r of receipts) if (r.business_date < filters.from) opening -= Number(r.applied || 0);

  const bankLabels = bankAccountLabels(db, shopId);
  const orderBankParts = makeOrderBankParts(db, shopId);
  const orderIds = new Set(creditRows.filter((r) => r.d >= filters.from && r.d <= filters.to).map((r) => r.order_id));
  for (const r of db
    .prepare(`SELECT o.order_id FROM orders o WHERE +o.tenant_id = ? AND o.customer_id = ? AND o.status != 'VOID' AND ${dateOf} >= ? AND ${dateOf} <= ?`)
    .all(shopId, customerId, filters.from, filters.to))
    orderIds.add(r.order_id);
  const entries = [];
  const orderStmt = db.prepare(
    `SELECT o.order_id, o.order_number, o.token_number, o.total_cents, o.created_at, o.order_type_name, o.order_type, o.status, ${dateOf} AS d
     FROM orders o WHERE o.order_id = ?`
  );
  for (const id of orderIds) {
    const o = orderStmt.get(id);
    if (!o || o.status === "VOID") continue;
    const pay = paymentSnapshot(db, shopId, o);
    const credit = creditByOrder.get(id) || 0;
    const ways = [];
    if (pay.cashCents > 0) ways.push("Cash");
    if (pay.bankCents > 0) {
      for (const part of orderBankParts(id)) ways.push(bankShortLabels.get(part.accountId) || bankLabels.get(part.accountId) || "Bank");
    }
    entries.push({
      kind: "BILL",
      date: o.d,
      at: o.created_at,
      orderId: o.order_id,
      orderNumber: o.order_number,
      tokenNumber: o.token_number == null || o.token_number === "" ? null : Number(o.token_number),
      orderType: o.order_type_name || o.order_type || "",
      billCents: Number(o.total_cents || 0),
      paidCents: pay.paidCents,
      paidVia: [...new Set(ways)].join(" + "),
      creditCents: credit,
      unpaidCents: pay.unallocatedCents,
      receiptCents: 0,
    });
  }
  if (ob && ob.asOfDate >= filters.from && ob.asOfDate <= filters.to) {
    entries.push({ kind: "OPENING", date: ob.asOfDate, at: "", billCents: 0, paidCents: 0,
      creditCents: ob.amountCents, receiptCents: 0 });
  }
  for (const r of receipts) {
    if (r.business_date < filters.from || r.business_date > filters.to) continue;
    const ways = [];
    if (Number(r.cash_cents) > 0) ways.push("Cash");
    if (Number(r.bank_cents) > 0) ways.push(bankShortLabels.get(r.bank_account_id) || bankLabels.get(r.bank_account_id) || "Bank");
    entries.push({
      kind: "RECEIPT",
      date: r.business_date,
      at: r.created_at,
      receiptId: r.receipt_id,
      receiptNo: `R-${String(r.receipt_no).padStart(5, "0")}`,
      paidVia: ways.join(" + "),
      note: r.note || "",
      billCents: 0,
      paidCents: 0,
      creditCents: 0,
      receiptCents: Number(r.applied || 0),
      totalReceivedCents: Number(r.cash_cents || 0) + Number(r.bank_cents || 0),
    });
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || String(a.at || "").localeCompare(String(b.at || "")));
  let balance = opening;
  const totals = { bills: 0, billCents: 0, paidCents: 0, creditCents: 0, receiptCents: 0, receipts: 0 };
  for (const e of entries) {
    balance += e.creditCents - e.receiptCents;
    e.balanceCents = balance;
    if (e.kind === "OPENING") {
      totals.creditCents += e.creditCents;
    } else if (e.kind === "BILL") {
      totals.bills += 1;
      totals.billCents += e.billCents;
      totals.paidCents += e.paidCents;
      totals.creditCents += e.creditCents;
    } else {
      totals.receipts += 1;
      totals.receiptCents += e.receiptCents;
    }
  }
  return {
    filters: { from: filters.from, to: filters.to },
    money,
    customer: { customerId: c.customer_id, name: c.name || "", phone: c.phone || "", customerCode: formatCustomerCode(c.customer_no) },
    openingCents: opening,
    closingCents: balance,
    dueNowCents: creditOpenByCustomer(shopId, [customerId]).get(customerId) || 0,
    entries,
    totals,
  };
}
