import { formatTicketTime } from "../util/time.js";
import { formatMoneyMinor } from "../util/money.js";
import { computeOrderTaxFromBuckets, splitUnitTaxBuckets, formatTaxPercentFromBps } from "../services/tax.js";

/** Total line label: PAID, CREDIT, or PAID + CREDIT for a bill settled partly on credit. */
function payStatusLabel(pay) {
  const st = String(pay?.paymentStatus || "PAID").toUpperCase();
  if (st === "PARTIAL" && Number(pay?.creditCents || 0) > 0) return "PAID + CREDIT";
  return st;
}

function wrapWidth(paperWidthMm) {
  return paperWidthMm <= 58 ? 32 : 42;
}

function line(char, width) {
  return char.repeat(width);
}

function center(text, width) {
  const t = String(text || "");
  if (t.length >= width) return t.slice(0, width);
  const pad = Math.floor((width - t.length) / 2);
  return `${" ".repeat(pad)}${t}`;
}

function formatTokenLabel(tokenNumber) {
  if (tokenNumber == null || tokenNumber === "") return "";
  const n = Number(tokenNumber);
  if (!Number.isFinite(n)) return String(tokenNumber);
  return String(Math.trunc(n)).padStart(3, "0");
}

/** Large centered token + order type for kitchen tickets and cashier invoices. */
function appendTokenBanner(lines, payload, width) {
  const token = formatTokenLabel(payload.tokenNumber);
  const type = typeLabel(payload);
  if (!token && !type) return;
  lines.push(line("=", width));
  lines.push("");
  if (token) lines.push(center(`TOKEN ${token}`, width));
  if (type) lines.push(center(type, width));
  lines.push("");
  lines.push(line("=", width));
}

function moneyShop(payload) {
  return {
    currency_code: payload.currencyCode,
    currency_label: payload.currencyLabel,
    currency_decimals: payload.currencyDecimals ?? 2,
  };
}

function pairColumns(left, right, width) {
  const l = String(left || "");
  const r = String(right || "");
  if (!r) return l;
  if (l.length + r.length >= width) return `${l}\n${r.padStart(width)}`;
  return l + " ".repeat(width - l.length - r.length) + r;
}

function formatAddonKitchen(addon, fmt) {
  const qty = Number(addon.quantity || 1);
  const name = String(addon.name || "").toUpperCase();
  const linePrice = Number(
    addon.linePriceCents ?? Number(addon.unitPriceCents || 0) * qty
  );
  const prefix = linePrice < 0 ? "-" : "+";
  const label = qty > 1 ? `${prefix} ${qty}× ${name}` : `${prefix} ${name}`;
  if (!fmt || !Number.isFinite(linePrice) || linePrice === 0) return label;
  return `${label}  ${fmt(Math.abs(linePrice))}`;
}

function formatSignedMoney(minor, shop, fmt) {
  const n = Number(minor || 0);
  if (n === 0) return fmt(0);
  const sign = n > 0 ? "+" : "";
  return `${sign}${fmt(n)}`;
}

function headerName(payload) {
  return (
    payload.shopDisplayName ||
    payload.restaurantDisplayName ||
    "GTCT RESTAURANT"
  );
}

function typeLabel(payload) {
  return String(payload.orderTypeName || payload.orderType || "").trim().toUpperCase();
}

function appendServiceLines(lines, payload) {
  const push = (label, value) => {
    const text = String(value || "").trim();
    if (text) lines.push(`${label}: ${text.toUpperCase()}`);
  };
  push("CUSTOMER", payload.customerName);
  push("CUSTOMER NO", payload.customerCode);
  push("PHONE", payload.customerPhone);
  push("BLOCK", payload.blockNumber);
  push("BUILDING", payload.buildingNumber);
  push("FLAT", payload.flatNumber);
  push("ROAD", payload.roadNumber);
  push("ADDRESS", payload.addressNote);
  push("ADDR PHONE", payload.addressPhone);
  push("TABLE", payload.tableNumber);
  push("VEHICLE", payload.vehicleNumber);
  push("PARKING", payload.parkingLocation);
}

/** Order note, wrapped to the paper width: "NOTE: LEAVE AT RECEPTION…". */
/** One-line form of a multi-line note (kitchen ticket / station slip): "A / B". */
function flatNote(value) {
  return String(value || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" / ");
}

/**
 * Bill only: the order note in its own block for the rider.
 *   ================================
 *   !!! DELIVERY NOTE !!!      ← large + bold on the MJ330
 *   Call on arrival            ← normal receipt font and size, as typed
 *   ================================
 */
function appendNoteAlert(lines, payload, width) {
  const rows = String(payload.orderNote || "").split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (!rows.length) return;
  const delivery = String(payload.fulfillmentBehavior || payload.orderType || "").toUpperCase() === "DELIVERY";
  lines.push(line("=", width));
  lines.push(center(delivery ? "!!! DELIVERY NOTE !!!" : "!!! ORDER NOTE !!!", width));
  for (const row of rows) for (const part of wrapWords(row, width)) lines.push(part);
  lines.push(line("=", width));
}

function appendOrderNote(lines, payload, width, { upper = false, label = "NOTE: " } = {}) {
  let text = flatNote(payload.orderNote).replace(/\s+/g, " ");
  if (!text) return;
  if (upper) text = text.toUpperCase();
  text = label + text;
  while (text.length > width) {
    const space = text.lastIndexOf(" ", width);
    const end = space > 0 ? space : width;
    lines.push(text.slice(0, end));
    text = text.slice(end).trimStart();
  }
  lines.push(text);
}

function deliveryAmount(payload) {
  return Number(payload.deliveryChargeCents || 0);
}

function showDelivery(payload) {
  return payload.fulfillmentBehavior === "DELIVERY" || deliveryAmount(payload) !== 0;
}

function billSplitNo(item) {
  const first = Array.isArray(item?.instructions) ? item.instructions[0] : "";
  const match = String(first || "").match(/^Order (\d+)$/);
  return match ? Number(match[1]) : 0;
}

function compareBillItems(a, b) {
  const cat =
    (Number.isFinite(a?.categorySort) ? a.categorySort : 1e9) -
    (Number.isFinite(b?.categorySort) ? b.categorySort : 1e9);
  if (cat) return cat;
  const catName = String(a?.category || "").localeCompare(String(b?.category || ""));
  if (catName) return catName;
  const sub =
    (Number.isFinite(a?.subcategorySort) ? a.subcategorySort : 1e9) -
    (Number.isFinite(b?.subcategorySort) ? b.subcategorySort : 1e9);
  if (sub) return sub;
  const subName = String(a?.subcategory || "").localeCompare(String(b?.subcategory || ""));
  if (subName) return subName;
  const itemSort = Number(a?.itemSort || 0) - Number(b?.itemSort || 0);
  if (itemSort) return itemSort;
  const name = String(a?.name || "").localeCompare(String(b?.name || ""));
  if (name) return name;
  return String(a?.variantName || "").localeCompare(String(b?.variantName || ""));
}

/** Group a bill by category, then item name. Cart entry order is not the bill order. */
export function sortBillItems(items) {
  const rows = (items || []).map((item, index) => ({
    item,
    index,
    split: billSplitNo(item),
  }));
  const splitCount = new Set(rows.map((row) => row.split).filter((n) => n > 0)).size;
  rows.sort((a, b) => {
    if (splitCount > 1 && a.split !== b.split) return a.split - b.split;
    return compareBillItems(a.item, b.item) || a.index - b.index;
  });
  return rows.map((row) => row.item);
}

function pushCustomerTotal(lines, fmt, payload) {
  if (showDelivery(payload)) {
    lines.push(`Delivery charge  ${fmt(deliveryAmount(payload))}`);
  }
  lines.push(`TOTAL  ${payload.totalFormatted || fmt(payload.totalCents)}`);
}

/**
 * Compact station-slip layout (legacy / special printers).
 */
function renderStationSlip(payload, width) {
  const when = new Date(payload.createdAt);
  const date = when.toLocaleDateString("en-GB", { timeZone: "Asia/Bahrain" });
  const time = when.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Bahrain",
    hour: "2-digit",
    minute: "2-digit",
  });
  const stamp = when.toLocaleTimeString("en-US", { timeZone: "Asia/Bahrain" });
  const fmt = (minor) => formatMoneyMinor(minor, moneyShop(payload));
  const lines = [
    payload.stationName,
    `Order ${payload.orderNumber}`,
    pairColumns(date, time, width),
    payload.customerName,
    payload.customerPhone,
    payload.addressNote,
    payload.orderNote ? `NOTE: ${flatNote(payload.orderNote)}` : "",
    "",
    line("-", width),
  ].filter((row, i, arr) => row || arr[i - 1] !== "");
  for (const item of payload.items || []) {
    lines.push(
      pairColumns(
        `${item.quantity} ${item.name}`,
        fmt(item.lineTotalCents).replace(/[^0-9.,-]/g, "").trim(),
        width
      )
    );
    if (item.variantName) lines.push(`        ${item.variantName}`);
    for (const note of item.instructions || []) lines.push(`        ${note}`);
  }
  lines.push("");
  appendTokenBanner(lines, payload, width);
  lines.push("", center(`Printed On ${date} ${stamp}`, width));
  return lines.join("\n");
}

/**
 * Kitchen / preparation ticket — station title block, customer, priced lines.
 */
export function renderKitchenTicket(payload, options = {}) {
  const width = wrapWidth(options.paperWidthMm || 80);
  if (options.layout === "station-slip") return renderStationSlip(payload, width);

  const shop = moneyShop(payload);
  const fmt = (minor) => formatMoneyMinor(minor, shop);
  const stampIso =
    payload.orderEdited && payload.updatedAt ? payload.updatedAt : payload.createdAt;
  const whenLabel = formatTicketTime(stampIso);
  const station = String(payload.stationName || "STATION").trim().toUpperCase();
  const customer = String(payload.customerName || "").trim();

  const lines = [];
  lines.push(center(headerName(payload), width));
  lines.push(center(station, width));
  appendTokenBanner(lines, payload, width);
  lines.push(pairColumns("Invoice", String(payload.orderNumber || ""), width));
  lines.push(pairColumns("Ticket", String(payload.ticketId || ""), width));
  lines.push(pairColumns("When", whenLabel, width));
  if (customer) {
    lines.push(pairColumns("Customer", customer.toUpperCase(), width));
  }
  if (String(payload.orderNote || "").trim()) {
    lines.push(line("*", width));
    appendOrderNote(lines, payload, width, { upper: true });
    lines.push(line("*", width));
  }
  if (payload.orderEdited) lines.push(center("*** ORDER UPDATED ***", width));
  if (payload.isReprint) lines.push(center("*** REPRINT ***", width));
  if (payload.warning) {
    lines.push(center(String(payload.warning).toUpperCase(), width));
  }
  lines.push(line("-", width));

  for (const item of payload.items || []) {
    const name = String(item.name || "").toUpperCase();
    const left = `${item.quantity} × ${name}`;
    lines.push(pairColumns(left, fmt(item.lineTotalCents), width));
    if (item.variantName) {
      lines.push(`  ${String(item.variantName).toUpperCase()}`);
    }
    for (const note of item.instructions || []) {
      lines.push(`  ${String(note).toUpperCase()}`);
    }
    for (const addon of item.addons || []) {
      lines.push(`  ${formatAddonKitchen(addon, fmt)}`);
    }
    lines.push("");
  }

  if (payload.removedItems?.length) {
    lines.push(center("REMOVED — DO NOT PREPARE", width));
    for (const item of payload.removedItems) {
      const name = String(item.name || "").toUpperCase();
      lines.push(
        pairColumns(`${item.quantity} × ${name}`, fmt(item.lineTotalCents), width)
      );
      if (item.variantName) {
        lines.push(`  ${String(item.variantName).toUpperCase()}`);
      }
      for (const note of item.instructions || []) {
        lines.push(`  ${String(note).toUpperCase()}`);
      }
      lines.push("");
    }
  }

  lines.push(line("-", width));
  lines.push("");
  return lines.join("\n");
}

/**
 * Render cashier receipt (complete order).
 * Uses order-time billing snapshots when present on the payload.
 */
function receiptColumns(left, right, width) {
  if (!right) return left;
  if (left.length + right.length >= width) return left + '\n' + right.padStart(width);
  return left + ' '.repeat(width - left.length - right.length) + right;
}

function appendDeliveryAddress(lines, payload, width) {
  lines.push(line("-", width), center("DELIVERY ADDRESS", width));
  const add = (label, value) => {
    if (!value?.trim()) return;
    let text = label + value.trim().replace(/\s+/g, " ");
    while (text.length > width) {
      const space = text.lastIndexOf(" ", width);
      const end = space > 0 ? space : width;
      lines.push(text.slice(0, end));
      text = text.slice(end).trimStart();
    }
    lines.push(text);
  };
  add("Customer: ", payload.customerName);
  add("Customer No: ", payload.customerCode);
  add("Phone: ", payload.customerPhone);
  add("Building: ", payload.buildingNumber);
  add("Flat: ", payload.flatNumber);
  add("Road: ", payload.roadNumber);
  add("Block: ", payload.blockNumber);
  add("Address note: ", payload.addressNote);
  add("Address phone: ", payload.addressPhone);
  if (![payload.buildingNumber, payload.flatNumber, payload.roadNumber, payload.blockNumber, payload.addressNote].some(v => v?.trim())) {
    if (payload.destination?.trim()) add("Destination: ", payload.destination);
    else lines.push("Delivery address not recorded");
  }
}

/** PAYMENT RECEIPT: money a credit customer paid against their credit bills. */
function renderCreditReceipt(payload, options = {}) {
  const width = wrapWidth(options.paperWidthMm || 80);
  const shop = moneyShop(payload);
  const fmt = (minor) => formatMoneyMinor(minor, shop);
  const r = payload.creditReceipt || {};
  const lines = [];
  lines.push(center(headerName(payload), width));
  if (payload.addressText) lines.push(center(String(payload.addressText).slice(0, width), width));
  if (payload.phone) lines.push(center(`Tel: ${payload.phone}`, width));
  lines.push(line("=", width));
  lines.push(center("PAYMENT RECEIPT", width));
  if (payload.isReprint) lines.push(center("Duplicate of original", width));
  lines.push(line("-", width));
  lines.push(pairColumns("Receipt", r.receiptNo || "", width));
  const when = r.createdAt ? new Date(r.createdAt) : null;
  lines.push(pairColumns("Date", when && Number.isFinite(when.getTime()) ? when.toLocaleString("en-GB", { hour12: false }) : r.businessDate || "", width));
  lines.push(pairColumns("Customer", [r.customerCode, r.customerName].filter(Boolean).join(" "), width));
  if (r.customerPhone) lines.push(pairColumns("Phone", r.customerPhone, width));
  lines.push(line("-", width));
  lines.push("Bills paid:");
  for (const l of r.lines || []) {
    const tok = l.tokenNumber != null ? ` #${String(l.tokenNumber).padStart(3, "0")}` : "";
    lines.push(pairColumns(`${l.orderNumber || ""}${tok} ${l.businessDate || ""}`.trim(), fmt(l.amountCents), width));
  }
  lines.push(line("-", width));
  if (r.cashCents) lines.push(pairColumns("Cash", fmt(r.cashCents), width));
  if (r.bankCents) lines.push(pairColumns(`Bank${r.bankShort ? ` (${r.bankShort})` : ""}`, fmt(r.bankCents), width));
  if (r.advanceCents) lines.push(pairColumns("From advance", fmt(r.advanceCents), width));
  lines.push(pairColumns("TOTAL RECEIVED", fmt(r.totalCents), width));
  if (r.balanceCents != null) lines.push(pairColumns("Balance still due", fmt(r.balanceCents), width));
  if (r.advanceLeftCents) lines.push(pairColumns("Advance left", fmt(r.advanceLeftCents), width));
  if (r.note) lines.push(`Note: ${r.note}`);
  if (r.createdBy) lines.push(`Received by: ${r.createdBy}`);
  lines.push(line("=", width));
  lines.push(center("Thank you", width));
  return lines.join("\n");
}

/** PAYMENT VOUCHER: advance given back to a customer (signed by the customer). */
function renderAdvancePayment(payload, options = {}) {
  const width = wrapWidth(options.paperWidthMm || 80);
  const shop = moneyShop(payload);
  const fmt = (minor) => formatMoneyMinor(minor, shop);
  const r = payload.advancePayment || {};
  const lines = [];
  lines.push(center(headerName(payload), width));
  if (payload.addressText) lines.push(center(String(payload.addressText).slice(0, width), width));
  if (payload.phone) lines.push(center(`Tel: ${payload.phone}`, width));
  lines.push(line("=", width));
  lines.push(center("PAYMENT VOUCHER", width));
  lines.push(center("Advance returned to customer", width));
  if (payload.isReprint) lines.push(center("Duplicate of original", width));
  lines.push(line("-", width));
  lines.push(pairColumns("Payment", r.paymentNo || "", width));
  const when = r.createdAt ? new Date(r.createdAt) : null;
  lines.push(pairColumns("Date", when && Number.isFinite(when.getTime()) ? when.toLocaleString("en-GB", { hour12: false }) : r.businessDate || "", width));
  lines.push(pairColumns("Customer", [r.customerCode, r.customerName].filter(Boolean).join(" "), width));
  if (r.customerPhone) lines.push(pairColumns("Phone", r.customerPhone, width));
  lines.push(line("-", width));
  if (r.cashCents) lines.push(pairColumns("Cash", fmt(r.cashCents), width));
  if (r.bankCents) lines.push(pairColumns(`Bank${r.bankShort ? ` (${r.bankShort})` : ""}`, fmt(r.bankCents), width));
  lines.push(pairColumns("TOTAL PAID", fmt(r.totalCents), width));
  if (r.advanceLeftCents != null) lines.push(pairColumns("Advance left", fmt(r.advanceLeftCents), width));
  if (r.note) lines.push(`Note: ${r.note}`);
  if (r.createdBy) lines.push(`Paid by: ${r.createdBy}`);
  lines.push(line("-", width));
  lines.push("");
  lines.push("");
  lines.push(`Customer signature: ${"_".repeat(Math.max(10, width - 20))}`);
  lines.push("");
  lines.push(line("=", width));
  return lines.join("\n");
}

export function renderCashierReceipt(payload, options = {}) {
  if (payload && payload.creditReceipt) return renderCreditReceipt(payload, options);
  if (payload && payload.advancePayment) return renderAdvancePayment(payload, options);
  // Compact bill is the default; Shop settings → Receipt can switch back to the full layout.
  if (payload && payload.receipt && payload.receipt.compact !== false && options.layout !== "full") {
    return renderCompactCashierReceipt(payload, options);
  }
  const width = wrapWidth(options.paperWidthMm || 80);
  const shop = moneyShop(payload);
  const hasMoney =
    payload.currencyLabel != null ||
    payload.currencyCode != null ||
    payload.totalCents != null;
  const fmt = (minor) =>
    hasMoney ? formatMoneyMinor(minor, shop) : String(minor ?? "");
  const itemFmt = minor => formatMoneyMinor(minor, { currency_decimals: shop.currency_decimals });
  const receipt = payload.receipt || {};
  const supplierLine = value => {
    for (const part of String(value).split(/\r?\n/)) {
      for (let start = 0; start < part.length; start += width) lines.push(center(part.slice(start, start + width), width));
    }
  };

  const lines = [];
  if (receipt.showDisplayName !== false) {
    lines.push(center(headerName(payload), width));
  }
  if ((payload.taxEnabled || receipt.showLegalName) && payload.shopLegalName) {
    supplierLine(payload.shopLegalName);
  }
  lines.push(center(payload.taxEnabled ? "VAT INVOICE" : "CASHIER RECEIPT", width));
  const riderSlip = payload.riderSlip && typeof payload.riderSlip === "object" ? payload.riderSlip : null;
  if (riderSlip) lines.push(center("*** RIDER COPY ***", width));
  if (payload.addressText) supplierLine(payload.addressText);
  if (payload.phone) supplierLine(`Tel: ${payload.phone}`);
  if (receipt.showWhatsapp !== false && payload.whatsapp) {
    lines.push(center(`WhatsApp: ${payload.whatsapp}`, width));
  }
  if (receipt.showRegistration && payload.registrationNumber) {
    lines.push(center(`CR: ${payload.registrationNumber}`, width));
  }
  if (
    payload.taxEnabled &&
    payload.taxRegistrationNumber
  ) {
    supplierLine(`VAT Account No: ${payload.taxRegistrationNumber}`);
  }
  lines.push(`Order ${payload.orderNumber}`);
  appendTokenBanner(lines, payload, width);
  if (riderSlip?.riderName) lines.push(`RIDER: ${String(riderSlip.riderName).toUpperCase()}`);
  if (payload.terminalName) {
    lines.push(payload.terminalName);
  }
  const stamp = formatTicketTime(payload.createdAt);
  const [date, time] = stamp.split(" ");
  lines.push(receiptColumns("Issued " + date, time || "", width));
  if (payload.businessDate && payload.businessDate !== date) lines.push(`Business date: ${payload.businessDate}`);
  if ((payload.fulfillmentBehavior || payload.orderType || "").toUpperCase() === "DELIVERY") {
    appendDeliveryAddress(lines, payload, width);
  } else {
    if (payload.destination) lines.push(`Destination: ${payload.destination}`);
    appendServiceLines(lines, payload);
  }
  appendNoteAlert(lines, payload, width);
  if (payload.ticketRevision > 1 || payload.orderEdited) lines.push(`REV: ${payload.ticketRevision || 1}`);
  if (payload.orderEdited) {
    lines.push(center("*** ORDER UPDATED ***", width));
  }
  if (payload.paymentCorrected) {
    lines.push(center("*** PAYMENT CORRECTED ***", width));
  }
  if (payload.isReprint) {
    lines.push(center("Duplicate of original", width));
  }
  if (!/^=+$/.test(lines[lines.length - 1] || "")) lines.push(line("-", width));

  let lastCategory = null;
  let lastSplit = null;
  const sortedItems = sortBillItems(payload.items || []);
  const grouped = new Set(sortedItems.map(billSplitNo).filter(Boolean)).size > 1;
  // Allocate the order-level tax by cumulative buckets so rounding is not
  // repeated per split. Delivery remains a single bill-level charge.
  const splitTotals = new Map();
  if (grouped && hasMoney) {
    let taxableCents = 0;
    let nontaxableCents = 0;
    let previousTax = 0;
    for (const split of new Set(sortedItems.map(billSplitNo))) {
      const items = sortedItems.filter(item => billSplitNo(item) === split);
      let goods = 0;
      for (const item of items) {
        const amount = Number(item.lineTotalCents || 0);
        goods += amount;
        const buckets = item.unitBasePriceCents != null
          ? splitUnitTaxBuckets(item.unitBasePriceCents, item.taxApplicable !== false, item.addons || [])
          : { taxableUnitCents: item.taxApplicable !== false ? amount : 0 };
        const taxable = item.unitBasePriceCents != null
          ? buckets.taxableUnitCents * Number(item.quantity || 0)
          : buckets.taxableUnitCents;
        taxableCents += taxable;
        nontaxableCents += amount - taxable;
      }
      const cumulative = computeOrderTaxFromBuckets({ taxableCents, nontaxableCents }, payload);
      const tax = cumulative.taxCents - previousTax;
      previousTax = cumulative.taxCents;
      splitTotals.set(split, { tax, payable: goods + (payload.taxEnabled && payload.taxMode === "exclusive" ? tax : 0) });
    }
  }
  for (const item of sortedItems) {
    const split = billSplitNo(item);
    const category = String(item.category || "").trim();
    if (split !== lastSplit) {
      if (grouped && lastSplit !== null) lines.push(line("-", width));
      lastCategory = null;
      lastSplit = split;
      if (grouped && split) {
        const totals = splitTotals.get(split);
        lines.push(receiptColumns(`Order ${split}`, totals ? fmt(totals.payable) : "", width));
      }
    }
    if (category && category !== lastCategory) {
      lines.push(category.toUpperCase());
      lastCategory = category;
    }
    const lineTotal = item.lineTotalCents;
    lines.push(receiptColumns(`${item.quantity} × ${item.name}`,
      lineTotal != null && hasMoney ? itemFmt(lineTotal) : "", width));
    if (item.variantName) lines.push(`        ${item.variantName}`);
    if (item.unitBasePriceCents != null && hasMoney) {
      lines.push(
        item.variantName
          ? `        Unit ${itemFmt(item.unitBasePriceCents)}`
          : `        Base ${itemFmt(item.unitBasePriceCents)}`
      );
    }
    const notes = item.instructions || [];
    for (const note of grouped && split ? notes.slice(1) : notes) {
      lines.push(`        ${note}`);
    }
    for (const addon of item.addons || []) {
      const price = Number(addon.linePriceCents || 0);
      const label =
        price === 0
          ? `${addon.name}  ${itemFmt(0)}`
          : `${addon.name}  ${formatSignedMoney(price, shop, itemFmt)}`;
      lines.push(`        ${label}`);
    }
  }

  lines.push(line("-", width));
  if (hasMoney) {
    const totalsStart = lines.length;
    const goods =
      payload.goodsCents != null ? payload.goodsCents : payload.totalCents;
    const taxEnabled = Boolean(payload.taxEnabled);
    const mode = String(payload.taxMode || "");
    const taxName = payload.taxName || "Tax";
    const rateLabel = formatTaxPercentFromBps(payload.taxRateBps || 0);

    const taxable =
      payload.taxableGoodsCents != null
        ? Number(payload.taxableGoodsCents)
        : goods;
    const nontaxable = Number(payload.nontaxableGoodsCents || 0);

    // Whole-bill discount: items before discount, then the discount line.
    const discountCents = Number(payload.discountCents || 0);
    if (discountCents > 0) {
      const pct = payload.discountType === "PERCENT"
        ? ` ${(Number(payload.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}%`
        : "";
      lines.push(`Items  ${fmt(goods + discountCents)}`);
      lines.push(`Discount${pct}${payload.discountReason ? ` (${payload.discountReason})` : ""}  -${fmt(discountCents)}`);
    }

    if (taxEnabled && mode === "exclusive") {
      lines.push(`Subtotal  ${fmt(goods)}`);
      if (nontaxable > 0 || taxable !== goods) {
        lines.push(`Taxable  ${fmt(taxable)}`);
        if (nontaxable > 0) lines.push(`Non-taxable  ${fmt(nontaxable)}`);
      }
      if (receipt.showTaxName !== false) {
        lines.push(`${taxName} ${rateLabel}%  ${fmt(payload.taxCents || 0)}`);
      }
      pushCustomerTotal(lines, fmt, payload);
    } else if (taxEnabled && mode === "inclusive") {
      const itemsCharged = Number(payload.totalCents || 0) - deliveryAmount(payload);
      lines.push(
        `Total (incl. tax)  ${fmt(showDelivery(payload) ? itemsCharged : payload.totalCents)}`
      );
      if (nontaxable > 0 || taxable !== goods) {
        lines.push(`Taxable  ${fmt(taxable)}`);
        if (nontaxable > 0) lines.push(`Non-taxable  ${fmt(nontaxable)}`);
      }
      lines.push(`Net  ${fmt(payload.netCents || 0)}`);
      if (receipt.showTaxName !== false) {
        lines.push(
          `Incl. ${taxName} ${rateLabel}%  ${fmt(payload.taxCents || 0)}`
        );
      }
      if (showDelivery(payload)) {
        lines.push(`Delivery charge  ${fmt(deliveryAmount(payload))}`);
        lines.push(`Customer total  ${fmt(payload.totalCents)}`);
      }
    } else if (payload.totalCents != null) {
      lines.push(`Subtotal  ${fmt(goods)}`);
      pushCustomerTotal(lines, fmt, payload);
    }
    for (let i = totalsStart; i < lines.length; i++) {
      const split = lines[i].lastIndexOf("  ");
      if (split >= 0) lines[i] = receiptColumns(lines[i].slice(0, split), lines[i].slice(split + 2), width);
    }
    if (taxEnabled && mode === "inclusive" && !showDelivery(payload)) {
      lines.push(receiptColumns("TOTAL", payload.totalFormatted || fmt(payload.totalCents), width));
    }
    lines.push(line("-", width));
  }

  if (payload.paymentConfirmed && payload.paymentSummary && hasMoney) {
    const pay = payload.paymentSummary;
    lines.push(center("PAYMENT", width));
    // Paid more than the bill and got the extra back the other way: show what was really paid, then the change.
    const chCash = Number(pay.changeCashCents || 0);
    const chBank = Number(pay.changeBankCents || 0);
    if (Number(pay.cashCents) + chBank > 0) {
      lines.push(receiptColumns("Cash", fmt(Number(pay.cashCents) + chBank), width));
    }
    if (Number(pay.bankCents) + chCash > 0) {
      lines.push(receiptColumns("Bank", fmt(Number(pay.bankCents) + chCash), width));
    }
    if (chCash > 0) lines.push(receiptColumns("Change given (cash)", `-${fmt(chCash)}`, width));
    if (chBank > 0) lines.push(receiptColumns("Change sent (bank)", `-${fmt(chBank)}`, width));
    if (Number(pay.creditCents) > 0) {
      lines.push(receiptColumns("Credit", fmt(pay.creditCents), width));
    }
    if (Number(pay.advanceCents) > 0) {
      lines.push(receiptColumns("From advance", fmt(pay.advanceCents), width));
    }
    lines.push(
      receiptColumns(
        payStatusLabel(pay),
        fmt(Number(pay.paidCents || 0) + Number(pay.creditCents || 0)),
        width
      )
    );
    if (Number(pay.advanceInCents) > 0) {
      lines.push(receiptColumns("Extra kept as advance", fmt(pay.advanceInCents), width));
    }
    lines.push(line("-", width));
  }

  if (riderSlip && hasMoney) {
    const collect = Math.max(0, Number(riderSlip.collectCents || 0));
    lines.push(line("*", width));
    lines.push(collect > 0
      ? receiptColumns("COLLECT FROM CUSTOMER", fmt(collect), width)
      : center("PAID - DO NOT COLLECT", width));
    lines.push(line("*", width));
  }
  if (payload.receiptFooter) {
    lines.push(center(String(payload.receiptFooter), width));
  }
  if (payload.paymentConfirmed) {
    lines.push(center("PAYMENT CONFIRMED", width));
  } else if (!payload.taxEnabled) {
    lines.push(center("NO TAXES / PAYMENTS", width));
  }
  // Bill barcode (scan to open the bill). MJ330 printers draw "Bill# n" as a
  // barcode with the number under it; plain-text printers print the line.
  const billCode = Number(payload.invoiceSeq) > 0
    ? String(Number(payload.invoiceSeq)).padStart(6, "0")
    : billBarcodeValue(payload.orderNumber);
  if (billCode) lines.push(`Bill# ${billCode}`);
  lines.push("");
  return lines.join("\n");
}

/** Digits printed in the bill barcode: the bill number's number part (TEST-UI-000407 → 000407). */
export function billBarcodeValue(orderNumber) {
  // Only old TEST-UI-000123 numbers: newer bills carry their running number (invoiceSeq).
  const m = /^TEST-UI-(\d{1,12})$/.exec(String(orderNumber || "").trim());
  return m ? m[1] : "";
}

export function renderTicketText(jobType, payload, options = {}) {
  if (jobType === "CASHIER") {
    return renderCashierReceipt(payload, options);
  }
  return renderKitchenTicket(payload, options);
}

/**
 * Synthetic receipt preview for Shop Settings (never dispatched to printers).
 */
export function renderShopReceiptPreview(shop, taxBreakdown, options = {}) {
  const width = wrapWidth(options.paperWidthMm || 80);
  if ((shop.receipt || {}).compact !== false) {
    // Compact bill preview: a sample takeaway bill in the real compact layout.
    const goods = Number(taxBreakdown.goodsCents || 0);
    const unit = Math.floor(goods / 4);
    const sample = {
      shopDisplayName: shop.displayName || "Shop",
      shopLegalName: shop.legalName || "",
      receipt: shop.receipt || {},
      addressText: (shop.receipt || {}).showAddress !== false ? shop.addressText || "" : "",
      phone: (shop.receipt || {}).showPhone !== false ? shop.phone || "" : "",
      whatsapp: shop.whatsapp || "",
      registrationNumber: shop.registrationNumber || "",
      taxEnabled: Boolean(taxBreakdown.taxEnabled),
      taxMode: taxBreakdown.taxMode || "",
      taxRateBps: taxBreakdown.taxRateBps || 0,
      taxName: taxBreakdown.taxName || shop.taxName || "Tax",
      taxRegistrationNumber: (shop.receipt || {}).showTaxNumber !== false ? shop.taxRegistrationNumber || "" : "",
      currencyCode: shop.currencyCode,
      currencyLabel: shop.currencyLabel,
      currencyDecimals: shop.currencyDecimals,
      orderNumber: "PREVIEW",
      invoiceSeq: 1234,
      tokenNumber: 11,
      orderTypeName: "Takeaway",
      createdAt: new Date().toISOString(),
      customerName: "Sample Customer",
      customerCode: "C-00001",
      customerPhone: "33000000",
      items: [
        { name: "Sample Sandwich", quantity: 1, category: "Sandwiches", categorySort: 1, variantName: "With Cheese", unitBasePriceCents: goods - unit * 2, lineTotalCents: goods - unit * 2, instructions: [] },
        { name: "Sample Tea", quantity: 2, category: "Drinks", categorySort: 2, unitBasePriceCents: unit, lineTotalCents: unit * 2, instructions: [] },
      ],
      goodsCents: goods,
      taxableGoodsCents: goods,
      totalCents: Number(taxBreakdown.totalCents || 0),
      netCents: Number(taxBreakdown.netCents || 0),
      taxCents: Number(taxBreakdown.taxCents || 0),
      receiptFooter: (shop.receipt || {}).footer || "",
    };
    const body = renderCompactCashierReceipt(sample, options).replace(/^Bill#c (\d+)$/m, "||||||||||||||| (barcode)");
    return [center("RECEIPT PREVIEW · COMPACT", width), center("(not a real order)", width), line("=", width), body, "", center("PREVIEW ONLY — NOT DISPATCHED", width)].join("\n");
  }
  const money = {
    currency_code: shop.currencyCode,
    currency_label: shop.currencyLabel,
    currency_decimals: shop.currencyDecimals,
  };
  const fmt = (m) => formatMoneyMinor(m, money);
  const receipt = shop.receipt || {};
  const lines = [];
  lines.push(center("RECEIPT PREVIEW", width));
  lines.push(center("(not a real order)", width));
  lines.push(line("=", width));
  if (receipt.showDisplayName !== false) {
    lines.push(center(shop.displayName || "Shop", width));
  }
  if (receipt.showLegalName && shop.legalName) {
    lines.push(center(shop.legalName, width));
  }
  if (receipt.showAddress && shop.addressText) {
    for (const part of String(shop.addressText).split(/\n+/)) {
      const t = part.trim();
      if (t) lines.push(center(t, width));
    }
  }
  if (receipt.showPhone && shop.phone) {
    lines.push(center(`Tel: ${shop.phone}`, width));
  }
  if (receipt.showWhatsapp !== false && shop.whatsapp) {
    lines.push(center(`WhatsApp: ${shop.whatsapp}`, width));
  }
  if (receipt.showRegistration && shop.registrationNumber) {
    lines.push(center(`CR: ${shop.registrationNumber}`, width));
  }
  if (
    receipt.showTaxNumber &&
    shop.taxEnabled &&
    shop.taxRegistrationNumber
  ) {
    lines.push(center(`Tax No: ${shop.taxRegistrationNumber}`, width));
  }
  lines.push(line("-", width));
  lines.push(`1 × Sample Item  ${fmt(taxBreakdown.goodsCents)}`);
  lines.push(line("-", width));

  const taxName = taxBreakdown.taxName || shop.taxName || "Tax";
  const rateLabel = formatTaxPercentFromBps(taxBreakdown.taxRateBps || 0);
  if (!taxBreakdown.taxEnabled) {
    lines.push(`TOTAL  ${fmt(taxBreakdown.totalCents)}`);
    lines.push(center("Tax disabled", width));
  } else if (taxBreakdown.taxMode === "exclusive") {
    lines.push(`Subtotal (net)  ${fmt(taxBreakdown.netCents)}`);
    if (receipt.showTaxName !== false) {
      lines.push(`${taxName} ${rateLabel}%  ${fmt(taxBreakdown.taxCents)}`);
    }
    lines.push(`TOTAL  ${fmt(taxBreakdown.totalCents)}`);
  } else {
    lines.push(`Total (incl. tax)  ${fmt(taxBreakdown.totalCents)}`);
    lines.push(`Net  ${fmt(taxBreakdown.netCents)}`);
    if (receipt.showTaxName !== false) {
      lines.push(
        `Incl. ${taxName} ${rateLabel}%  ${fmt(taxBreakdown.taxCents)}`
      );
    }
  }
  lines.push(line("-", width));
  if (receipt.footer) {
    lines.push(center(String(receipt.footer), width));
  }
  lines.push(center("PREVIEW ONLY — NOT DISPATCHED", width));
  lines.push("");
  return lines.join("\n");
}

/* ---------- Compact customer bill (Shop settings → Receipt → "Compact bill") ----------
 * Same facts as the full bill with less paper: one-line token banner, no repeated
 * customer / total lines, unit price only when quantity > 1 (on the item line), no
 * note that repeats the item name, a shorter barcode. Category headings and
 * split-order headings stay. Long text wraps (never cut); prices stay on the
 * first line at the right.
 */

/** Words of `text` in lines of at most `first` chars, then `rest` chars. */
function wrapWords(text, first, rest = first) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const out = [];
  let cur = "";
  let max = first;
  for (let w of words) {
    while (w.length > max) {
      // A single word longer than a whole line: break it.
      if (cur) {
        out.push(cur);
        cur = "";
        max = rest;
      }
      out.push(w.slice(0, max));
      w = w.slice(max);
      max = rest;
    }
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= max) cur += " " + w;
    else {
      out.push(cur);
      cur = w;
      max = rest;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

/** "A · B · C" parts wrapped at the separators (a part longer than a line wraps by words). */
function wrapParts(parts, width, indent = "") {
  const out = [];
  let cur = "";
  for (const part of parts.filter(Boolean)) {
    const next = cur ? `${cur} · ${part}` : part;
    if (next.length <= width) {
      cur = next;
      continue;
    }
    if (cur) out.push(cur + " ·");
    const pieces = wrapWords(part, width - (out.length ? indent.length : 0), width - indent.length);
    for (let i = 0; i < pieces.length - 1; i++) out.push((out.length ? indent : "") + pieces[i]);
    cur = (out.length ? indent : "") + pieces[pieces.length - 1];
  }
  if (cur) out.push(cur);
  return out;
}

/** Item / text with a right-hand amount on its first line; the rest wraps below, indented. */
function pushPriced(lines, text, amount, width, indent = "    ") {
  const right = String(amount || "");
  const room = right ? width - right.length - 1 : width;
  const parts = wrapWords(text, room, width - indent.length);
  lines.push(right ? receiptColumns(parts[0], right, width) : parts[0]);
  for (const p of parts.slice(1)) lines.push(indent + p);
}

function pushIndented(lines, text, width, indent = "    ") {
  for (const p of wrapWords(text, width - indent.length)) lines.push(indent + p);
}

function sameWords(a, b) {
  return String(a || "").trim().toLowerCase().replace(/\s+/g, " ") === String(b || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function renderCompactCashierReceipt(payload, options = {}) {
  const width = wrapWidth(options.paperWidthMm || 80);
  const shop = moneyShop(payload);
  const hasMoney = payload.currencyLabel != null || payload.currencyCode != null || payload.totalCents != null;
  const fmt = (minor) => (hasMoney ? formatMoneyMinor(minor, shop) : String(minor ?? ""));
  const itemFmt = (minor) => formatMoneyMinor(minor, { currency_decimals: shop.currency_decimals });
  const receipt = payload.receipt || {};
  const lines = [];
  const supplierLine = (value) => {
    for (const part of String(value).split(/\r?\n/)) {
      for (const p of wrapWords(part, width)) lines.push(center(p, width));
    }
  };

  // Header: shop, legal name, invoice title, address, contact, registrations.
  const shopName = headerName(payload);
  if (receipt.showDisplayName !== false) lines.push(center(shopName, width));
  if ((payload.taxEnabled || receipt.showLegalName) && payload.shopLegalName && !sameWords(payload.shopLegalName, shopName)) {
    supplierLine(payload.shopLegalName);
  }
  lines.push(center(payload.taxEnabled ? "VAT INVOICE" : "CASHIER RECEIPT", width));
  const riderSlip = payload.riderSlip && typeof payload.riderSlip === "object" ? payload.riderSlip : null;
  if (riderSlip) lines.push(center("*** RIDER COPY ***", width));
  if (payload.addressText) supplierLine(payload.addressText);
  const contact = [payload.phone ? `Tel ${payload.phone}` : "", receipt.showWhatsapp !== false && payload.whatsapp ? `WhatsApp ${payload.whatsapp}` : ""].filter(Boolean);
  if (contact.length) for (const p of wrapParts(contact, width)) lines.push(center(p, width));
  const regs = [
    receipt.showRegistration && payload.registrationNumber ? `CR: ${payload.registrationNumber}` : "",
    payload.taxEnabled && payload.taxRegistrationNumber ? `VAT No: ${payload.taxRegistrationNumber}` : "",
  ].filter(Boolean);
  if (regs.length) for (const p of wrapParts(regs, width)) lines.push(center(p, width));

  // One-line token banner: "TOKEN 011 · TAKEAWAY" (· TABLE 4 for dine-in).
  const token = formatTokenLabel(payload.tokenNumber);
  const banner = [token ? `TOKEN ${token}` : "", typeLabel(payload), payload.tableNumber ? `TABLE ${String(payload.tableNumber).trim().toUpperCase()}` : ""].filter(Boolean);
  lines.push(line("-", width));
  if (banner.length) {
    lines.push(center(banner.join(" · "), width));
    lines.push(line("-", width));
  }

  // Bill number + date/time, then who it is for.
  const billNo = Number(payload.invoiceSeq) > 0 ? String(Number(payload.invoiceSeq)).padStart(6, "0") : String(payload.orderNumber || "");
  lines.push(receiptColumns(`Bill ${billNo}`, formatTicketTime(payload.createdAt), width));
  const stampDate = formatTicketTime(payload.createdAt).split(" ")[0];
  if (payload.businessDate && payload.businessDate !== stampDate) lines.push(`Business date: ${payload.businessDate}`);
  if (payload.terminalName) lines.push(String(payload.terminalName));
  if (riderSlip?.riderName) lines.push(`RIDER: ${String(riderSlip.riderName).toUpperCase()}`);

  const name = String(payload.customerName || "").trim().toUpperCase();
  const idParts = [String(payload.customerCode || "").trim(), String(payload.customerPhone || "").trim()].filter(Boolean);
  const whole = [name, ...idParts].filter(Boolean).join(" · ");
  if (whole && whole.length <= width) lines.push(whole);
  else if (whole) {
    for (const p of wrapWords(name, width)) lines.push(p);
    if (idParts.length) lines.push(idParts.join(" · "));
  }

  const isDelivery = String(payload.fulfillmentBehavior || payload.orderType || "").toUpperCase() === "DELIVERY";
  if (isDelivery) {
    const addr = [
      payload.blockNumber ? `Block ${String(payload.blockNumber).trim()}` : "",
      payload.roadNumber ? `Road ${String(payload.roadNumber).trim()}` : "",
      payload.buildingNumber ? `Bldg ${String(payload.buildingNumber).trim()}` : "",
      payload.flatNumber ? `Flat ${String(payload.flatNumber).trim()}` : "",
      String(payload.addressNote || "").trim(),
      payload.addressPhone && !idParts.includes(String(payload.addressPhone).trim()) ? `Tel ${String(payload.addressPhone).trim()}` : "",
    ].filter(Boolean);
    if (addr.length) for (const p of wrapParts(addr, width)) lines.push(p);
    else if (payload.destination?.trim() && !name) for (const p of wrapWords(payload.destination, width)) lines.push(p);
    else if (!payload.destination?.trim()) lines.push("Delivery address not recorded");
  } else {
    // Destination usually repeats the customer; print it only when there is no customer.
    if (payload.destination && !name) for (const p of wrapWords(`Destination: ${payload.destination}`, width)) lines.push(p);
    const svc = [
      payload.vehicleNumber ? `Car ${String(payload.vehicleNumber).trim()}` : "",
      payload.parkingLocation ? `Parking ${String(payload.parkingLocation).trim()}` : "",
    ].filter(Boolean);
    if (svc.length) for (const p of wrapParts(svc, width)) lines.push(p);
  }
  appendNoteAlert(lines, payload, width);
  const marks = [
    payload.orderEdited ? "ORDER UPDATED" : "",
    payload.ticketRevision > 1 || payload.orderEdited ? `REV ${payload.ticketRevision || 1}` : "",
    payload.paymentCorrected ? "PAYMENT CORRECTED" : "",
    payload.isReprint ? "DUPLICATE" : "",
  ].filter(Boolean);
  if (marks.length) lines.push(center(`*** ${marks.join(" · ")} ***`, width));
  if (!/^=+$/.test(lines[lines.length - 1] || "")) lines.push(line("-", width));

  // Items: split heading (with its subtotal) → category heading → item lines.
  const sortedItems = sortBillItems(payload.items || []);
  const grouped = new Set(sortedItems.map(billSplitNo).filter(Boolean)).size > 1;
  const splitTotals = new Map();
  if (grouped && hasMoney) {
    let taxableCents = 0;
    let nontaxableCents = 0;
    let previousTax = 0;
    for (const split of new Set(sortedItems.map(billSplitNo))) {
      let goods = 0;
      for (const item of sortedItems.filter((it) => billSplitNo(it) === split)) {
        const amount = Number(item.lineTotalCents || 0);
        goods += amount;
        const buckets = item.unitBasePriceCents != null
          ? splitUnitTaxBuckets(item.unitBasePriceCents, item.taxApplicable !== false, item.addons || [])
          : { taxableUnitCents: item.taxApplicable !== false ? amount : 0 };
        const taxable = item.unitBasePriceCents != null ? buckets.taxableUnitCents * Number(item.quantity || 0) : buckets.taxableUnitCents;
        taxableCents += taxable;
        nontaxableCents += amount - taxable;
      }
      const cumulative = computeOrderTaxFromBuckets({ taxableCents, nontaxableCents }, payload);
      const tax = cumulative.taxCents - previousTax;
      previousTax = cumulative.taxCents;
      splitTotals.set(split, { payable: goods + (payload.taxEnabled && payload.taxMode === "exclusive" ? tax : 0) });
    }
  }
  let lastCategory = null;
  let lastSplit = null;
  for (const item of sortedItems) {
    const split = billSplitNo(item);
    if (split !== lastSplit) {
      lastCategory = null;
      lastSplit = split;
      if (grouped && split) {
        const totals = splitTotals.get(split);
        lines.push(receiptColumns(`Order ${split}`, totals ? fmt(totals.payable) : "", width));
      }
    }
    const category = String(item.category || "").trim();
    if (category && category !== lastCategory) {
      lines.push(category.toUpperCase());
      lastCategory = category;
    }
    const qty = Number(item.quantity || 0);
    const unit = item.unitBasePriceCents != null && hasMoney && qty > 1 ? ` @${itemFmt(item.unitBasePriceCents)}` : "";
    const lineTotal = item.lineTotalCents != null && hasMoney ? itemFmt(item.lineTotalCents) : "";
    pushPriced(lines, `${item.quantity} × ${item.name}${unit}`, lineTotal, width);
    if (item.variantName && !sameWords(item.variantName, item.name)) pushIndented(lines, item.variantName, width);
    const notes = item.instructions || [];
    for (const n of grouped && split ? notes.slice(1) : notes) {
      if (!String(n || "").trim() || sameWords(n, item.name) || sameWords(n, item.variantName)) continue;
      pushIndented(lines, n, width);
    }
    for (const addon of item.addons || []) {
      const price = Number(addon.linePriceCents || 0);
      const aq = Number(addon.quantity || 1);
      const label = `${price < 0 ? "-" : "+"} ${aq > 1 ? `${aq}× ` : ""}${addon.name}${price ? ` ${itemFmt(Math.abs(price))}` : ""}`;
      pushIndented(lines, label, width);
    }
  }
  if (hasMoney && showDelivery(payload)) lines.push(receiptColumns("Delivery charge", itemFmt(deliveryAmount(payload)), width));
  lines.push(line("-", width));

  // Totals: discount, one tax line, then the big TOTAL.
  if (hasMoney) {
    const goods = payload.goodsCents != null ? payload.goodsCents : payload.totalCents;
    const taxEnabled = Boolean(payload.taxEnabled);
    const mode = String(payload.taxMode || "");
    const taxName = payload.taxName || "Tax";
    const rateLabel = formatTaxPercentFromBps(payload.taxRateBps || 0);
    const taxable = payload.taxableGoodsCents != null ? Number(payload.taxableGoodsCents) : goods;
    const nontaxable = Number(payload.nontaxableGoodsCents || 0);
    const discountCents = Number(payload.discountCents || 0);
    if (discountCents > 0) {
      const pct = payload.discountType === "PERCENT"
        ? ` ${(Number(payload.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}%`
        : "";
      lines.push(receiptColumns("Items", fmt(goods + discountCents), width));
      pushPriced(lines, `Discount${pct}${payload.discountReason ? ` (${payload.discountReason})` : ""}`, `-${fmt(discountCents)}`, width);
    }
    if (taxEnabled && (nontaxable > 0 || taxable !== goods)) {
      lines.push(receiptColumns(`Taxable ${fmt(taxable)}`, `Non-taxable ${fmt(nontaxable)}`, width));
    }
    if (taxEnabled && mode === "inclusive") {
      const net = `Net ${fmt(payload.netCents || 0)}`;
      lines.push(receipt.showTaxName !== false ? receiptColumns(net, `${taxName} ${rateLabel}% ${fmt(payload.taxCents || 0)}`, width) : net);
    } else if (taxEnabled && mode === "exclusive") {
      const sub = `Subtotal ${fmt(goods)}`;
      lines.push(receipt.showTaxName !== false ? receiptColumns(sub, `${taxName} ${rateLabel}% ${fmt(payload.taxCents || 0)}`, width) : sub);
    }
    lines.push(receiptColumns("TOTAL", payload.totalFormatted || fmt(payload.totalCents), width));
  }

  if (payload.paymentConfirmed && payload.paymentSummary && hasMoney) {
    const pay = payload.paymentSummary;
    const parts = [
      Number(pay.cashCents) > 0 ? `Cash ${fmt(pay.cashCents)}` : "",
      Number(pay.bankCents) > 0 ? `Bank ${fmt(pay.bankCents)}` : "",
      Number(pay.creditCents) > 0 ? `Credit ${fmt(pay.creditCents)}` : "",
      Number(pay.advanceCents) > 0 ? `Advance ${fmt(pay.advanceCents)}` : "",
    ].filter(Boolean);
    for (const p of wrapParts([payStatusLabel(pay), ...parts], width)) lines.push(p);
    if (Number(pay.advanceInCents) > 0) lines.push(receiptColumns("Extra kept as advance", fmt(pay.advanceInCents), width));
  }
  if (riderSlip && hasMoney) {
    const collect = Math.max(0, Number(riderSlip.collectCents || 0));
    lines.push(line("*", width));
    lines.push(collect > 0 ? receiptColumns("COLLECT FROM CUSTOMER", fmt(collect), width) : center("PAID - DO NOT COLLECT", width));
    lines.push(line("*", width));
  } else {
    lines.push(line("-", width));
  }
  if (payload.receiptFooter) supplierLine(payload.receiptFooter);
  const billCode = Number(payload.invoiceSeq) > 0
    ? String(Number(payload.invoiceSeq)).padStart(6, "0")
    : billBarcodeValue(payload.orderNumber);
  // Short barcode, no number under it (the bill number is at the top).
  if (billCode) lines.push(`Bill#c ${billCode}`);
  return lines.join("\n");
}
