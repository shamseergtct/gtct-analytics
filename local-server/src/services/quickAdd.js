/**
 * Quick add (order Details → "＋ Add item"): add a few menu items to an open
 * order without opening the full Edit order screen.
 *
 * Existing lines are kept exactly as saved (price, notes, add-ons); the new
 * items are appended at their menu price with no notes. The order is saved
 * through the normal order-edit path (createTestOrder with orderId), so totals,
 * tax, edit history, kitchen "updated" tickets for changed stations only, and
 * every edit rule (not collected / delivered / out with rider) still apply.
 */
import { getDb } from "../db/db.js";
import { createTestOrder, loadOrderForEdit } from "./orders.js";
import { readAllocationSummary } from "./paymentAllocations.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function quickAddItems(shopId, orderId, input, config, actor) {
  const raw = Array.isArray(input?.items) ? input.items : [];
  if (!raw.length) fail(400, "Pick at least one item to add.", "ITEMS_REQUIRED");
  if (raw.length > 30) fail(400, "Too many items at once (max 30).", "TOO_MANY_ITEMS");
  const items = raw.map((it) => {
    const itemId = String(it?.itemId || "").trim();
    const quantity = Number(it?.quantity || 1);
    if (!itemId) fail(400, "Item missing.", "ITEM_REQUIRED");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) fail(400, "Quantity must be 1–50.", "BAD_QUANTITY");
    return { itemId, variantId: it?.variantId ? String(it.variantId) : undefined, quantity };
  });
  const submissionId = String(input?.submissionId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(submissionId)) fail(400, "A unique submission ID is required.", "SUBMISSION_REQUIRED");

  // Throws ORDER_NOT_EDITABLE (collected / delivered / out with rider / void).
  const draft = loadOrderForEdit(shopId, orderId);

  const keptLines = draft.lines.map((line) => ({
    itemId: line.itemId,
    variantId: line.variantId || undefined,
    // Keep the saved price even if the menu price changed since the order.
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
  // Same item + size already on the order with no notes / add-ons → just raise
  // its quantity ("2 × Water" instead of two "1 × Water" lines).
  const newLines = [];
  for (const it of items) {
    const same = keptLines.find(
      (l, idx) =>
        l.itemId === it.itemId &&
        (l.variantId || "") === (it.variantId || "") &&
        !(l.instructions || []).length &&
        !(l.addons || []).length &&
        !draft.lines[idx]?.basePriceAdjusted
    );
    if (same) {
      same.quantity = Math.min(999, Number(same.quantity || 1) + it.quantity);
      continue;
    }
    const again = newLines.find((l) => l.itemId === it.itemId && (l.variantId || "") === (it.variantId || ""));
    if (again) {
      again.quantity += it.quantity;
      continue;
    }
    newLines.push({
      itemId: it.itemId,
      ...(it.variantId ? { variantId: it.variantId } : {}),
      quantity: it.quantity,
      instructions: [],
      addons: [],
    });
  }

  const body = {
    orderNumber: draft.orderNumber,
    orderId: draft.orderId,
    submissionId,
    orderTypeId: draft.orderTypeId,
    orderType: draft.orderTypeCode,
    ticketRevision: 1,
    printKitchen: true,
    printCashier: Boolean(input?.printCashier),
    deferPrint: Boolean(input?.deferPrint),
    fulfillment: draft.fulfillment,
    orderNote: draft.orderNote || "",
    lines: [...keptLines, ...newLines],
  };
  // Keeping already-saved prices / add-on prices / delivery charge is not a new
  // price change by this person, so the preserve step may carry them.
  const permissions = Array.isArray(actor.permissions)
    ? [...new Set([...actor.permissions, "sales.price_override", "sales.addon_price_override", "sales.delivery_fee.edit"])]
    : actor.permissions;
  const result = createTestOrder(body, config, { ...actor, permissions });

  const db = getDb();
  const order = db.prepare(`SELECT total_cents FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
  const pay = readAllocationSummary(db, shopId, orderId, Number(order?.total_cents || 0), { lenient: true });
  return {
    ok: true,
    orderId,
    addedCount: items.reduce((n, it) => n + it.quantity, 0),
    totalCents: Number(order?.total_cents || 0),
    unallocatedCents: pay.unallocatedCents,
    paymentStatus: pay.paymentStatus,
    printJobs: result?.printJobs || result?.jobs || undefined,
  };
}
