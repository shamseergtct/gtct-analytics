/**
 * "Print?" asked AFTER saving (edit / payment / quick add / discount):
 * kitchen = the changes from the last edit (kept by orders.js), bill = the bill
 * as it is now, with its payment if paid / on credit.
 */
import { getDb } from "../db/db.js";
import { takeEditPrintPlan } from "./orders.js";
import { enqueuePrintJobsForOrder, enqueueCashierReceiptAfterPayment } from "./printQueue.js";
import { readAllocationSummary } from "./paymentAllocations.js";

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code });
}

export function printOrderNow(shopId, orderId, input, config) {
  const kitchen = Boolean(input?.kitchen);
  const bill = Boolean(input?.bill);
  if (!kitchen && !bill) fail(400, "Choose what to print.", "NOTHING_TO_PRINT");
  const db = getDb();
  const order = db.prepare(`SELECT order_id, tenant_id, total_cents, status FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
  if (!order) fail(404, "Order not found.", "ORDER_NOT_FOUND");
  const jobs = [];
  let kitchenNote = "";
  if (kitchen) {
    const plan = takeEditPrintPlan(db, orderId);
    if (plan) {
      const before = jobs.length;
      for (const j of enqueuePrintJobsForOrder(orderId, Number(plan.ticketRevision || 1), config, {
        unmapped: plan.unmapped || [],
        orderEdited: true,
        fulfillmentChanged: Boolean(plan.fulfillmentChanged),
        previousLines: plan.previousLines || [],
        includeKitchen: true,
        includeCashier: false,
      }) || []) jobs.push(j.job_id || j.jobId || j);
      if (jobs.length === before) kitchenNote = "No new items for the kitchen.";
    } else {
      kitchenNote = "No new items for the kitchen.";
    }
  }
  if (bill) {
    const pay = readAllocationSummary(db, shopId, orderId, Number(order.total_cents || 0), { lenient: true });
    const paymentSummary = pay.paymentStatus === "PAID" || pay.paymentStatus === "CREDIT" ||
      (pay.hasAllocations && Number(pay.unallocatedCents) <= 0)
      ? { paymentStatus: pay.paymentStatus, paidCents: pay.paidCents, creditCents: pay.creditCents,
          cashCents: pay.cashCents, bankCents: pay.bankCents, advanceCents: pay.advanceCents || 0 }
      : null;
    const job = enqueueCashierReceiptAfterPayment(orderId, paymentSummary, config,
      { manualKey: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}` });
    jobs.push(job?.job_id || job?.jobId || "");
  }
  return { ok: true, jobs: jobs.filter(Boolean), kitchenNote };
}
