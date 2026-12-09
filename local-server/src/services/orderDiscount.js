/**
 * Whole-bill discount on a saved order (order Details → "🏷 Discount").
 *
 * The order is re-saved through the normal order-edit path (createTestOrder
 * with orderId) with every line kept exactly as saved, so totals, VAT, edit
 * history and every edit rule still apply. Kitchen tickets are not printed:
 * a discount changes no food.
 */
import { getDb } from "../db/db.js";
import { createTestOrder, loadOrderForEdit } from "./orders.js";
import { readAllocationSummary } from "./paymentAllocations.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

/** input: { type: "PERCENT"|"AMOUNT"|"" , value, reason, note, submissionId, printCashier } */
export function setOrderDiscount(shopId, orderId, input, config, actor) {
  const submissionId = String(input?.submissionId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submissionId)) fail(400, "A unique submission ID is required.", "SUBMISSION_REQUIRED");
  const type = String(input?.type || "").toUpperCase();
  const discount = type
    ? { type, value: Number(input?.value), reason: String(input?.reason || ""), note: String(input?.note || "") }
    : null;

  // Throws ORDER_NOT_EDITABLE (collected / delivered / out with rider / void).
  const draft = loadOrderForEdit(shopId, orderId);
  const lines = draft.lines.map((line) => ({
    itemId: line.itemId,
    variantId: line.variantId || undefined,
    unitBasePriceCents: Number(line.priceCents || 0),
    basePriceOverride: true,
    configuredUnitBasePriceCents: Number(line.configuredPriceCents ?? line.priceCents ?? 0),
    quantity: Number(line.quantity || 1),
    instructions: line.instructions || [],
    addons: (line.addons || []).map((a) => ({
      addonId: a.addonId,
      quantity: Number(a.quantity || 1),
      unitPriceCents: Number(a.unitPriceCents || 0),
    })),
  }));
  const body = {
    orderNumber: draft.orderNumber,
    orderId: draft.orderId,
    submissionId,
    orderTypeId: draft.orderTypeId,
    orderType: draft.orderTypeCode,
    ticketRevision: 1,
    printKitchen: false,
    printCashier: Boolean(input?.printCashier),
    deferPrint: Boolean(input?.deferPrint),
    fulfillment: draft.fulfillment,
    orderNote: draft.orderNote || "",
    discount,
    lines,
  };
  // Keeping already-saved prices / add-on prices / delivery charge is not a new
  // price change by this person.
  const permissions = Array.isArray(actor.permissions)
    ? [...new Set([...actor.permissions, "sales.price_override", "sales.addon_price_override", "sales.delivery_fee.edit"])]
    : actor.permissions;
  const result = createTestOrder(body, config, { ...actor, permissions });

  const db = getDb();
  const order = db
    .prepare(`SELECT total_cents, discount_cents, discount_type, discount_value, discount_reason FROM orders WHERE order_id = ? AND tenant_id = ?`)
    .get(orderId, shopId);
  const pay = readAllocationSummary(db, shopId, orderId, Number(order?.total_cents || 0), { lenient: true });
  return {
    ok: true,
    orderId,
    totalCents: Number(order?.total_cents || 0),
    discountCents: Number(order?.discount_cents || 0),
    discountType: order?.discount_type || "",
    discountValue: Number(order?.discount_value || 0),
    discountReason: order?.discount_reason || "",
    unallocatedCents: pay.unallocatedCents,
    paymentStatus: pay.paymentStatus,
    printJobs: result?.jobs || undefined,
  };
}
