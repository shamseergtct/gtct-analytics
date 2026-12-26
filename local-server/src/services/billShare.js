/**
 * Send the bill to the customer (WhatsApp): the exact cashier receipt, as the shop printer prints it.
 * The POS screen turns this text into a picture or a PDF and opens WhatsApp; nothing is sent from here
 * and nothing is stored. Read-only: no order, payment or print job changes.
 */
import { getDb } from "../db/db.js";
import { rebuildCashierPayload, applyCashierCategories } from "./printQueue.js";
import { readAllocationSummary } from "./paymentAllocations.js";
import { renderTicketText } from "../print/ticketFormat.js";
import { buildInvoiceModel } from "../print/invoiceModel.js";
import { getShopSettings } from "./shopSettings.js";

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

/** WhatsApp number from a bill phone: digits only; 8-digit Bahrain numbers get 973; 00 prefix dropped. */
export function whatsappDigits(phone, countryCode = "973") {
  let d = String(phone || "").replace(/[^0-9]/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 8 && countryCode) d = `${countryCode}${d}`;
  return d.length >= 8 && d.length <= 15 ? d : "";
}

function money(cents, decimals) {
  const d = Number.isInteger(decimals) ? decimals : 3;
  return (Number(cents || 0) / 10 ** d).toFixed(d);
}

export function buildBillShare(shopId, orderId) {
  const db = getDb();
  const order = db.prepare(`SELECT * FROM orders WHERE order_id = ? AND tenant_id = ?`).get(orderId, shopId);
  if (!order) throw fail(404, "Order not found.", "ORDER_NOT_FOUND");
  if (String(order.status || "").toUpperCase() === "VOID") {
    throw fail(409, "A voided bill cannot be sent to the customer.", "ORDER_VOID");
  }
  const total = Number(order.total_cents || 0);
  const pay = readAllocationSummary(db, shopId, orderId, total, { lenient: true });
  const settled = pay.paymentStatus === "PAID" || pay.paymentStatus === "CREDIT" ||
    (pay.hasAllocations && Number(pay.unallocatedCents) <= 0);
  const paymentSummary = settled
    ? { paymentStatus: pay.paymentStatus, paidCents: pay.paidCents, creditCents: pay.creditCents,
        cashCents: pay.cashCents, bankCents: pay.bankCents, advanceCents: pay.advanceCents || 0 }
    : null;
  // Same receipt the cashier printer prints (same builder, same categories, same layout).
  const payload = applyCashierCategories(rebuildCashierPayload(orderId, paymentSummary));
  let text = renderTicketText("CASHIER", payload, { paperWidthMm: 80 }).replace(/\s+$/, "");

  const decimals = Number(order.currency_decimals != null ? order.currency_decimals : 3);
  const cur = String(order.currency_label || order.currency_code || "").trim();
  const due = settled ? 0 : Math.max(0, Number(pay.unallocatedCents ?? total));
  if (!settled && due > 0) {
    // The receipt has no "unpaid" line: say what is still to pay, right under the total.
    const lines = text.split("\n");
    const width = Math.max(...lines.map((l) => l.length), 32);
    const label = `AMOUNT DUE ${cur ? `${cur} ` : ""}${money(due, decimals)}`;
    const at = lines.findIndex((l) => /^TOTAL\b/.test(l.trim()));
    const pad = " ".repeat(Math.max(0, Math.floor((width - label.length) / 2)));
    lines.splice(at >= 0 ? at + 1 : lines.length, 0, `${pad}${label}`);
    text = lines.join("\n");
  }
  // Designed customer copy (picture / PDF): same payload, laid out as an invoice.
  const money3 = (c) => `${cur ? `${cur} ` : ""}${money(c, decimals)}`;
  let settings = null;
  try { settings = getShopSettings(shopId); } catch { settings = null; }
  const paidParts = paymentSummary
    ? [
        Number(paymentSummary.cashCents) > 0 ? `Cash ${money(paymentSummary.cashCents, decimals)}` : "",
        Number(paymentSummary.bankCents) > 0 ? `Bank ${money(paymentSummary.bankCents, decimals)}` : "",
        Number(paymentSummary.advanceCents) > 0 ? `Advance ${money(paymentSummary.advanceCents, decimals)}` : "",
        Number(paymentSummary.creditCents) > 0 ? `Credit ${money(paymentSummary.creditCents, decimals)}` : "",
      ].filter(Boolean)
    : [];
  let status;
  if (settled && Number(pay.paidCents || 0) <= 0 && Number(pay.creditCents || 0) > 0) {
    status = { kind: "credit", label: "ON CREDIT", detail: paidParts.join(" · ") };
  } else if (settled) {
    status = { kind: "paid", label: "✓ PAID", detail: paidParts.join(" · ") };
  } else if (due > 0 && Number(pay.paidCents || 0) > 0) {
    status = { kind: "due", label: "AMOUNT DUE", detail: `${money3(due)} (paid ${money(pay.paidCents, decimals)})` };
  } else {
    status = { kind: "due", label: "AMOUNT DUE", detail: money3(due > 0 ? due : total) };
  }
  const showLogo = settings ? settings.receipt?.showLogo !== false : false;
  const invoice = buildInvoiceModel(payload, {
    status,
    copy: settings?.customerCopy || {},
    logoUrl: showLogo && settings?.logoUrl ? settings.logoUrl : "",
  });

  const phone = String(order.customer_phone || order.address_phone || "").trim();
  return {
    orderId,
    orderNumber: order.order_number,
    customerName: order.customer_name || "",
    phone,
    whatsapp: whatsappDigits(phone),
    paymentStatus: settled ? pay.paymentStatus : due > 0 && Number(pay.paidCents || 0) > 0 ? "PARTIAL" : "UNPAID",
    totalFormatted: `${cur ? `${cur} ` : ""}${money(total, decimals)}`,
    caption: `Invoice ${order.order_number} · ${cur ? `${cur} ` : ""}${money(total, decimals)} · Thank you!`,
    text,
    invoice,
  };
}
