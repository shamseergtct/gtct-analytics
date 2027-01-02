import { askPrint } from "./printAsk.js?v=2";
/* Shared Monitor board: lane mapping + card/board render. No money writes. */
import {
  appendOrderLineItem,
  formatSplitGroupTotalLabel,
  groupLinesBySplit,
} from "./orderLineItems.js";
import { openRiderAssign } from "./riderAssign.js?v=p2";
import { openPaymentEdit } from "./paymentEdit.js?v=mu2";
import { openPayCollect } from "./payCollect.js?v=pr1";
import { openQuickAdd } from "./quickAdd.js?v=pr1";
import { openDiscount } from "./discount.js?v=2";
import { openCallback } from "./callback.js?v=2";
import { openDeliveredPayment } from "./deliveredPay.js?v=2";
import { openCreditReceipt } from "./creditReceipt.js?v=pr1";
import { openVoidBill, canVoidOrder } from "./voidBill.js?v=1";
import { openSendBill } from "./billShare.js?v=3";

/** Pending delivery older than this (minutes) shows red "late" age. */
export const DELIVERY_LATE_AFTER_MINUTES = 30;

function node(tag, className, textValue) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (textValue !== undefined) e.textContent = String(textValue);
  return e;
}

/** Inline confirm next to the action (card/button) — faster than a centered browser dialog. */
function confirmNear(anchor, message, { confirmLabel = "OK", cancelLabel = "Cancel" } = {}) {
  return new Promise((resolve) => {
    document.querySelectorAll(".board-inline-confirm").forEach((el) => el.remove());
    const host =
      anchor?.closest?.(".monitor-order, .monitor-card-actions, .monitor-review-actions") ||
      anchor?.parentElement ||
      document.body;
    const pop = node("div", "board-inline-confirm");
    pop.setAttribute("role", "alertdialog");
    pop.setAttribute("aria-modal", "true");
    pop.append(node("p", "board-inline-confirm-msg", message));
    const actions = node("div", "board-inline-confirm-actions");
    const cancel = node("button", "btn ghost board-inline-confirm-cancel", cancelLabel);
    cancel.type = "button";
    const ok = node("button", "btn primary board-inline-confirm-ok", confirmLabel);
    ok.type = "button";
    actions.append(cancel, ok);
    pop.append(actions);

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      pop.remove();
      resolve(value);
      if (value === false) anchor?.focus?.();
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };
    const onPointer = (e) => {
      if (!pop.contains(e.target) && e.target !== anchor) finish(false);
    };
    cancel.addEventListener("click", () => finish(false));
    ok.addEventListener("click", () => finish(true));
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);

    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    host.append(pop);
    ok.focus();
  });
}

function stageBadge(text, theme) {
  return node("span", `monitor-pill ${theme || ""}`, text);
}

function titleCase(value) {
  return String(value || "").replaceAll("_", " ");
}

function statusClass(value) {
  if (["FINISHED", "READY_FOR_DELIVERY", "DELIVERED", "PAID"].includes(value)) return "is-success";
  if (["CANCEL_REQUESTED", "CANCELLED", "RECHECK", "REJECTED", "VOID"].includes(value)) return "is-danger";
  if (["PREPARING", "ACCEPTED", "PROCESSING"].includes(value)) return "is-progress";
  if (["CREDIT", "CREDIT_APPROVED"].includes(value)) return "is-credit";
  return "is-neutral";
}

export const TYPE_ORDER = ["DELIVERY", "TAKEAWAY", "COUNTER", "TABLE", "CAR_HOP"];
export const LANE_ORDER = [
  { key: "pending", deliveryLabel: "Pending", otherLabel: "Pending" },
  { key: "ready", deliveryLabel: "Ready for delivery", otherLabel: "Ready" },
  { key: "out", deliveryLabel: "Out for delivery", otherLabel: "Out for delivery" },
  { key: "delivered", deliveryLabel: "Delivered", otherLabel: "Collected" },
];

/** Pickup-style types that use Mark collected (like Delivered for delivery). */
export const HANDOFF_TYPES = new Set(["TAKEAWAY", "COUNTER", "CAR_HOP"]);

export function orderTypeKey(order) {
  return String(order.fulfillmentBehavior || order.orderTypeName || "OTHER").toUpperCase();
}

/** Dine in: shop marks Served (Ready while unpaid, Completed once nothing is left to pay). */
export function isServiceType(order) {
  return orderTypeKey(order) === "TABLE";
}

export function isHandoffType(order) {
  return HANDOFF_TYPES.has(orderTypeKey(order));
}

/** Lane for board columns: pending | ready | out | delivered */
export function boardLane(order) {
  const life = order.deliveryLifecycle || {};
  const dispatch = order.dispatch || {};
  const prepRaw = order.preparation?.stage || "NEW";
  const claimed = Boolean(order.deliveryBoyName);
  const type = orderTypeKey(order);

  // Voided bill: nothing left to do — sits with the finished ones (Collected / Done), not Pending.
  if (order.fulfillmentStatus === "VOID") return "delivered";

  if (type === "DELIVERY") {
    if (life.status === "DELIVERED") return "delivered";
    if (["CANCELLED", "CANCEL_REQUESTED"].includes(life.status)) return "pending";
    // Rider holds the order, but packing confirmation was lost (edit / recheck).
    // Keep it off "Out for delivery" until the shop confirms packing again.
    if (claimed && dispatch.ready) return "out";
    if (claimed && !dispatch.ready) return "ready";
    if (dispatch.ready) return "ready";
    return "pending";
  }

  // Takeaway / counter / car hop: Pending until handed to customer, then Collected.
  if (HANDOFF_TYPES.has(type)) {
    if (dispatch.ready) return "delivered";
    return "pending";
  }

  // Done when nothing is left to pay: paid, on credit, or paid in parts with credit / advance.
  const nothingDue = String(order.paymentStatus || "").toUpperCase() === "PAID" ||
    (order.hasAllocations && Number(order.unallocatedCents ?? 1) <= 0);
  // Dine in marked Served (or kitchen finished): Completed once paid, otherwise Ready.
  if (dispatch.ready || prepRaw === "FINISHED") return nothingDue ? "delivered" : "ready";
  return "pending";
}

/** Highest token first (latest order first) within a type / lane block. */
export function compareOrders(a, b) {
  const tokenA = Number(a.tokenNumber);
  const tokenB = Number(b.tokenNumber);
  const aOk = Number.isFinite(tokenA) && a.tokenNumber != null && a.tokenNumber !== "";
  const bOk = Number.isFinite(tokenB) && b.tokenNumber != null && b.tokenNumber !== "";
  if (aOk && bOk && tokenA !== tokenB) return tokenB - tokenA;
  if (aOk && !bOk) return -1;
  if (!aOk && bOk) return 1;
  return String(b.orderNumber || "").localeCompare(String(a.orderNumber || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

/** Same block, then same road, then token — for Delivery board/list. */
export function compareByBlockRoad(a, b) {
  const block = String(a.blockNumber || "").localeCompare(String(b.blockNumber || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
  if (block) return block;
  const road = String(a.roadNumber || "").localeCompare(String(b.roadNumber || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
  if (road) return road;
  const building = String(a.buildingNumber || "").localeCompare(
    String(b.buildingNumber || ""),
    undefined,
    { numeric: true, sensitivity: "base" }
  );
  if (building) return building;
  return compareOrders(a, b);
}

function appendSortedCards(grid, rows, ctx, sortMode) {
  const compare = sortMode === "block-road" ? compareByBlockRoad : compareOrders;
  const sorted = [...rows].sort(compare);
  if (sortMode !== "block-road") {
    for (const order of sorted) grid.append(renderOrderCard(order, ctx));
    return;
  }
  let lastKey = null;
  for (const order of sorted) {
    const key = `${order.blockNumber || "—"}|${order.roadNumber || "—"}`;
    if (key !== lastKey) {
      lastKey = key;
      const label = [
        order.blockNumber ? `Block ${order.blockNumber}` : "Block not recorded",
        order.roadNumber ? `Road ${order.roadNumber}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      grid.append(node("p", "monitor-route-group", label));
    }
    grid.append(renderOrderCard(order, ctx));
  }
}

function smallBadge(value, className) {
  return stageBadge(value, className || "is-neutral");
}

/** Display API totalCents only — no recalculation. */
function formatApiTotal(order) {
  const label = String(order.currencyLabel || order.currencyCode || "BD").trim().replace(/:$/, "");
  const decimals = Number(order.currencyDecimals != null ? order.currencyDecimals : 3);
  const cents = Number(order.totalCents || 0);
  const factor = 10 ** decimals;
  return `${label} ${(cents / factor).toFixed(decimals)}`;
}

function ensureBoardDetailDialog() {
  let dlg = document.getElementById("board-detail-dialog");
  if (dlg) return dlg;
  dlg = node("dialog", "board-detail-dialog");
  dlg.id = "board-detail-dialog";
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-labelledby", "board-detail-title");
  const panel = node("div", "board-detail-panel");
  const head = node("header", "board-detail-head");
  const headMain = node("div", "board-detail-headmain");
  const title = node("h2", "board-detail-title", "Details");
  title.id = "board-detail-title";
  const sub = node("p", "board-detail-sub", "");
  headMain.append(title, sub);
  const closeBtn = node("button", "btn ghost board-detail-close", "✕");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.title = "Close";
  head.append(headMain, closeBtn);
  const body = node("div", "board-detail-body");
  const foot = node("footer", "board-detail-footer");
  panel.append(head, body, foot);
  dlg.append(panel);
  document.body.append(dlg);
  closeBtn.addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => {
    const el = dlg._returnFocus;
    dlg._returnFocus = null;
    if (el && typeof el.focus === "function") el.focus();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
  return dlg;
}

function canEditLikeOrdersList(session) {
  if (session.role === "admin" || session.role === "device") return true;
  return (session.permissions || []).includes("sales.order.create");
}

function editBlockReason(order, session) {
  const lane = boardLane(order);
  const type = orderTypeKey(order);
  if (!canEditLikeOrdersList(session)) return "No permission to edit orders.";
  if (order.fulfillmentStatus === "VOID") return "Voided — cannot edit.";
  // Ready / out / delivered must go back to Pending (when allowed) before edit.
  if (type === "DELIVERY" && lane === "ready") {
    return "Ready for delivery — move to Pending to edit.";
  }
  if (lane === "out") return "Out for delivery — move to Pending to edit.";
  if (type === "DELIVERY" && lane === "delivered") return "Delivered — cannot edit.";
  if (HANDOFF_TYPES.has(type) && lane === "delivered") return "Collected — cannot edit.";
  return "";
}

function moneyLabel(order, cents) {
  const label = String(order.currencyLabel || order.currencyCode || "BD")
    .trim()
    .replace(/:$/, "");
  const decimals = Number(order.currencyDecimals != null ? order.currencyDecimals : 3);
  const factor = 10 ** decimals;
  return `${label} ${(Number(cents || 0) / factor).toFixed(decimals)}`;
}

/** Header: big token, type chip, status chip, time · invoice (+ table / car) underneath. */
function fillDetailHead(dlg, order) {
  const title = dlg.querySelector("#board-detail-title");
  const sub = dlg.querySelector(".board-detail-sub");
  const type = orderTypeKey(order);
  const lane = boardLane(order);
  const status = cardStatus(order, lane);
  if (title) {
    title.replaceChildren();
    const hasToken =
      Number.isFinite(Number(order.tokenNumber)) && order.tokenNumber != null && String(order.tokenNumber) !== "";
    title.append(node("span", "oc-token bd-token", hasToken ? String(order.tokenNumber).padStart(3, "0") : "—"));
    title.append(node("span", `oc-type ${TYPE_CHIP[type] || "type-other"}`, typeLabel(order)));
    title.append(cardChip(status.text, `is-${status.state}`));
    title.append(node("span", "oc-time bd-time", clockLabel(order.createdAt)));
  }
  if (sub) {
    const ref = [order.orderNumber || ""];
    if (type === "TABLE" && order.tableNumber) ref.push(`Table ${order.tableNumber}`);
    if (type === "CAR_HOP" && order.vehicleNumber) ref.push(`Car ${order.vehicleNumber}`);
    if (type === "CAR_HOP" && order.parkingLocation) ref.push(String(order.parkingLocation));
    sub.textContent = ref.filter(Boolean).join(" · ");
  }
}

/** "Paid · Cash", "Paid · Card", "Credit", "Partial", "Unpaid". */
function detailPaymentChip(order) {
  const payment = String(order.paymentStatus || "UNPAID").toUpperCase();
  const riderPay = order.deliveryPaymentReport || {};
  const credit = order.shopCreditAuthorization?.state === "APPROVED" || riderPay.shopAuthorized;
  const ways = paidWays(order);
  if (order.fulfillmentStatus === "VOID") return cardChip("Void", "is-void");
  if (payment === "PAID") return cardChip(ways.length ? `Paid · ${ways.join(" + ")}` : "Paid", "is-paid");
  if (payment === "CREDIT" || credit) return cardChip("Credit", "is-credit");
  if (settledInParts(order)) return cardChip(ways.join(" + "), "is-credit");
  if (payment === "PARTIAL") return cardChip("Partial", "is-unpaid");
  return cardChip("Unpaid", "is-unpaid");
}

/** Nothing left to pay, part of it on credit (e.g. Cash + Credit). */
function settledInParts(order) {
  return Boolean(order.hasAllocations) && Number(order.unallocatedCents ?? 1) <= 0 && Number(order.creditCents || 0) > 0;
}

/** How a paid order was paid: "Cash", short bank name ("Benefit"), or both. */
function paidWays(order) {
  const ways = [];
  if (Number(order.cashCents || 0) > 0) ways.push("Cash");
  if (Number(order.bankCents || 0) > 0) {
    const names = Array.isArray(order.bankNames) ? order.bankNames.filter(Boolean) : [];
    if (names.length) ways.push(...names);
    else ways.push(String(order.bankAccountLabel || "").trim().split(" · ")[0] || "Bank");
  }
  if (Number(order.advanceCents || 0) > 0) ways.push("Advance");
  if (Number(order.creditCents || 0) > 0) ways.push("Credit");
  return ways;
}

/** Progress steps with the times the system recorded (missing time = done without time). */
function detailProgressSteps(order) {
  const type = orderTypeKey(order);
  const lane = boardLane(order);
  const readyAt = order.dispatch?.confirmedAt || null;
  const life = order.deliveryLifecycle || {};
  if (type === "DELIVERY") {
    const rank = { pending: 0, ready: 1, out: 2, delivered: 3 }[lane] ?? 0;
    return [
      { label: "Ordered", at: order.createdAt, done: true },
      { label: "Ready", at: readyAt, done: rank >= 1 },
      { label: "Out", at: order.deliveryAcceptedAt || null, done: rank >= 2 },
      { label: "Delivered", at: life.status === "DELIVERED" ? life.updatedAt : null, done: rank >= 3 },
    ];
  }
  if (HANDOFF_TYPES.has(type)) {
    return [
      { label: "Ordered", at: order.createdAt, done: true },
      { label: "Collected", at: readyAt, done: lane === "delivered" },
    ];
  }
  const rank = { pending: 0, ready: 1, out: 1, delivered: 2 }[lane] ?? 0;
  if (type === "TABLE") {
    return [
      { label: "Ordered", at: order.createdAt, done: true },
      { label: "Served", at: readyAt, done: rank >= 1 },
      { label: "Completed", at: null, done: rank >= 2 },
    ];
  }
  return [
    { label: "Ordered", at: order.createdAt, done: true },
    { label: "Ready", at: null, done: rank >= 1 },
    { label: "Completed", at: null, done: rank >= 2 },
  ];
}

function stepTime(iso, orderedIso) {
  const d = new Date(iso || "");
  if (!Number.isFinite(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const base = new Date(orderedIso || iso);
  if (Number.isFinite(base.getTime()) && base.toDateString() === d.toDateString()) return time;
  // Different day from the order: show the day too, so times never look out of order.
  return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

const STATION_STATUS_WORDS = {
  NEW: "waiting",
  ACCEPTED: "preparing",
  PREPARING: "preparing",
  PROCESSING: "preparing",
  FINISHED: "done",
  RECHECK: "recheck",
};

function renderBoardDetailLoaded(dlg, listOrder, detail, ctx) {
  const order = { ...listOrder, ...detail };
  const body = dlg.querySelector(".board-detail-body");
  const foot = dlg.querySelector(".board-detail-footer");
  body.replaceChildren();
  foot.replaceChildren();
  fillDetailHead(dlg, order);

  const type = orderTypeKey(order);
  const isDelivery = type === "DELIVERY";

  // Customer — C-number, name, call button, address, rider
  const name = String(order.customerName || "").trim();
  const phone = String(order.customerPhone || "").trim();
  const addrText = isDelivery ? deliveryAddressPlain(order) : "";
  if (order.customerCode || name || phone || addrText || order.deliveryBoyName) {
    const contact = node("section", "bd-section bd-contact");
    const top = node("div", "bd-row");
    const who = node("div", "bd-who");
    if (order.customerCode) who.append(node("span", "oc-code", order.customerCode));
    who.append(node("strong", "bd-name", name || (phone ? "Customer" : "")));
    top.append(who);
    if (phone) {
      const tel = node("a", "btn ghost bd-call", `📞 ${phone}`);
      tel.href = `tel:${phone.replace(/[^\d+]/g, "")}`;
      top.append(tel);
    }
    contact.append(top);
    if (addrText) contact.append(node("p", "bd-muted", `📍 ${addrText}`));
    if (order.deliveryBoyName) contact.append(node("p", "bd-muted", `🛵 Rider: ${order.deliveryBoyName}`));
    body.append(contact);
  }

  // Order note
  const orderNote = String(order.orderNote || "").trim();
  if (orderNote) {
    const noteSec = node("section", "bd-section bd-order-note");
    noteSec.append(node("h3", "bd-label", "Order note"));
    noteSec.append(node("p", "bd-note-text", `📝 ${orderNote}`));
    body.append(noteSec);
  }

  // Items
  const grouped = groupLinesBySplit(order.lines || []);
  const items = node("section", "bd-section");
  items.append(node("h3", "bd-label", grouped.isSplit ? `Items · split into ${grouped.splitCount} bills` : "Items"));
  const decimals = Number(order.currencyDecimals != null ? order.currencyDecimals : 3);
  const bareAmount = (cents) => {
    const factor = 10 ** decimals;
    return (Number(cents || 0) / factor).toFixed(decimals);
  };
  const lineOpts = {
    formatMoney: (cents) => moneyLabel(order, cents),
    formatSignedMoney: (cents) => {
      const n = Number(cents || 0);
      if (n === 0) return moneyLabel(order, 0);
      return `${n > 0 ? "+" : ""}${moneyLabel(order, n)}`;
    },
    formatLineMoney: bareAmount,
  };
  if (!(order.lines || []).length) {
    items.append(node("p", "bd-muted", "No line items."));
  } else if (grouped.isSplit) {
    for (const g of grouped.groups) {
      if (!g.lines.length) continue;
      const block = node("section", "board-detail-split");
      const head = node("header", "board-detail-split-head");
      head.append(node("strong", "board-detail-split-title", g.splitNo != null ? `Bill ${g.splitNo}` : "Other items"));
      head.append(node("strong", "board-detail-split-total", formatSplitGroupTotalLabel(moneyLabel(order, g.totalCents))));
      block.append(head);
      const list = node("div", "oli-lines board-detail-lines");
      for (const line of g.lines) appendOrderLineItem(list, line, lineOpts);
      block.append(list);
      items.append(block);
    }
  } else {
    const list = node("div", "oli-lines board-detail-lines");
    for (const line of order.lines || []) appendOrderLineItem(list, line, lineOpts);
    items.append(list);
  }
  body.append(items);

  // Totals
  const sums = node("section", "bd-section bd-sums");
  const addRow = (label, cents) => {
    const row = node("div", "bd-row bd-muted");
    row.append(node("span", "", label), node("span", "bd-num", bareAmount(cents)));
    sums.append(row);
  };
  const discountCents = Number(order.discountCents || 0);
  if (discountCents > 0) {
    addRow("Items", Number(order.goodsCents || 0) + discountCents);
    const pct = order.discountType === "PERCENT" ? ` ${(Number(order.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}%` : "";
    const row = node("div", "bd-row bd-discount");
    row.append(node("span", "", `🏷 Discount${pct}${order.discountReason ? ` · ${order.discountReason}` : ""}`), node("span", "bd-num", `−${bareAmount(discountCents)}`));
    sums.append(row);
  }
  addRow(discountCents > 0 ? "After discount" : "Subtotal", order.goodsCents);
  const taxCents = Number(order.taxCents || 0);
  const added =
    Number(order.goodsCents || 0) + taxCents + Number(order.deliveryChargeCents || 0) ===
    Number(order.totalCents || 0);
  if (taxCents !== 0 && added) addRow(order.taxName || "Tax", taxCents);
  if (Number(order.deliveryChargeCents || 0) !== 0) addRow("Delivery charge", order.deliveryChargeCents);
  if (taxCents !== 0 && !added) addRow(`${order.taxName || "Tax"} (included)`, taxCents);
  const totalRow = node("div", "bd-row bd-total");
  totalRow.append(node("span", "", "Total"));
  const right = node("span", "bd-total-right");
  right.append(detailPaymentChip(order));
  right.append(node("strong", "", moneyLabel(order, order.totalCents)));
  totalRow.append(right);
  sums.append(totalRow);
  const pay = String(order.paymentStatus || "").toUpperCase();
  if (pay === "PARTIAL" && Number(order.balanceCents || 0) > 0) {
    const bal = node("div", "bd-row bd-muted");
    bal.append(node("span", "", "Balance to pay"), node("span", "bd-num", bareAmount(order.balanceCents)));
    sums.append(bal);
  }
  body.append(sums);

  // Progress
  if (order.fulfillmentStatus !== "VOID") {
    const prog = node("section", "bd-section");
    prog.append(node("h3", "bd-label", "Progress"));
    const line = node("ol", "bd-steps");
    for (const step of detailProgressSteps(order)) {
      const li = node("li", step.done ? "bd-step is-done" : "bd-step");
      li.append(node("i", "bd-dot", ""));
      li.append(node("strong", "", step.label));
      li.append(node("span", "", step.done ? stepTime(step.at, order.createdAt) || " " : " "));
      line.append(li);
    }
    prog.append(line);
    // Kitchen — only while the order is still being made
    const prep = order.preparation || {};
    const stations = prep.stations || [];
    if (stations.length && !prep.allFinished && ["pending", "ready"].includes(boardLane(order))) {
      const chips = node("div", "bd-kitchen");
      for (const st of stations) {
        const word = STATION_STATUS_WORDS[String(st.status || "").toUpperCase()] || titleCase(st.status).toLowerCase();
        const nm = String(st.stationName || "Kitchen");
        chips.append(cardChip(`${nm.charAt(0).toUpperCase()}${nm.slice(1).toLowerCase()} · ${word}`, word === "done" ? "is-paid" : "is-pending"));
      }
      prog.append(chips);
    }
    if (prep.unassignedLineCount) {
      const n = Number(prep.unassignedLineCount);
      prog.append(node("p", "bd-muted bd-small", n === 1 ? "1 item has no kitchen station" : `${n} items have no kitchen station`));
    }
    body.append(prog);
  }

  const modalCtx = {
    ...ctx,
    onRefresh: async () => {
      if (dlg.open) dlg.close();
      await ctx.onRefresh();
    },
  };
  // Stations / dispatch / delivery-review actions (unchanged behaviour).
  appendDetailBody(body, order, modalCtx);

  // Replace "Open Orders · Cash/Bank/Credit" style links with Take Payment when allowed.
  for (const a of [...body.querySelectorAll("a.btn")]) {
    const t = (a.textContent || "").toLowerCase();
    if (t.includes("cash") || t.includes("record/check payment") || t.includes("record verified")) {
      a.remove();
    }
  }

  const reason = editBlockReason(order, ctx.session);
  if (!reason) {
    const edit = node("a", "btn primary board-detail-edit", "Edit order");
    edit.href = `/?editOrder=${encodeURIComponent(order.orderId)}`;
    foot.append(edit);
    // Quick add: a water / Pepsi etc. without opening the full edit screen.
    if ((ctx.session.permissions || []).includes("sales.order.create") || ctx.session.role === "admin") {
      const add = node("button", "btn ghost board-detail-quickadd", "＋ Add item");
      add.type = "button";
      add.addEventListener("click", () => {
        void openQuickAdd({
          order,
          api: ctx.api,
          onDone: async () => {
            // Stay on this order: reload its Details with the new items.
            const dlg = document.getElementById("board-detail-dialog");
            if (dlg?._reload) await dlg._reload();
            else await ctx.onRefresh();
          },
        });
      });
      foot.append(add);
    }
    // Whole-bill discount: admin + cashier, while the bill is not fully paid.
    if (["admin", "cashier"].includes(ctx.session.role)) {
      const has = Number(order.discountCents || 0) > 0;
      const pct = order.discountType === "PERCENT" ? ` ${(Number(order.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}%` : "";
      const disc = node("button", "btn ghost board-detail-discount", has ? `🏷 Discount${pct || ""} ✓` : "🏷 Discount");
      disc.type = "button";
      disc.addEventListener("click", () => {
        openDiscount({
          itemsCents: Number(order.goodsCents || 0) + Number(order.discountCents || 0),
          current: has
            ? { type: order.discountType, value: Number(order.discountValue || 0), reason: order.discountReason || "", note: order.discountNote || "" }
            : null,
          money: { label: order.currencyLabel || order.currencyCode || "BD", decimals: Number(order.currencyDecimals ?? 3) },
          sub: [order.tokenNumber != null ? `#${String(order.tokenNumber).padStart(3, "0")}` : "", order.orderNumber, order.customerName].filter(Boolean).join(" · "),
          onApply: async (d) => {
            const sid = globalThis.crypto?.randomUUID ? `dc_${crypto.randomUUID()}` : `dc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
            const res = await ctx.api(`/v1/orders/${encodeURIComponent(order.orderId)}/discount`, "POST", {
              submissionId: sid,
              deferPrint: true,
              ...(d || { type: "" }),
            });
            if (!res.ok) {
              const old = res.status === 404 && !res.json?.code;
              return { ok: false, error: old ? "The POS server is running an older version. Restart the POS server, then try again." : res.json?.error || "Could not save the discount." };
            }
            const dlg = document.getElementById("board-detail-dialog");
            if (dlg?._reload) await dlg._reload();
            else await ctx.onRefresh();
            const answer = await askPrint({ title: d ? "Discount saved" : "Discount removed", question: "Print the bill?" });
            if (answer) await ctx.api(`/v1/orders/${encodeURIComponent(order.orderId)}/print-now`, "POST", { bill: true });
            return { ok: true };
          },
        });
      });
      foot.append(disc);
    }
  } else {
    foot.append(node("p", "board-detail-edit-reason", `🔒 ${reason.replace(/\s*—\s*cannot edit\.?$/i, " — can't edit")}`));
  }

  const canRelease =
    order.fulfillmentStatus !== "VOID" &&
    order.dispatch?.canReleaseRider &&
    order.deliveryBoyName &&
    ["admin", "cashier"].includes(ctx.session.role) &&
    (ctx.session.permissions || []).includes("sales.orders.view");
  // Admin ↩ Call back: undo Delivered, or take the order back from the rider.
  if (["admin", "cashier"].includes(ctx.session.role) && order.deliveryCallback?.available && order.fulfillmentStatus !== "VOID") {
    const cbBtn = node("button", "btn ghost board-detail-callback", "↩ Call back");
    cbBtn.type = "button";
    cbBtn.title = "Change rider, edit the order, change payment or undo delivered";
    cbBtn.addEventListener("click", () => {
      openCallback({
        order,
        api: ctx.api,
        onDone: async (r) => {
          if (dlg._reload) await dlg._reload();
          if (ctx.onRefresh) await ctx.onRefresh();
          flashFootNote(
            dlg.querySelector(".board-detail-footer") || foot,
            r.kind === "UNDO_DELIVERED"
              ? "Delivered removed — out for delivery again."
              : r.kind === "CHANGE_RIDER"
                ? `Given to ${r.newRiderName || "the new rider"}.`
                : r.kind === "CHANGE_PAYMENT"
                  ? "Payment changed."
                  : "Called back — ready to assign again.",
            true
          );
        },
      });
    });
    foot.append(cbBtn);
  }
  const riderActs = riderActionState(order, ctx);
  if (riderActs.canAssign || riderActs.canChange) {
    const assignBtn = node(
      "button",
      riderActs.canAssign ? "btn primary board-detail-assign" : "btn ghost board-detail-assign",
      riderActs.canAssign ? "🛵 Assign rider" : "Change rider"
    );
    assignBtn.type = "button";
    assignBtn.addEventListener("click", () => {
      dlg.close();
      void openAssignFor(order, ctx);
    });
    foot.append(assignBtn);
  }
  if (riderActs.canSlip) {
    const slipBtn = node("button", "btn ghost board-detail-slip", "🖨 Rider copy");
    slipBtn.type = "button";
    slipBtn.title = "Print the bill for the rider (name + amount to collect)";
    slipBtn.addEventListener("click", async () => {
      const r = await printRiderCopy(order, ctx, slipBtn);
      flashFootNote(foot, r.ok ? "Rider copy sent to printer." : r.json?.error || "Could not print.", r.ok);
    });
    foot.append(slipBtn);
  }
  if (canRelease) {
    const releaseBtn = node("button", "btn ghost board-detail-release", "Release rider");
    releaseBtn.type = "button";
    releaseBtn.addEventListener("click", () => {
      void releaseRiderFromOrder(order, ctx.api, ctx.onRefresh, releaseBtn);
    });
    foot.append(releaseBtn);
  }

  const canPay =
    (ctx.session.permissions || []).includes("sales.payment.receive") &&
    order.fulfillmentStatus !== "VOID" &&
    Number(order.unallocatedCents ?? order.totalCents) > 0;
  if (canPay) {
    const payBtn = node("a", "btn ghost board-detail-pay", "Take payment");
    payBtn.href = `/?payOrder=${encodeURIComponent(order.orderId)}`;
    payBtn.addEventListener("click", (e) => {
      // On the sales page: open the payment window here instead of reloading the page.
      if (typeof window.gtctOpenTakePayment !== "function") return;
      e.preventDefault();
      document.getElementById("board-detail-dialog")?.close();
      void window.gtctOpenTakePayment(order.orderId);
    });
    foot.append(payBtn);
  }
  // Status in Details: Mark collected / Ready (same rules as the card), and
  // "Pay + Collected" for unpaid takeaway / counter / car-hop orders.
  {
    const dispatch = order.dispatch || {};
    const perms = ctx.session.permissions || [];
    const handoff = isHandoffType(order);
    const service = isServiceType(order);
    const riderHolding = Boolean(order.deliveryBoyName) && !handoff;
    if (order.fulfillmentStatus !== "VOID" && dispatch.canMarkReady && perms.includes("sales.orders.dispatch") && !riderHolding) {
      const unpaid = Number(order.unallocatedCents ?? order.totalCents) > 0;
      if (handoff && unpaid && perms.includes("sales.payment.receive") && ["admin", "cashier"].includes(ctx.session.role)) {
        const pc = node("button", "btn primary board-detail-paycollect", "💰 Pay + Collected");
        pc.type = "button";
        pc.addEventListener("click", () => {
          void openPayCollect({
            order,
            api: ctx.api,
            onDone: async () => {
              document.getElementById("board-detail-dialog")?.close();
              await ctx.onRefresh();
            },
          });
        });
        foot.append(pc);
      }
      const label = handoff ? "Mark collected" : service ? "Served" : "Ready";
      const st = node("button", `btn ${handoff && unpaid ? "ghost" : "primary"} board-detail-status`, label);
      st.type = "button";
      st.addEventListener("click", async () => {
        const ok = await confirmNear(
          st,
          handoff ? `Confirm ${order.orderNumber} was handed to the customer?`
            : service ? `Confirm ${order.orderNumber} was served to the table?`
            : `Confirm all items packed for ${order.orderNumber}?`,
          { confirmLabel: label, cancelLabel: "Cancel" }
        );
        if (!ok) return;
        st.disabled = true;
        const result = await ctx.api(`/v1/order-monitor/${encodeURIComponent(order.orderId)}/ready`, "POST", {
          expectedRevision: dispatch.revision,
        });
        if (!result.ok) {
          window.alert(result.json?.error || "Could not update. Refresh and try again.");
          st.disabled = false;
          return;
        }
        const assignNow = !handoff && !service && (await askAssignAfterReady(order, ctx, st));
        document.getElementById("board-detail-dialog")?.close();
        await ctx.onRefresh();
        if (assignNow) openAssignAfterReady(order, ctx);
      });
      foot.append(st);
    }
  }
  // Credit bill with a customer → collect the credit (payment receipt).
  if (
    ["admin", "cashier"].includes(ctx.session.role) &&
    (ctx.session.permissions || []).includes("sales.payment.receive") &&
    order.fulfillmentStatus !== "VOID" &&
    Number(order.creditCents || 0) > 0 &&
    order.customerId
  ) {
    const rc = node("button", "btn ghost board-detail-receive", "💰 Receive credit");
    rc.type = "button";
    rc.addEventListener("click", () => {
      void openCreditReceipt({
        customerId: order.customerId,
        orderIds: [order.orderId],
        isAdmin: ctx.session.role === "admin",
        api: ctx.api,
        onDone: async () => {
          const dlg = document.getElementById("board-detail-dialog");
          if (dlg?._reload) await dlg._reload();
        },
      });
    });
    foot.append(rc);
  }
  // Edit payment: a payment is recorded (fully or partly) → admin/cashier can change the method.
  const recorded = Number(order.totalCents || 0) - Number(order.unallocatedCents ?? order.totalCents);
  if (
    ["admin", "cashier"].includes(ctx.session.role) &&
    (ctx.session.permissions || []).includes("sales.payment.receive") &&
    order.fulfillmentStatus !== "VOID" &&
    recorded > 0
  ) {
    const editBtn = node("button", "btn ghost board-detail-payedit", "✏️ Edit payment");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
      void openPaymentEdit({
        orderId: order.orderId,
        api: ctx.api,
        onDone: async () => {
          document.querySelector("dialog.board-detail-dialog[open], dialog[open].board-detail")?.close();
          await ctx.onRefresh();
        },
      });
    });
    foot.append(editBtn);
  }
  // Send the bill to the customer on WhatsApp (picture / PDF / text) — anyone who can see orders.
  if (order.fulfillmentStatus !== "VOID") {
    const sendBtn = node("button", "btn ghost send-bill-btn", "Send bill");
    sendBtn.type = "button";
    sendBtn.title = "Send the bill to the customer on WhatsApp";
    sendBtn.addEventListener("click", () => {
      void openSendBill(order.orderId, {
        fetchJson: async (path) => {
          const r = await ctx.api(path, "GET");
          return { ok: r.ok, status: r.status, json: r.json || {} };
        },
      });
    });
    foot.append(sendBtn);
  }
  // Reprint uses the existing print-job reprint (admin only, same rule as the print queue).
  if (ctx.session.role === "admin" && order.fulfillmentStatus !== "VOID") {
    appendReprintButton(foot, order, ctx);
  }
  // Void Bill (admin): unpaid, or paid with refund, until collected / delivered.
  if (canVoidOrder(order, ctx.session.role)) {
    const voidBtn = node("button", "btn ghost", "Void Bill");
    voidBtn.type = "button";
    voidBtn.addEventListener("click", () => {
      void openVoidBill({
        order,
        api: ctx.api,
        role: ctx.session.role,
        formatMoney: (c) => moneyLabel(order, c),
        decimals: Number(order.currencyDecimals ?? 3),
        onDone: async () => {
          document.querySelector("dialog.board-detail-dialog[open], dialog[open].board-detail")?.close();
          await ctx.onRefresh();
        },
      });
    });
    foot.append(voidBtn);
  }
}

const REPRINTABLE_JOB_STATUSES = new Set(["FAILED", "UNKNOWN", "NEEDS_REVIEW", "DISPATCHED", "CONFIRMED"]);

/** Latest original ticket per kind: the bill / receipt, and one kitchen ticket per station. */
function reprintChoices(jobs) {
  const latest = new Map();
  for (const job of jobs || []) {
    if (Number(job.is_reprint || 0) === 1) continue;
    let rider = false;
    try {
      rider = Boolean(JSON.parse(job.payload_snapshot || "{}").riderSlip);
    } catch {
      rider = false;
    }
    const key = `${job.job_type}|${job.job_type === "CASHIER" ? (rider ? "rider" : "") : job.station_id || ""}`;
    const prev = latest.get(key);
    if (!prev || String(job.created_at) >= String(prev.created_at)) latest.set(key, job);
  }
  const out = [];
  for (const job of latest.values()) {
    let payload = {};
    try {
      payload = JSON.parse(job.payload_snapshot || "{}");
    } catch {
      payload = {};
    }
    const station = String(payload.stationName || job.station_id || "").trim();
    const nice = station ? station.charAt(0).toUpperCase() + station.slice(1).toLowerCase() : "";
    const label =
      job.job_type === "CASHIER"
        ? payload.riderSlip
          ? "Rider copy"
          : payload.paymentConfirmed
          ? "Receipt (paid)"
          : "Bill"
        : `Kitchen · ${nice || "ticket"}`;
    out.push({ job, label, ok: REPRINTABLE_JOB_STATUSES.has(job.status) });
  }
  return out.sort((a, b) => (a.job.job_type === "CASHIER" ? -1 : 0) - (b.job.job_type === "CASHIER" ? -1 : 0));
}

function appendReprintButton(foot, order, ctx) {
  const wrap = node("div", "bd-reprint");
  const btn = node("button", "btn ghost bd-reprint-btn", "🖨 Reprint");
  btn.type = "button";
  const menu = node("div", "bd-reprint-menu");
  menu.hidden = true;
  wrap.append(menu, btn);
  foot.append(wrap);
  const closeMenu = () => {
    menu.hidden = true;
    document.removeEventListener("pointerdown", onOutside, true);
  };
  const onOutside = (e) => {
    if (!wrap.contains(e.target)) closeMenu();
  };
  btn.addEventListener("click", async () => {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    menu.replaceChildren(node("p", "bd-reprint-note", "Loading…"));
    menu.hidden = false;
    document.addEventListener("pointerdown", onOutside, true);
    const res = await ctx.api(`/v1/print-jobs?orderId=${encodeURIComponent(order.orderId)}`, "GET");
    if (!res.ok) {
      menu.replaceChildren(node("p", "bd-reprint-note", res.json?.error || "Could not load printed tickets."));
      return;
    }
    const choices = reprintChoices(res.json?.jobs);
    menu.replaceChildren();
    if (!choices.length) {
      menu.append(node("p", "bd-reprint-note", "Nothing has been printed for this order yet."));
      return;
    }
    for (const choice of choices) {
      const item = node("button", "bd-reprint-item", choice.label);
      item.type = "button";
      if (!choice.ok) {
        item.disabled = true;
        item.title = "Still printing — try again in a moment.";
        item.append(node("span", "bd-reprint-state", "printing…"));
      }
      item.addEventListener("click", async () => {
        item.disabled = true;
        const r = await ctx.api(
          `/v1/print-jobs/${encodeURIComponent(choice.job.job_id)}/reprint`,
          "POST",
          {}
        );
        closeMenu();
        flashFootNote(foot, r.ok ? `${choice.label} sent to the printer (marked REPRINT).` : r.json?.error || "Reprint was not started.", r.ok);
      });
      menu.append(item);
    }
  });
}

function flashFootNote(foot, text, ok) {
  foot.querySelector(".bd-flash")?.remove();
  const note = node("p", ok ? "bd-flash is-ok" : "bd-flash is-err", text);
  foot.prepend(note);
  setTimeout(() => note.remove(), 4000);
}

async function openBoardDetailModal(order, ctx, triggerBtn) {
  const dlg = ensureBoardDetailDialog();
  dlg._returnFocus = triggerBtn;
  fillDetailHead(dlg, order);
  const body = dlg.querySelector(".board-detail-body");
  const foot = dlg.querySelector(".board-detail-footer");
  body.replaceChildren(node("p", "board-detail-loading", "Loading order…"));
  foot.replaceChildren();
  if (typeof dlg.showModal === "function") dlg.showModal();
  else dlg.setAttribute("open", "");
  dlg.querySelector(".board-detail-close")?.focus();

  const load = async () => {
    body.replaceChildren(node("p", "board-detail-loading", "Loading order…"));
    foot.replaceChildren();
    try {
      const result = await ctx.api(
        `/v1/order-monitor/${encodeURIComponent(order.orderId)}`,
        "GET"
      );
      if (!result.ok) {
        const err = node("div", "board-detail-error");
        err.append(
          node("p", "", result.json?.error || "Could not load order details.")
        );
        const retry = node("button", "btn primary", "Retry");
        retry.type = "button";
        retry.addEventListener("click", () => void load());
        err.append(retry);
        body.replaceChildren(err);
        return;
      }
      const detail = result.json?.order || result.json || {};
      if (!Array.isArray(detail.lines)) {
        body.replaceChildren(
          node(
            "p",
            "board-detail-error",
            "Order detail response has no line items (lines[]). Cannot show full order."
          )
        );
        return;
      }
      renderBoardDetailLoaded(dlg, order, detail, ctx);
    } catch {
      const err = node("div", "board-detail-error");
      err.append(node("p", "", "Connection lost."));
      const retry = node("button", "btn primary", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => void load());
      err.append(retry);
      body.replaceChildren(err);
    }
  };
  // Reload this order in place (Details stays open), and refresh the list behind it.
  dlg._reload = async () => {
    await load();
    try {
      await ctx.onRefresh();
    } catch {
      /* list refresh is best effort */
    }
  };
  void load();
}

function ageMinutes(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

async function releaseRiderFromOrder(order, api, onRefresh, triggerBtn) {
  const who = order.deliveryBoyName || "the rider";
  const ok = await confirmNear(
    triggerBtn,
    `Release ${order.orderNumber} from ${who}? The order stays Ready for other riders.`,
    { confirmLabel: "Release", cancelLabel: "Cancel" }
  );
  if (!ok) return;
  triggerBtn.disabled = true;
  const result = await api(
    `/v1/delivery-review/${encodeURIComponent(order.orderId)}/release`,
    "POST",
    { action: "SHOP_RELEASE", note: "Shop released rider" }
  );
  if (!result.ok) {
    window.alert(result.json?.error || "Could not release rider.");
    triggerBtn.disabled = false;
    return;
  }
  await onRefresh();
}

/** Shop-side rider actions (cashier / admin) for a delivery order. */
function riderActionState(order, ctx) {
  const session = ctx.session || {};
  const canReview =
    ["admin", "cashier"].includes(session.role) &&
    (session.permissions || []).includes("sales.orders.view");
  const isDelivery = orderTypeKey(order) === "DELIVERY";
  const life = String(order.deliveryLifecycle?.status || "PENDING");
  const open = order.fulfillmentStatus !== "VOID" && life === "PENDING";
  const base = canReview && isDelivery && open;
  return {
    canAssign: base && !order.deliveryBoyName && Boolean(order.dispatch?.ready),
    canChange: base && Boolean(order.deliveryBoyName) && Boolean(order.dispatch?.canReleaseRider),
    canDeliver: base && Boolean(order.deliveryBoyName),
    canSlip: canReview && isDelivery && Boolean(order.deliveryBoyName) && order.fulfillmentStatus !== "VOID",
  };
}

function openAssignFor(order, ctx) {
  return openRiderAssign({
    order,
    boardOrders: ctx.boardOrders || [],
    api: ctx.api,
    onRefresh: ctx.onRefresh,
    formatMoney: moneyLabel,
    onRelease: order.deliveryBoyName
      ? async () => {
          const result = await ctx.api(
            `/v1/delivery-review/${encodeURIComponent(order.orderId)}/release`,
            "POST",
            { action: "SHOP_RELEASE", note: "Shop released rider" }
          );
          if (!result.ok) window.alert(result.json?.error || "Could not release rider.");
          await ctx.onRefresh();
        }
      : null,
  });
}

/** After Ready on a delivery order with no rider: ask "Assign a rider now?" — Yes opens Assign rider, No just closes. */
async function askAssignAfterReady(order, ctx, anchor) {
  const session = ctx.session || {};
  if (orderTypeKey(order) !== "DELIVERY" || order.deliveryBoyName) return false;
  if (!["admin", "cashier"].includes(session.role)) return false;
  if (!(session.permissions || []).includes("sales.orders.view")) return false;
  const yes = await confirmNear(anchor, `${order.orderNumber} is ready. Do you want to assign a rider?`, {
    confirmLabel: "Yes",
    cancelLabel: "No",
  });
  return yes;
}

function openAssignAfterReady(order, ctx) {
  const ready = { ...order, dispatch: { ...(order.dispatch || {}), ready: true } };
  void openAssignFor(ready, ctx);
}

async function markDeliveredByShop(order, ctx, btn) {
  // Mark delivered + how it was paid (rider cash / shop / bank / credit / multiple).
  await openDeliveredPayment({
    orders: [order],
    mode: "deliver",
    api: ctx.api,
    onDone: () => ctx.onRefresh(),
  });
}

async function printRiderCopy(order, ctx, btn) {
  btn.disabled = true;
  const result = await ctx.api(
    `/v1/delivery-review/${encodeURIComponent(order.orderId)}/rider-slip`,
    "POST",
    {}
  );
  btn.disabled = false;
  return result;
}

function appendActionsRow(article, order, ctx) {
  const { api, onRefresh } = ctx;
  const dispatch = order.dispatch || {};
  const row4 = node("div", "monitor-card-row monitor-card-actions");
  const canDispatch = (ctx.session.permissions || []).includes("sales.orders.dispatch");
  const canReview =
    ["admin", "cashier"].includes(ctx.session.role) &&
    (ctx.session.permissions || []).includes("sales.orders.view");
  const handoff = isHandoffType(order);
  const service = isServiceType(order);
  const rider = riderActionState(order, ctx);
  let actionBtn = null;
  if (rider.canDeliver) {
    // Rider has it: shop can mark delivered (rider app offline) or give it to another rider.
    const deliveredBtn = node("button", "btn primary monitor-ready oc-delivered", "Delivered");
    deliveredBtn.type = "button";
    deliveredBtn.title = "Rider delivered it (marked by shop)";
    deliveredBtn.addEventListener("click", () => {
      void markDeliveredByShop(order, ctx, deliveredBtn);
    });
    row4.append(deliveredBtn);
    if (rider.canChange) {
      const change = node("button", "btn ghost monitor-ready oc-change-rider", "Change");
      change.type = "button";
      change.title = "Change rider";
      change.addEventListener("click", () => {
        void openAssignFor(order, ctx);
      });
      row4.append(change);
    }
  } else if (
    order.fulfillmentStatus !== "VOID" &&
    dispatch.canReleaseRider &&
    canReview &&
    order.deliveryBoyName
  ) {
    actionBtn = node("button", "btn ghost monitor-ready monitor-release-rider", "Release rider");
    actionBtn.title = "Remove rider — order stays Ready for others";
    actionBtn.type = "button";
    actionBtn.addEventListener("click", () => {
      void releaseRiderFromOrder(order, api, onRefresh, actionBtn);
    });
  } else if (order.fulfillmentStatus !== "VOID" && dispatch.canMarkReady && canDispatch) {
    const riderHolding = Boolean(order.deliveryBoyName) && !handoff;
    const readyLabel = handoff ? "Collected" : service ? "Served" : riderHolding ? "Confirm packing" : "Ready";
    actionBtn = node("button", "btn primary monitor-ready", readyLabel);
    actionBtn.title = handoff
      ? "Mark collected"
      : service
        ? "Mark served to the table"
      : riderHolding
        ? "Rider already assigned — confirm packing again"
        : "Ready for delivery";
    actionBtn.type = "button";
    actionBtn.addEventListener("click", async () => {
      const ok = await confirmNear(
        actionBtn,
        handoff
          ? `Confirm ${order.orderNumber} was handed to the customer?`
          : service
            ? `Confirm ${order.orderNumber} was served to the table?`
          : riderHolding
            ? `${order.deliveryBoyName} already accepted ${order.orderNumber}. Confirm packing is still complete?`
            : `Confirm all items packed for ${order.orderNumber}?`,
        {
          confirmLabel: readyLabel,
          cancelLabel: "Cancel",
        }
      );
      if (!ok) return;
      actionBtn.disabled = true;
      const result = await api(
        `/v1/order-monitor/${encodeURIComponent(order.orderId)}/ready`,
        "POST",
        { expectedRevision: dispatch.revision }
      );
      if (!result.ok) {
        window.alert(result.json.error || "Could not confirm. Refresh and review.");
        await onRefresh();
        return;
      }
      const assignNow = !handoff && !service && !riderHolding && (await askAssignAfterReady(order, ctx, actionBtn));
      await onRefresh();
      if (assignNow) openAssignAfterReady(order, ctx);
    });
  } else if (order.fulfillmentStatus !== "VOID" && dispatch.canUnmarkReady && canDispatch) {
    const riderHolding = Boolean(order.deliveryBoyName) && !handoff;
    actionBtn = node("button", "btn ghost monitor-ready monitor-unready", "To pending");
    actionBtn.title = riderHolding
      ? "Back to pending — releases the rider"
      : "Back to pending";
    actionBtn.type = "button";
    actionBtn.addEventListener("click", async () => {
      const ok = await confirmNear(
        actionBtn,
        handoff
          ? `Move ${order.orderNumber} back to Pending (not collected yet)?`
          : service
            ? `Move ${order.orderNumber} back to Pending (not served yet)?`
          : riderHolding
            ? `Move ${order.orderNumber} back to Pending? This releases ${order.deliveryBoyName} from the order.`
            : `Move ${order.orderNumber} back to Pending?`,
        { confirmLabel: "Move back", cancelLabel: "Cancel" }
      );
      if (!ok) return;
      actionBtn.disabled = true;
      const result = await api(
        `/v1/order-monitor/${encodeURIComponent(order.orderId)}/unready`,
        "POST",
        { expectedRevision: dispatch.revision }
      );
      if (!result.ok)
        window.alert(result.json.error || "Could not update status. Refresh and review.");
      await onRefresh();
    });
  }
  if (actionBtn) row4.append(actionBtn);
  if (rider.canAssign) {
    const assign = node("button", "btn primary monitor-ready oc-assign", "🛵 Assign");
    assign.type = "button";
    assign.title = "Give this order to a rider";
    assign.addEventListener("click", () => {
      void openAssignFor(order, ctx);
    });
    row4.append(assign);
  }
  if (!row4.childElementCount) row4.append(node("span", "monitor-footer-spacer", ""));

  const detailsBtn = node("button", "btn ghost monitor-detail-trigger", "Details");
  detailsBtn.type = "button";
  detailsBtn.addEventListener("click", () => {
    openBoardDetailModal(order, ctx, detailsBtn);
  });
  row4.append(detailsBtn);
  article.append(row4);
  // Double-click anywhere on the card (not on a button/link) opens Details.
  article.addEventListener("dblclick", (ev) => {
    if (ev.target.closest("button, a, input, select, textarea")) return;
    window.getSelection?.()?.removeAllRanges();
    openBoardDetailModal(order, ctx, detailsBtn);
  });
}

function deliveryAddressPlain(order) {
  return [
    order.blockNumber && `Block ${order.blockNumber}`,
    order.roadNumber && `Road ${order.roadNumber}`,
    order.buildingNumber && `Building ${order.buildingNumber}`,
    order.addressNote && String(order.addressNote),
  ]
    .filter(Boolean)
    .join(" · ");
}

const TYPE_CHIP = {
  DELIVERY: "type-delivery",
  TAKEAWAY: "type-takeaway",
  COUNTER: "type-counter",
  TABLE: "type-table",
  CAR_HOP: "type-carhop",
};

function typeLabel(order) {
  const raw = String(order.orderTypeName || "").trim();
  if (raw && raw.toUpperCase() !== orderTypeKey(order)) return raw;
  const key = orderTypeKey(order);
  if (key === "TABLE") return "Dine in";
  if (key === "CAR_HOP") return "Car hop";
  const text = titleCase(key).toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Clock time instead of "47 h ago": "12:20" today, "Tue 12:20" this week, else "12 Nov 12:20". */
function clockLabel(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return time;
  const days = (now.getTime() - d.getTime()) / 86400000;
  if (days < 6.5) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}

function cardChip(text, cls) {
  return node("span", `oc-chip ${cls || ""}`, text);
}

function paymentChip(order) {
  const riderPay = order.deliveryPaymentReport || {};
  const credit = order.shopCreditAuthorization?.state === "APPROVED" || riderPay.shopAuthorized;
  const payment = String(order.paymentStatus || "UNPAID").toUpperCase();
  if (payment === "PAID") {
    const ways = paidWays(order);
    return cardChip(ways.length ? `Paid · ${ways.join(" + ")}` : "Paid", "is-paid");
  }
  if (credit || payment === "CREDIT") return cardChip("Credit", "is-credit");
  if (settledInParts(order)) return cardChip(paidWays(order).join(" + "), "is-credit");
  if (payment === "PARTIAL") return cardChip("Partial", "is-unpaid");
  return cardChip("Unpaid", "is-unpaid");
}

/** Status chip text + card state (edge colour): pending | ready | done | void. */
function cardStatus(order, lane) {
  if (order.fulfillmentStatus === "VOID") return { text: "Void", state: "void" };
  const type = orderTypeKey(order);
  const prep = order.preparation?.stage || "NEW";
  const preparing = ["PREPARING", "ACCEPTED"].includes(prep);
  if (lane === "delivered") {
    if (type === "DELIVERY") return { text: "Delivered", state: "done" };
    if (HANDOFF_TYPES.has(type)) return { text: "Collected", state: "done" };
    return { text: "Completed", state: "done" };
  }
  if (lane === "out") return { text: "Out for delivery", state: "ready" };
  if (lane === "ready") {
    // Claimed but packing no longer confirmed — do not look like a fresh Ready pool order.
    if (type === "DELIVERY" && order.deliveryBoyName && !order.dispatch?.ready) {
      return { text: "Packing recheck", state: "ready" };
    }
    if (type === "TABLE" && order.dispatch?.ready) return { text: "Served · unpaid", state: "ready" };
    return { text: "Ready", state: "ready" };
  }
  return { text: preparing ? "Preparing" : "Pending", state: "pending" };
}

/** One card layout for every order type (token · type · time / invoice / customer / address / amount / actions). */
function renderUnifiedCard(order, ctx) {
  const type = orderTypeKey(order);
  const isDelivery = type === "DELIVERY";
  const lane = boardLane(order);
  const status = cardStatus(order, lane);
  const article = node(
    "article",
    `monitor-order monitor-order--compact oc-card oc-${status.state}${isDelivery ? " monitor-order--delivery" : ""}`
  );
  const body = node("div", "oc-body");

  // Line 1 — big token, type chip, clock time
  const head = node("div", "oc-head");
  const hasToken =
    Number.isFinite(Number(order.tokenNumber)) && order.tokenNumber != null && String(order.tokenNumber) !== "";
  const token = node("h2", "oc-token", hasToken ? String(order.tokenNumber).padStart(3, "0") : "—");
  token.title = hasToken ? `Token ${String(order.tokenNumber).padStart(3, "0")}` : "No token";
  head.append(token);
  head.append(node("span", `oc-type ${TYPE_CHIP[type] || "type-other"}`, typeLabel(order)));
  const mins = ageMinutes(order.createdAt);
  const late = isDelivery && lane === "pending" && mins != null && mins > DELIVERY_LATE_AFTER_MINUTES;
  const time = node("span", late ? "oc-time is-late" : "oc-time", clockLabel(order.createdAt) || " ");
  if (order.createdAt) time.title = new Date(order.createdAt).toLocaleString();
  if (late) time.append(node("span", "monitor-late-label", "late"));
  head.append(time);
  body.append(head);

  // Line 2 — invoice (+ table / car)
  const ref = [order.orderNumber || ""];
  if (type === "TABLE" && order.tableNumber) ref.push(`Table ${order.tableNumber}`);
  if (type === "CAR_HOP" && order.vehicleNumber) ref.push(`Car ${order.vehicleNumber}`);
  if (type === "CAR_HOP" && order.parkingLocation) ref.push(String(order.parkingLocation));
  body.append(node("div", "oc-ref", ref.filter(Boolean).join(" · ") || " "));

  // Customer — C-number, name, phone
  const name = String(order.customerName || "").trim();
  const phone = String(order.customerPhone || "").trim();
  if (order.customerCode || name || phone) {
    const cust = node("div", "oc-cust");
    if (order.customerCode) cust.append(node("span", "oc-code", order.customerCode));
    if (name) cust.append(node("span", "oc-name", name));
    if (phone) {
      if (name) cust.append(node("span", "oc-sep", "·"));
      const tel = node("a", "oc-phone", phone);
      tel.href = `tel:${phone.replace(/[^\d+]/g, "")}`;
      cust.append(tel);
    }
    body.append(cust);
  }

  // Delivery — address (one line) and rider
  if (isDelivery) {
    const addrText = deliveryAddressPlain(order);
    if (addrText) {
      const addr = node("div", "oc-line oc-addr");
      addr.append(node("i", "oc-ico", "📍"));
      addr.append(node("span", "oc-ellipsis", addrText));
      addr.title = addrText;
      body.append(addr);
    }
    if (order.deliveryBoyName) {
      const rider = node("div", "oc-line oc-rider");
      rider.append(node("i", "oc-ico", "🛵"));
      rider.append(node("span", "oc-ellipsis", `Rider: ${order.deliveryBoyName}`));
      body.append(rider);
      // Tags on their own line so the rider's name is never cut off.
      if (order.deliveryAssignedByShop || order.deliveryDeliveredByShop) {
        const tags = node("div", "oc-line oc-rider-tags");
        if (order.deliveryAssignedByShop) tags.append(node("span", "oc-by-shop", "Assigned by shop"));
        if (order.deliveryDeliveredByShop) tags.append(node("span", "oc-by-shop", "Delivered · by shop"));
        body.append(tags);
      }
    }
  }

  // Order note (delivery note / instruction) — one line, full text on hover / in Details.
  const orderNote = String(order.orderNote || "").trim();
  if (orderNote) {
    const noteLine = node("div", "oc-line oc-note");
    noteLine.append(node("i", "oc-ico", "📝"));
    noteLine.append(node("span", "oc-ellipsis", orderNote));
    noteLine.title = orderNote;
    body.append(noteLine);
  }

  // Amount — payment chip, status chip, alerts
  const money = node("div", "oc-money");
  money.append(node("strong", "oc-amount", formatApiTotal(order)));
  if (order.fulfillmentStatus !== "VOID") money.append(paymentChip(order));
  money.append(cardChip(status.text, `is-${status.state}`));
  const life = order.deliveryLifecycle || {};
  const review = order.deliverySplitReview;
  if (review && (review.shopPaid?.state === "PENDING" || review.credit?.state === "PENDING")) {
    money.append(cardChip("Needs approval", "is-alert"));
  } else if (review?.credit?.state === "REJECTED") {
    money.append(cardChip("Credit rejected", "is-alert"));
  }
  if (order.deliveryReleaseRequest) money.append(cardChip("Release request", "is-alert"));
  if (life.status === "CANCEL_REQUESTED") money.append(cardChip("Cancel requested", "is-alert"));
  else if (life.status === "CANCELLED") money.append(cardChip("Cancelled", "is-alert"));
  body.append(money);

  article.append(body);
  appendActionsRow(article, order, ctx);
  return article;
}

/**
 * Delivery boy asked (from the Delivery App) to give an accepted order back.
 * Allow: the order is offered to all delivery boys again. Refuse: it stays with him.
 */
function appendReleaseRequestPanel(detailBody, order, ctx) {
  const { api, onRefresh } = ctx;
  const rr = order.deliveryReleaseRequest;
  const who = rr.riderName || order.deliveryBoyName || "Delivery boy";
  const box = node("div", "monitor-split-review monitor-release-request");
  box.append(node("h3", "monitor-split-title", "Delivery boy wants to release this order"));
  box.append(
    node(
      "p",
      "monitor-meta",
      `${who} accepted ${order.orderNumber} and asks to give it back.` +
        (rr.reason ? ` Reason: ${rr.reason}` : "")
    )
  );
  const actions = node("div", "monitor-split-actions");
  const send = async (btn, decision, question) => {
    const ok = await confirmNear(btn, question, { confirmLabel: "Confirm", cancelLabel: "Cancel" });
    if (!ok) return;
    btn.disabled = true;
    const res = await api(
      `/v1/delivery-review/${encodeURIComponent(order.orderId)}/release`,
      "POST",
      { requestId: rr.requestId, decision }
    );
    if (!res.ok) {
      alert(res.json?.error || "Could not save.");
      btn.disabled = false;
      return;
    }
    await onRefresh();
  };
  const allow = node("button", "btn primary", "Allow release");
  allow.type = "button";
  allow.addEventListener("click", () =>
    send(allow, "ALLOW", `Release ${order.orderNumber} from ${who}? It will show as a new order to all delivery boys.`)
  );
  const refuse = node("button", "btn ghost", "Refuse");
  refuse.type = "button";
  refuse.addEventListener("click", () =>
    send(refuse, "REFUSE", `Refuse? ${order.orderNumber} stays with ${who}.`)
  );
  actions.append(allow, refuse);
  box.append(actions);
  detailBody.append(box);
}

/**
 * Rider "multiple payment": the cashier confirms the part paid at the shop,
 * approves or rejects the credit part; the cash part stays with the rider until
 * Cash handover / Rider settlement.
 */
function appendSplitReviewPanel(detailBody, order, ctx) {
  const { api, onRefresh } = ctx;
  const r = order.deliverySplitReview;
  const money = (cents) => moneyLabel(order, cents);
  const box = node("div", "monitor-split-review");
  const who = order.deliveryBoyName || "Delivery boy";
  const title =
    r.kind === "SHOP_PAID"
      ? "Delivery boy says: paid at shop"
      : r.kind === "CREDIT"
        ? "Delivery boy asks: customer credit"
        : "Multiple payment from delivery boy";
  box.append(node("h3", "monitor-split-title", title));
  box.append(
    node(
      "p",
      "monitor-meta",
      r.kind === "MULTI"
        ? `${who} reported: cash ${money(r.cash.requiredCents)} · shop paid ${money(
            r.shopPaid.requiredCents
          )} · credit ${money(r.credit.requiredCents)} (total ${money(r.totalCents)})`
        : `${who} reported the whole bill (${money(r.totalCents)}) as ${
            r.kind === "SHOP_PAID" ? "paid at the shop. Confirm only if the shop really received it." : "credit. Approve only if this customer may pay later."
          }`
    )
  );
  const submission = (tag) =>
    `split-${tag}-${order.orderId}-v${r.reportVersion}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 78);
  const post = async (btn, body) => {
    btn.disabled = true;
    const res = await api(
      `/v1/delivery-review/${encodeURIComponent(order.orderId)}/split`,
      "POST",
      // Confirming rider shop-paid / credit must not queue a cashier print.
      { reportVersion: r.reportVersion, printCashier: false, ...body }
    );
    if (!res.ok) {
      alert(res.json?.error || "Could not save.");
      btn.disabled = false;
      return;
    }
    await onRefresh();
  };
  const row = (label, amount, stateText, stateClass) => {
    const el = node("div", "monitor-split-row");
    const left = node("div", "monitor-split-part");
    left.append(node("strong", "", label), node("span", "monitor-split-amount", money(amount)));
    el.append(left, node("span", `monitor-split-state ${stateClass}`, stateText));
    box.append(el);
    return el;
  };

  // Cash: rider's account.
  if (r.cash.state !== "NONE") {
    row(
      "Cash (delivery boy)",
      r.cash.requiredCents,
      r.cash.state === "HANDED_OVER" ? "Handed over ✓" : "With delivery boy — take it in Cash handover",
      r.cash.state === "HANDED_OVER" ? "is-done" : "is-wait"
    );
  }

  // Shop paid: cashier confirms (cash or bank) unless already recorded.
  if (r.shopPaid.state !== "NONE") {
    const el = row(
      "Paid at shop",
      r.shopPaid.requiredCents,
      r.shopPaid.state === "CONFIRMED" ? "Confirmed ✓" : `To confirm: ${money(r.shopPaid.dueCents)}`,
      r.shopPaid.state === "CONFIRMED" ? "is-done" : "is-todo"
    );
    if (r.shopPaid.state === "PENDING" && r.shopPaid.alreadySettled) {
      // Bill already paid at the counter (any way): just confirm the rider's report.
      const w = r.shopPaid.paidWith || {};
      const parts = [["Cash", w.cashCents], ["Bank", w.bankCents], ["Credit", w.creditCents], ["Advance", w.advanceCents]]
        .filter(([, c]) => Number(c || 0) > 0).map(([k, c]) => `${k} ${money(c)}`).join(" + ");
      el.querySelector(".monitor-split-state").textContent = "Already paid — confirm";
      const actions = node("div", "monitor-split-actions");
      actions.append(node("p", "monitor-meta", `Shop already has this bill paid${parts ? `: ${parts}` : ""}.`));
      const ok = node("button", "btn primary", "Confirm");
      ok.type = "button";
      ok.addEventListener("click", () => post(ok, { action: "ACK_SHOP_PAID" }));
      actions.append(ok);
      el.after(actions);
    } else if (r.shopPaid.state === "PENDING" && r.kind === "SHOP_PAID") {
      // Not paid yet: take the payment (cash, bank, credit or split); paying confirms the report.
      const actions = node("div", "monitor-split-actions");
      const pay = node("a", "btn primary", "Take payment");
      pay.href = `/?payOrder=${encodeURIComponent(order.orderId)}`;
      pay.addEventListener("click", (e) => {
        if (typeof window.gtctOpenTakePayment !== "function") return;
        e.preventDefault();
        document.getElementById("board-detail-dialog")?.close();
        void window.gtctOpenTakePayment(order.orderId);
      });
      actions.append(node("p", "monitor-meta", "Taking the payment confirms the rider's report."), pay);
      el.after(actions);
    } else if (r.shopPaid.state === "PENDING") {
      const actions = node("div", "monitor-split-actions");
      const cash = node("button", "btn primary", "Confirm · Cash");
      cash.type = "button";
      cash.addEventListener("click", async () => {
        const ok = await confirmNear(cash, `Record ${money(r.shopPaid.dueCents)} paid in cash at the shop for ${order.orderNumber}?`, {
          confirmLabel: "Confirm",
          cancelLabel: "Cancel",
        });
        if (ok) await post(cash, { action: "CONFIRM_SHOP_PAID", tender: "CASH", submissionId: submission("shopcash") });
      });
      const bankSel = node("select", "monitor-split-bank");
      bankSel.append(new Option("Bank account…", ""));
      const bank = node("button", "btn ghost", "Confirm · Bank");
      bank.type = "button";
      bank.disabled = true;
      bankSel.addEventListener("change", () => {
        bank.disabled = !bankSel.value;
      });
      api("/v1/bank-accounts", "GET").then((res) => {
        for (const a of res.ok ? res.json?.accounts || [] : []) {
          if (a.accountType === "OPERATIONAL" && a.isActive) {
            bankSel.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
          }
        }
      });
      bank.addEventListener("click", async () => {
        if (!bankSel.value) return;
        const ok = await confirmNear(bank, `Record ${money(r.shopPaid.dueCents)} paid by bank for ${order.orderNumber}?`, {
          confirmLabel: "Confirm",
          cancelLabel: "Cancel",
        });
        if (ok) {
          await post(bank, {
            action: "CONFIRM_SHOP_PAID",
            tender: "BANK",
            bankAccountId: bankSel.value,
            submissionId: submission("shopbank"),
          });
        }
      });
      actions.append(cash, bankSel, bank);
      el.after(actions);
    }
  }

  // Credit: shop approves (customer pays later) or rejects (rider must correct).
  if (r.credit.state !== "NONE") {
    const text =
      r.credit.state === "APPROVED"
        ? "Approved ✓"
        : r.credit.state === "REJECTED"
          ? `Rejected — waiting for delivery boy${r.credit.rejectNote ? ` (${r.credit.rejectNote})` : ""}`
          : "Needs approval";
    const el = row(
      "Credit (customer pays later)",
      r.credit.requiredCents,
      text,
      r.credit.state === "APPROVED" ? "is-done" : r.credit.state === "REJECTED" ? "is-bad" : "is-todo"
    );
    if (r.credit.state === "PENDING" || r.credit.state === "REJECTED") {
      const actions = node("div", "monitor-split-actions");
      const approve = node("button", "btn primary", "Approve credit");
      approve.type = "button";
      approve.addEventListener("click", async () => {
        const who = order.customerName ? ` to ${order.customerName}` : "";
        const ok = await confirmNear(approve, `Give ${money(r.credit.dueCents)} credit${who} for ${order.orderNumber}?`, {
          confirmLabel: "Approve",
          cancelLabel: "Cancel",
        });
        if (ok) await post(approve, { action: "APPROVE_CREDIT", submissionId: submission("credit") });
      });
      actions.append(approve);
      if (r.credit.state === "PENDING") {
        const reject = node("button", "btn ghost danger", "Reject credit");
        reject.type = "button";
        reject.addEventListener("click", async () => {
          const note = prompt(`Why is credit refused for ${order.orderNumber}? (the delivery boy sees this)`);
          if (note === null) return;
          if (note.trim().length < 3) {
            alert("Enter a short reason (at least 3 characters).");
            return;
          }
          await post(reject, { action: "REJECT_CREDIT", note: note.trim() });
        });
        actions.append(reject);
      }
      el.after(actions);
    }
    if (!r.hasOrderCustomer && r.credit.state !== "APPROVED") {
      box.append(node("p", "monitor-meta", "Add the customer to this order before approving credit."));
    }
  }
  box.append(
    node(
      "p",
      `monitor-split-summary ${r.complete ? "is-done" : ""}`,
      r.complete
        ? r.kind === "MULTI" ? "All parts settled ✓" : "Settled ✓"
        : r.shopActionsDone
          ? "Shop part done — cash still with delivery boy"
          : "Waiting for shop review"
    )
  );
  detailBody.append(box);
}

function appendDetailBody(detailBody, order, ctx) {
  const { session, api, onRefresh } = ctx;
  const life = order.deliveryLifecycle || {};
  const riderPay = order.deliveryPaymentReport || {};
  if (
    order.fulfillmentBehavior !== "DELIVERY" ||
    !(session.permissions || []).includes("sales.orders.view") ||
    !["admin", "cashier"].includes(session.role)
  ) {
    return;
  }
  if (order.deliveryReleaseRequest) appendReleaseRequestPanel(detailBody, order, ctx);
  if (life.status === "CANCEL_REQUESTED" && life.reason) {
    detailBody.append(node("p", "monitor-meta", `Cancellation reason: ${life.reason}`));
  }
  if (life.status === "CANCEL_REQUESTED") {
    const actions = node("div", "monitor-review-actions");
    for (const [action, caption] of [
      ["APPROVE_CANCEL", "Approve delivery cancellation"],
      ["REJECT_CANCEL", "Reject cancellation request"],
    ]) {
      const btn = node("button", "btn ghost", caption);
      btn.type = "button";
      btn.addEventListener("click", async () => {
        const ok = await confirmNear(
          btn,
          `${caption} for ${order.orderNumber}? Invoice is NOT voided/refunded.`,
          { confirmLabel: "Confirm", cancelLabel: "Cancel" }
        );
        if (!ok) return;
        btn.disabled = true;
        const res = await api(
          `/v1/delivery-review/${encodeURIComponent(order.orderId)}/cancellation`,
          "POST",
          { action, expectedVersion: life.version }
        );
        if (!res.ok) alert(res.json.error || "Review failed.");
        await onRefresh();
      });
      actions.append(btn);
    }
    detailBody.append(actions);
  }
  const p = riderPay;
  const reviewPanel = Boolean(order.deliverySplitReview);
  if (reviewPanel) appendSplitReviewPanel(detailBody, order, ctx);
  if (p.status === "SHOP_PAID_REPORTED" && !reviewPanel) {
    const info = node("div", "monitor-review-actions");
    info.append(
      node(
        "p",
        "monitor-meta",
        "Delivery Boy reports paid at shop. Verify against actual cashier settlement; do not approve a second payment."
      )
    );
    const link = node("a", "btn ghost", "Open Orders to record/check payment");
    link.href = "/orders.html?view=list";
    info.append(link);
    detailBody.append(info);
  }
  const alreadyShopApproved =
    p.shopAuthorized || order.shopCreditAuthorization?.state === "APPROVED";
  if (alreadyShopApproved && String(order.paymentStatus || "").toUpperCase() !== "PAID") {
    const info = node("div", "monitor-review-actions");
    info.append(
      node(
        "p",
        "monitor-meta",
        `Customer credit approved by ${p.reviewedBy || order.shopCreditAuthorization?.approved_by || "the shop"}. The rider can see it.`
      )
    );
    const revoke = node("button", "btn ghost", "Revoke credit");
    revoke.type = "button";
    revoke.addEventListener("click", async () => {
      const note = prompt(`Reason to revoke credit authorization for ${order.orderNumber}?`);
      if (note === null) return;
      if (note.trim().length < 3) {
        alert("Enter a reason (at least 3 characters).");
        return;
      }
      if (
        !confirm(
          `Revoke shop credit authorization for ${order.orderNumber}? No finance entry is reversed.`
        )
      )
        return;
      revoke.disabled = true;
      const res = await api(
        `/v1/delivery-review/${encodeURIComponent(order.orderId)}/shop-credit`,
        "POST",
        {
          action: "REVOKE",
          expectedVersion: Number(
            order.shopCreditAuthorization?.version || p.shopCreditVersion || 0
          ),
          note: note.trim(),
        }
      );
      if (!res.ok) alert(res.json.error || "Could not revoke.");
      await onRefresh();
    });
    info.append(revoke);
    detailBody.append(info);
  } else if (
    !reviewPanel &&
    order.paymentStatus !== "PAID" &&
    !["CANCELLED", "CANCEL_REQUESTED"].includes(life.status)
  ) {
    const link = node("a", "btn ghost", "Open Orders · Cash / Bank / Credit");
    link.href = "/orders.html?view=list";
    detailBody.append(link);
  }
  if (p.status === "CREDIT_REPORTED" && !reviewPanel) {
    const info = node("div", "monitor-review-actions");
    info.append(
      node(
        "p",
        "monitor-meta",
        "Rider requests customer credit. Check with the shop, then record the correct Cash / Bank / Credit allocation in Orders. No separate credit approval is required."
      )
    );
    const link = node("a", "btn ghost", "Open Orders · Record verified payment");
    link.href = "/orders.html?view=list";
    info.append(link);
    detailBody.append(info);
  }
}

/**
 * @param {object} order
 * @param {{ session: object, expandedOrderIds: Set, api: Function, onRefresh: Function }} ctx
 */
export function renderOrderCard(order, ctx) {
  return renderUnifiedCard(order, ctx);
}

/** Delivered / Collected sections the staff opened (kept open across refreshes). */
const OPEN_DONE_LANES = new Set();

function typeHeading(type) {
  if (type === "TABLE") return "Dine in";
  if (type === "CAR_HOP") return "Car-Hop";
  const text = titleCase(type).toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function laneHeading(label, count) {
  const h = node("h3", "monitor-lane-heading");
  h.append(document.createTextNode(`${label} `));
  const badge = node("span", "monitor-lane-count", String(count));
  badge.setAttribute("aria-label", `${count} orders`);
  h.append(badge);
  return h;
}

/** Stable board signature so silent polls do not rebuild the DOM (avoids blink). */
export function boardFingerprint(orders) {
  try {
    return JSON.stringify(
      (orders || []).map((o) => [
        o.orderId || o.order_id || "",
        o.status || "",
        o.tokenNumber ?? o.token_number ?? "",
        o.paymentStatus || o.payment_status || "",
        o.dispatch?.ready ?? o.readyForDelivery ?? false,
        o.deliveryLifecycle?.status || "",
        o.releaseRequest?.status || "",
        o.releaseRequest?.requestId || "",
        o.updatedAt || o.updated_at || "",
        Number(o.totalCents ?? o.total_cents ?? 0),
        o.driverUserId || o.driver_user_id || "",
        o.deliveryRiderUserId || "",
        o.deliveryBoyName || "",
        o.deliveryLifecycle?.version ?? "",
      ])
    );
  } catch {
    return String(Date.now());
  }
}

/**
 * @param {HTMLElement} host
 * @param {object[]} orders
 * @param {{ session: object, expandedOrderIds: Set, api: Function, onRefresh: Function }} ctx
 */
/** "All orders": one list, newest business day first, then highest token first. */
function compareAllOrders(a, b) {
  const dayA = String(a.businessDate || a.createdAt || "").slice(0, 10);
  const dayB = String(b.businessDate || b.createdAt || "").slice(0, 10);
  if (dayA !== dayB) return dayB.localeCompare(dayA);
  return compareOrders(a, b);
}

export function renderBoard(host, orders, ctx) {
  // Assign rider window offers the other ready orders on screen ("also give").
  if (ctx) ctx.boardOrders = orders || [];
  const sortMode = ctx?.sortMode === "block-road" ? "block-road" : "token";
  // When searching, always open Delivered / Collected so matches are visible.
  const expandDoneLanes = Boolean(ctx?.expandDoneLanes);
  const flatAll = Boolean(ctx?.flatAll);
  const nextFp = `${boardFingerprint(orders)}|${sortMode}|${expandDoneLanes ? "1" : "0"}|${flatAll ? "all" : "lanes"}`;
  if (host.dataset.boardFp === nextFp && host.childElementCount > 0) {
    return false;
  }
  host.dataset.boardFp = nextFp;
  host.replaceChildren();
  if (flatAll) {
    // All orders: every order one after another, latest token first (no type/status groups).
    if (!(orders || []).length) {
      host.append(node("p", "monitor-empty", "No orders for this filter."));
      return true;
    }
    const section = node("section", "monitor-type-section");
    section.append(node("h2", "monitor-type-heading", `All orders · ${orders.length}`));
    const grid = node("div", "monitor-lane-grid monitor-lane-grid--uniform");
    for (const order of [...orders].sort(compareAllOrders)) grid.append(renderOrderCard(order, ctx));
    section.append(grid);
    host.append(section);
    return true;
  }
  const byType = new Map();
  for (const order of orders || []) {
    const type = orderTypeKey(order);
    if (!byType.has(type)) {
      byType.set(type, { ready: [], pending: [], out: [], delivered: [] });
    }
    byType.get(type)[boardLane(order)].push(order);
  }
  const types = [...byType.keys()].sort((a, b) => {
    const ia = TYPE_ORDER.indexOf(a);
    const ib = TYPE_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  if (!types.length) {
    host.append(node("p", "monitor-empty", "No orders for this filter."));
    return true;
  }
  for (const type of types) {
    const buckets = byType.get(type);
    const typeCount = LANE_ORDER.reduce((n, lane) => n + buckets[lane.key].length, 0);
    const section = node("section", "monitor-type-section");
    section.append(node("h2", "monitor-type-heading", `${typeHeading(type)} · ${typeCount}`));
    // Delivery + block/road sort: use route order inside each lane.
    // All other types (and Delivery by token): latest token first.
    const laneSort =
      type === "DELIVERY" && sortMode === "block-road" ? "block-road" : "token";
    for (const lane of LANE_ORDER) {
      const rows = buckets[lane.key];
      if (!rows.length) continue;
      const label = type === "DELIVERY" ? lane.deliveryLabel : lane.otherLabel;
      const isDone = lane.key === "delivered";
      const laneEl = node(
        "div",
        `monitor-lane monitor-lane-${lane.key}${isDone ? " monitor-lane--done" : ""}`
      );
      if (isDone) {
        const wrap = node("details", "monitor-lane-collapse");
        // Starts closed; stays open across refreshes once staff open it (per type).
        if (expandDoneLanes || OPEN_DONE_LANES.has(type)) wrap.open = true;
        const sum = node("summary", "monitor-lane-collapse-summary");
        const syncLabel = () => {
          sum.replaceChildren(
            document.createTextNode(`${label} `),
            node("span", "monitor-lane-count", String(rows.length)),
            node("span", "monitor-lane-toggle", wrap.open ? "Hide" : "Show")
          );
        };
        syncLabel();
        wrap.addEventListener("toggle", () => {
          if (wrap.open) OPEN_DONE_LANES.add(type);
          else OPEN_DONE_LANES.delete(type);
          syncLabel();
        });
        wrap.append(sum);
        const grid = node("div", "monitor-lane-grid");
        appendSortedCards(grid, rows, ctx, laneSort);
        wrap.append(grid);
        laneEl.append(wrap);
      } else {
        laneEl.append(laneHeading(label, rows.length));
        const grid = node("div", "monitor-lane-grid");
        appendSortedCards(grid, rows, ctx, laneSort);
        laneEl.append(grid);
      }
      section.append(laneEl);
    }
    host.append(section);
  }
  return true;
}

/** Open the full order Details from anywhere (Find order search). */
export function openOrderDetails(order, ctx, trigger = null) {
  return openBoardDetailModal(order, ctx, trigger);
}
