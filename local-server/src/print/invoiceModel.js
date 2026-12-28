/**
 * Customer copy of the bill (WhatsApp picture / PDF): the same cashier receipt data the printer uses,
 * laid out as sections for a designed invoice. Numbers come from the same payload fields with the
 * same rules as renderCashierReceipt, so TOTAL / tax always match the paper receipt.
 * Read-only; nothing here prints or stores anything.
 */
import { formatTicketTime } from "../util/time.js";
import { formatMoneyMinor } from "../util/money.js";
import { formatTaxPercentFromBps } from "../services/tax.js";
import { sortBillItems } from "./ticketFormat.js";
import { NOT_LETTER_OR_DIGIT_RUNS, WORD_START_LETTER } from "../util/unicodeText.js";

export const DEFAULT_INVOICE_COLOR = "#0f3d5e";
export const INVOICE_COLORS = ["#0f3d5e", "#7a1f2b", "#14532d", "#1f2933", "#9a3412"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function niceDate(stamp) {
  // "2026-12-21 08:17" → "21 Dec 2026 · 08:17"
  const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}:\d{2})/.exec(String(stamp || ""));
  if (!m) return String(stamp || "");
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] || m[2]} ${m[1]} · ${m[4]}`;
}

function same(a, b) {
  const n = (v) => String(v || "").toLowerCase().replace(NOT_LETTER_OR_DIGIT_RUNS, " ").trim();
  return n(a) !== "" && n(a) === n(b);
}

function titleCase(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  return t === t.toUpperCase() ? t.toLowerCase().replace(WORD_START_LETTER, (c) => c.toUpperCase()) : t;
}

export function normalizeInvoiceColor(value) {
  const v = String(value || "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : DEFAULT_INVOICE_COLOR;
}

/**
 * @param {object} payload  cashier payload (rebuildCashierPayload + applyCashierCategories)
 * @param {{ status: {kind:string,label:string,detail?:string}, copy?: {color?:string,localTitle?:string,localThanks?:string}, logoUrl?: string }} opts
 */
export function buildInvoiceModel(payload, opts = {}) {
  const shop = {
    currency_code: payload.currencyCode,
    currency_label: payload.currencyLabel,
    currency_decimals: payload.currencyDecimals,
  };
  const fmt = (minor) => formatMoneyMinor(minor, shop);
  const num = (minor) => formatMoneyMinor(minor, { currency_decimals: payload.currencyDecimals });
  const receipt = payload.receipt || {};
  const copy = opts.copy || {};

  const name = payload.shopDisplayName || payload.restaurantDisplayName || "";
  const contact = [
    payload.phone ? `Tel ${payload.phone}` : "",
    receipt.showWhatsapp !== false && payload.whatsapp ? `WhatsApp ${payload.whatsapp}` : "",
  ].filter(Boolean).join(" · ");
  const regs = [
    receipt.showRegistration && payload.registrationNumber ? `CR ${payload.registrationNumber}` : "",
    payload.taxEnabled && payload.taxRegistrationNumber ? `VAT ${payload.taxRegistrationNumber}` : "",
  ].filter(Boolean);

  const billNo = Number(payload.invoiceSeq) > 0
    ? String(Number(payload.invoiceSeq)).padStart(6, "0")
    : String(payload.orderNumber || "");
  const token = payload.tokenNumber != null && String(payload.tokenNumber).trim() !== "" && Number.isFinite(Number(payload.tokenNumber))
    ? String(Number(payload.tokenNumber)).padStart(3, "0")
    : "";
  const type = titleCase(payload.orderTypeName || payload.orderType || "");
  const customer = [String(payload.customerName || "").trim(), String(payload.customerCode || "").trim()].filter(Boolean).join(" · ");
  const meta = [
    { label: "Invoice", value: billNo },
    { label: "Date", value: niceDate(formatTicketTime(payload.createdAt)) },
    { label: "Order", value: [type, payload.tableNumber ? `Table ${String(payload.tableNumber).trim()}` : ""].filter(Boolean).join(" · "), token },
  ];
  if (customer) meta.push({ label: "Customer", value: customer });
  else if (payload.vehicleNumber) meta.push({ label: "Car", value: String(payload.vehicleNumber).trim() });

  // Items: category headings, details in small text (size, unit price, notes, add-ons).
  const items = [];
  for (const item of sortBillItems(payload.items || [])) {
    const qty = Number(item.quantity || 0);
    const details = [];
    if (item.variantName && !same(item.variantName, item.name)) details.push(String(item.variantName));
    if (qty > 1 && item.unitBasePriceCents != null) details.push(`${num(item.unitBasePriceCents)} each`);
    for (const note of item.instructions || []) {
      if (/^Order \d+$/.test(String(note))) continue;
      if (String(note || "").trim() && !same(note, item.name) && !same(note, item.variantName)) details.push(String(note));
    }
    for (const addon of item.addons || []) {
      const price = Number(addon.linePriceCents || 0);
      const aq = Number(addon.quantity || 1);
      details.push(`${price < 0 ? "−" : "+"} ${aq > 1 ? `${aq}× ` : ""}${addon.name}${price ? ` ${num(Math.abs(price))}` : ""}`);
    }
    items.push({
      category: String(item.category || "").trim(),
      qty,
      name: String(item.name || ""),
      details: details.join(" · "),
      amount: item.lineTotalCents != null ? num(item.lineTotalCents) : "",
    });
  }

  // Totals: same rules as the paper receipt.
  const sums = [];
  const goods = payload.goodsCents != null ? Number(payload.goodsCents) : Number(payload.totalCents || 0);
  const delivery = Number(payload.deliveryChargeCents || 0);
  const showDelivery = payload.fulfillmentBehavior === "DELIVERY" || delivery !== 0;
  const discountCents = Number(payload.discountCents || 0);
  const taxEnabled = Boolean(payload.taxEnabled);
  const mode = String(payload.taxMode || "");
  const taxName = payload.taxName || "Tax";
  const rate = formatTaxPercentFromBps(payload.taxRateBps || 0);
  if (discountCents > 0) {
    const pct = payload.discountType === "PERCENT"
      ? ` ${(Number(payload.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}%`
      : "";
    sums.push({ label: "Items", value: num(goods + discountCents) });
    sums.push({ label: `Discount${pct}${payload.discountReason ? ` (${payload.discountReason})` : ""}`, value: `−${num(discountCents)}` });
  }
  if (taxEnabled && mode === "inclusive") {
    sums.push({ label: `Net (excl. ${taxName})`, value: num(payload.netCents || 0) });
    if (receipt.showTaxName !== false) sums.push({ label: `${taxName} ${rate}% (included)`, value: num(payload.taxCents || 0) });
  } else if (taxEnabled && mode === "exclusive") {
    sums.push({ label: "Subtotal", value: num(goods) });
    if (receipt.showTaxName !== false) sums.push({ label: `${taxName} ${rate}%`, value: num(payload.taxCents || 0) });
  } else if (discountCents > 0 || showDelivery) {
    sums.push({ label: "Subtotal", value: num(goods) });
  }
  if (showDelivery) sums.push({ label: "Delivery charge", value: num(delivery) });

  // Title: the display name, or the legal name when the receipt hides the display name.
  const headName = receipt.showDisplayName !== false ? (name || payload.shopLegalName || "") : (payload.shopLegalName || name || "");
  const localTitle = String(copy.localTitle || "").trim();
  const localThanks = String(copy.localThanks || "").trim();
  return {
    color: normalizeInvoiceColor(copy.color),
    logoUrl: opts.logoUrl || "",
    shop: {
      name: headName,
      // Legal name as a second line only when it is not already the title.
      legalName: (taxEnabled || receipt.showLegalName) && payload.shopLegalName && !same(payload.shopLegalName, headName) ? payload.shopLegalName : "",
      address: payload.addressText ? String(payload.addressText) : "",
      contact,
      title: taxEnabled ? "TAX INVOICE" : "RECEIPT",
      localTitle,
      regs,
    },
    meta,
    note: String(payload.orderNote || "").trim(),
    items,
    sums,
    total: payload.totalFormatted || fmt(payload.totalCents),
    status: opts.status || null,
    footer: String(payload.receiptFooter || "").trim(),
    localThanks,
    ref: billNo ? `Bill# ${billNo}` : "",
    marks: [payload.orderEdited ? "Updated bill" : "", payload.paymentCorrected ? "Payment corrected" : ""].filter(Boolean),
  };
}
