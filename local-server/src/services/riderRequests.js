/**
 * Rider requests waiting for the shop (🔔 bell on every staff page).
 *
 *   RELEASE   rider asks to give back an accepted order      → Allow / Refuse
 *   UNDO      rider marked delivered by mistake, asks to undo → Allow / Refuse
 *   CANCEL    rider asks to cancel the delivery              → Approve / Decline
 *   CREDIT    rider says the customer takes it on credit     → Approve / Reject
 *   PAYMENT   rider says paid at shop / bank, or a multiple
 *             payment with a shop part still to confirm     → Open details
 *
 * Requests only (no "accepted" / "delivered" notices). Read-only: the answers
 * go through the existing delivery-review endpoints. Each item has a stable key
 * (type + order + request version) so a screen beeps once per new request.
 * Payment marks the shop entered itself are not rider requests and are skipped.
 */
import { getDb } from "../db/db.js";
import { readSplitReview } from "./deliverySplitReview.js";

function rows(db, sql, ...params) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return []; // table not there on an older database
  }
}

const ORDER_COLS = `o.order_id, o.order_number, o.token_number, o.customer_name, o.block_number,
  o.total_cents, o.currency_code, o.currency_decimals, o.business_date`;

function base(r) {
  return {
    orderId: r.order_id,
    orderNumber: r.order_number,
    tokenNumber: r.token_number == null || r.token_number === "" ? null : Number(r.token_number),
    customerName: r.customer_name || "",
    blockNumber: r.block_number || "",
    amountMinor: Number(r.total_cents || 0),
    currencyCode: r.currency_code || "BHD",
    currencyDecimals: r.currency_decimals == null ? 3 : Number(r.currency_decimals),
  };
}

export function listRiderRequests(shopId) {
  const db = getDb();
  const out = [];

  // Give back
  for (const r of rows(
    db,
    `SELECT ${ORDER_COLS}, q.request_id, q.rider_name, q.reason, q.requested_at,
            COALESCE(NULLIF(u.full_name, ''), u.username, q.rider_name) AS rider
     FROM delivery_release_requests q
     JOIN orders o ON o.tenant_id = q.shop_id AND o.order_id = q.order_id
     LEFT JOIN staff_users u ON u.shop_id = q.shop_id AND u.user_id = q.driver_user_id
     WHERE q.shop_id = ? AND q.status = 'PENDING' AND o.status = 'OPEN'`,
    shopId
  )) {
    out.push({
      key: `RELEASE:${r.order_id}:${r.request_id}`,
      type: "RELEASE",
      ...base(r),
      riderName: r.rider || r.rider_name || "",
      reason: r.reason || "",
      at: r.requested_at,
      requestId: r.request_id,
    });
  }

  // Undo delivered (rider marked it delivered by mistake)
  for (const r of rows(
    db,
    `SELECT ${ORDER_COLS}, q.request_id, q.rider_name, q.reason, q.requested_at,
            COALESCE(NULLIF(u.full_name, ''), u.username, q.rider_name) AS rider
     FROM delivery_undo_requests q
     JOIN orders o ON o.tenant_id = q.shop_id AND o.order_id = q.order_id
     LEFT JOIN staff_users u ON u.shop_id = q.shop_id AND u.user_id = q.driver_user_id
     WHERE q.shop_id = ? AND q.status = 'PENDING' AND o.status = 'OPEN'`,
    shopId
  )) {
    out.push({
      key: `UNDO:${r.order_id}:${r.request_id}`,
      type: "UNDO",
      ...base(r),
      riderName: r.rider || r.rider_name || "",
      reason: r.reason || "",
      at: r.requested_at,
      requestId: r.request_id,
    });
  }

  // Cancel
  for (const r of rows(
    db,
    `SELECT ${ORDER_COLS}, l.reason, l.updated_at, l.version,
            COALESCE(NULLIF(u.full_name, ''), u.username, c.driver_user_id) AS rider
     FROM delivery_order_lifecycle l
     JOIN orders o ON o.tenant_id = l.shop_id AND o.order_id = l.order_id
     LEFT JOIN order_delivery_claims c ON c.shop_id = l.shop_id AND c.order_id = l.order_id
     LEFT JOIN staff_users u ON u.shop_id = c.shop_id AND u.user_id = c.driver_user_id
     WHERE l.shop_id = ? AND l.status = 'CANCEL_REQUESTED' AND o.status = 'OPEN'`,
    shopId
  )) {
    out.push({
      key: `CANCEL:${r.order_id}:${r.version}`,
      type: "CANCEL",
      ...base(r),
      riderName: r.rider || "",
      reason: r.reason || "",
      at: r.updated_at,
      version: Number(r.version || 0),
    });
  }

  // Credit / payment marks reported by the rider (not entered by the shop)
  for (const r of rows(
    db,
    `SELECT ${ORDER_COLS}, p.report_type, p.version, p.updated_at, p.amount_cents, p.cash_cents,
            p.shop_paid_cents, p.credit_cents, p.entered_by_role,
            COALESCE(NULLIF(u.full_name, ''), u.username, p.driver_user_id) AS rider,
            (SELECT COUNT(*) FROM order_payment_allocations a WHERE a.shop_id = p.shop_id AND a.order_id = p.order_id) AS allocs,
            (SELECT COUNT(*) FROM order_settlements s WHERE s.shop_id = p.shop_id AND s.order_id = p.order_id) AS settled,
            COALESCE((SELECT decision FROM delivery_credit_reviews v WHERE v.shop_id = p.shop_id AND v.order_id = p.order_id
               AND v.report_version = p.version AND v.decision = 'CREDIT_REJECTED'),
             (SELECT decision FROM delivery_split_credit_decisions d WHERE d.shop_id = p.shop_id AND d.order_id = p.order_id
               AND d.report_version = p.version)) AS credit_decision
     FROM delivery_order_payment_reports p
     JOIN orders o ON o.tenant_id = p.shop_id AND o.order_id = p.order_id
     LEFT JOIN staff_users u ON u.shop_id = p.shop_id AND u.user_id = p.driver_user_id
     WHERE p.shop_id = ? AND o.status = 'OPEN'
       AND p.report_type IN ('CREDIT_REPORTED', 'SHOP_PAID_REPORTED', 'PARTIAL_SHOP')
       AND COALESCE(p.entered_by_role, '') NOT IN ('admin', 'cashier')`,
    shopId
  )) {
    const common = { ...base(r), riderName: r.rider || "", at: r.updated_at, reportVersion: Number(r.version || 0) };
    if (r.report_type === "CREDIT_REPORTED") {
      if (r.credit_decision || Number(r.allocs) > 0 || Number(r.settled) > 0) continue;
      out.push({ key: `CREDIT:${r.order_id}:${r.version}`, type: "CREDIT", ...common, reason: "" });
    } else if (r.report_type === "SHOP_PAID_REPORTED") {
      // Same rule as the order card: open until confirmed (already paid → Confirm; not paid → Take payment).
      let review = null;
      try { review = readSplitReview(db, shopId, r.order_id); } catch { review = null; }
      if (!review || review.shopPaid?.state !== "PENDING") continue;
      out.push({ key: `PAYMENT:${r.order_id}:${r.version}`, type: "PAYMENT", ...common,
        alreadyPaid: Boolean(review.shopPaid.alreadySettled),
        reason: review.shopPaid.alreadySettled ? "Says paid at shop — bill is already paid, confirm it" : "Says paid at shop — take the payment" });
    } else {
      let review = null;
      try {
        review = readSplitReview(db, shopId, r.order_id);
      } catch {
        review = null;
      }
      if (!review || review.shopActionsDone || review.credit?.state === "REJECTED") continue;
      out.push({ key: `PAYMENT:${r.order_id}:${r.version}`, type: "PAYMENT", ...common, reason: "Multiple payment — confirm the shop / credit part" });
    }
  }

  out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  return { requests: out, count: out.length };
}
