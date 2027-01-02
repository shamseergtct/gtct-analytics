import { askPrint } from "./printAsk.js?v=2";
import { createMoneyFormatter } from "/money.js";
import { registerPwa } from "./pwa.js";
import { renderBoard } from "./orderBoard.js?v=sb4";
import { openPaymentEdit } from "./paymentEdit.js?v=mu2";
import { openQuickAdd } from "./quickAdd.js?v=pr1";
import { openDiscount } from "./discount.js?v=2";
import { openSendBill } from "./billShare.js?v=3";
registerPwa();

const VIEW_KEY = "gtct.orders.view";
const state = {
  role: null,
  staff: false,
  permissions: [],
  fullName: "",
  page: 1,
  boardPage: 1,
  view: "list",
  behavior: "",
  orderTypeId: "",
  addressLabel: "",
  /** Delivery only: "token" | "block-road" */
  deliverySort: "token",
  /** "shift" | "day" | "range" — default active shift */
  period: "shift",
  register: null,
  boardBusy: false,
  expandedOrderIds: new Set(),
  activeShift: null,
  money: createMoneyFormatter({ currencyLabel: "", currencyDecimals: 2 }),
  /** Board status filter: "" | pending | ready | out | done */
  lane: "",
  hideDone: readHideDone(),
  /** Type tab counts { all, byType, byBehavior } */
  tabCounts: null,
};

function readHideDone() {
  try {
    return localStorage.getItem("gtct.orders.hideDone") === "1";
  } catch {
    return false;
  }
}

function tokenFilterValue() {
  return String(document.getElementById("order-token")?.value || "").replace(/\D/g, "");
}

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const timeoutMs = Number(options.timeoutMs || 12000);
  const { timeoutMs: _ignored, signal: outerSignal, ...fetchOpts } = options;
  const ac = new AbortController();
  const timer = window.setTimeout(() => ac.abort(), timeoutMs);
  if (outerSignal) {
    if (outerSignal.aborted) ac.abort();
    else outerSignal.addEventListener("abort", () => ac.abort(), { once: true });
  }
  try {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(fetchOpts.body ? { "Content-Type": "application/json" } : {}),
      },
      ...fetchOpts,
      signal: ac.signal,
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
    }
    return { ok: res.ok, status: res.status, json };
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, status: 0, json: { error: "Request timed out. Check Wi-Fi or open http://127.0.0.1:8787/ on this Mac." } };
    }
    return { ok: false, status: 0, json: { error: "Connection lost. Reconnecting…" } };
  } finally {
    window.clearTimeout(timer);
  }
}

/** Board module expects (path, method, body). */
function boardApi(path, method = "GET", body) {
  return api(path, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function defaultViewForRole(role) {
  return role === "admin" || role === "cashier" ? "list" : "board";
}

function resolveInitialView(role) {
  const param = new URLSearchParams(location.search).get("view");
  if (param === "board" || param === "list") return param;
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === "board" || saved === "list") return saved;
  } catch { /* ignore */ }
  return defaultViewForRole(role);
}

function persistView(view) {
  try { localStorage.setItem(VIEW_KEY, view); } catch { /* ignore */ }
  const url = new URL(location.href);
  url.searchParams.set("view", view);
  history.replaceState(null, "", url);
}

function applyViewChrome() {
  const isBoard = state.view === "board";
  $("view-list-btn")?.setAttribute("aria-pressed", String(!isBoard));
  $("view-board-btn")?.setAttribute("aria-pressed", String(isBoard));
  $("view-list-btn")?.classList.toggle("is-active", !isBoard);
  $("view-board-btn")?.classList.toggle("is-active", isBoard);
  if ($("orders-list-panel")) $("orders-list-panel").hidden = isBoard;
  if ($("orders-board-panel")) $("orders-board-panel").hidden = !isBoard;
  if (!isBoard) state.lane = "";
  // Board uses the full screen width so wide screens fit more cards per row.
  document.querySelector(".orders-page")?.classList.toggle("is-board-view", isBoard);
  syncDeliveryTools();
}

function syncDeliveryTools() {
  const tools = $("delivery-tools");
  if (!tools) return;
  const delivery = state.behavior === "DELIVERY";
  tools.hidden = !delivery;
  tools.classList.toggle("delivery-tools-board", delivery && state.view === "board");
  const sort = $("delivery-sort");
  if (sort) sort.value = state.deliverySort === "block-road" ? "block-road" : "token";
  // Board: the Sort box sits in the summary row (beside Hide finished); List: back in the delivery tools.
  const sortLabel = document.querySelector('label[for="delivery-sort"]');
  const summaryRow = $("board-summary");
  if (sortLabel && summaryRow) {
    if (delivery && state.view === "board") {
      sortLabel.classList.add("board-sort");
      if (sortLabel.parentElement !== summaryRow) summaryRow.insertBefore(sortLabel, document.querySelector(".board-hide-done"));
      tools.hidden = true;
    } else if (sortLabel.parentElement !== tools) {
      sortLabel.classList.remove("board-sort");
      tools.prepend(sortLabel);
    }
  }
  // Block/road/building filters are list-oriented; keep them for list view.
  for (const id of ["filter-block", "filter-road", "filter-building", "address-type-tabs"]) {
    const el = $(id);
    if (!el) continue;
    el.hidden = state.view === "board";
  }
}

function setView(view, { reload = true } = {}) {
  state.view = view === "board" ? "board" : "list";
  persistView(state.view);
  applyViewChrome();
  if (reload) void refreshCurrentView();
}

function refreshCurrentView() {
  if (state.view === "board") return loadBoard();
  return loadOrders();
}

function appendPeriodParams(params) {
  const period = state.period === "day" || state.period === "range" ? state.period : "shift";
  params.set("period", period);
  if (period === "day") {
    const date = $("order-date")?.value || "";
    if (date) params.set("date", date);
  } else if (period === "range") {
    const from = $("order-date-from")?.value || "";
    const to = $("order-date-to")?.value || "";
    if (from) params.set("dateFrom", from);
    if (to) params.set("dateTo", to);
  }
}

function syncPeriodUi() {
  const period = state.period === "day" || state.period === "range" ? state.period : "shift";
  state.period = period;
  const select = $("order-period");
  if (select) select.value = period;
  const day = $("order-date");
  const range = $("order-range-fields");
  if (day) day.hidden = period !== "day";
  if (range) range.hidden = period !== "range";
}

function isSearching() {
  return Boolean($("order-search")?.value.trim() || tokenFilterValue());
}

function boardQueryString() {
  const params = new URLSearchParams();
  params.set("page", String(state.boardPage));
  params.set("pageSize", "60");
  if (state.behavior) params.set("behavior", state.behavior);
  if (state.orderTypeId) params.set("orderTypeId", state.orderTypeId);
  if (state.behavior === "DELIVERY") {
    params.set("sort", state.deliverySort === "block-road" ? "block-road" : "token");
  }
  const q = $("order-search").value.trim();
  if (q) params.set("q", q);
  const token = tokenFilterValue();
  if (token) params.set("token", token);
  params.set("summary", "1");
  if (state.lane) params.set("lane", state.lane);
  // Searching for a bill (text or token) finds it even when finished bills are hidden.
  else if (state.hideDone && !isSearching()) params.set("hideDone", "1");
  appendPeriodParams(params);
  appendPayParams(params);
  return params.toString();
}

function boardCtx() {
  return {
    session: {
      role: state.role,
      permissions: state.permissions,
      fullName: state.fullName,
    },
    expandedOrderIds: state.expandedOrderIds,
    api: boardApi,
    onRefresh: loadBoard,
    // Searching: keep Delivered / Collected sections open so hits are visible.
    expandDoneLanes: Boolean($("order-search")?.value?.trim() || tokenFilterValue() || state.lane === "done"),
    // "All orders" tab: one list by token (latest first) instead of type/status groups.
    flatAll: !state.behavior && !state.orderTypeId,
    sortMode:
      state.behavior === "DELIVERY" && state.deliverySort === "block-road"
        ? "block-road"
        : "token",
  };
}

function periodStatusHint(data) {
  if (state.period === "shift") {
    if (!state.activeShift) return "No active shift — open a shift, or choose Single day / Date range.";
    if (!(data?.total > 0)) return `Active shift ${state.activeShift.businessDate} — no orders yet.`;
    return "";
  }
  if (state.period === "day" && !$("order-date")?.value) {
    return "Choose a day to show orders.";
  }
  if (state.period === "range" && (!$("order-date-from")?.value || !$("order-date-to")?.value)) {
    return "Choose a from and to date.";
  }
  return "";
}

async function loadBoard({ quiet = false, force = false } = {}) {
  if (!canView()) return;
  if (state.boardBusy && !force) return;
  state.boardBusy = true;
  if (!quiet) setStatus("Loading board…");
  try {
    const result = await api(`/v1/order-monitor?${boardQueryString()}`, { timeoutMs: 12000 });
    if (result.status === 401) {
      showLogin("Sign in to view orders.");
      return;
    }
    if (!result.ok) {
      setStatus(result.json?.error || "Could not load board.");
      return;
    }
    const data = result.json;
    if (data.orderTypes) {
      state.register = {
        ...(state.register || {}),
        orderTypes: data.orderTypes,
        addressLabels: data.addressLabels || state.register?.addressLabels || [],
      };
      renderTabs();
    }
    if (data.orders?.[0]) state.money = moneyFor(data.orders[0]);
    if (data.summary?.byType) {
      state.tabCounts = data.summary.byType;
      renderTabs();
    }
    renderBoardSummary(data.summary);
    renderPaySummary(data.payTotals);
    renderRiderAppBanner(data.riderApp);
    renderBoard($("orders-board"), data.orders || [], boardCtx());
    $("board-page-label").textContent = data.total
      ? `Page ${data.page} · ${data.total} orders`
      : "No orders";
    $("board-page-prev").disabled = data.page <= 1;
    $("board-page-next").disabled = data.page * data.pageSize >= data.total;
    const hint = periodStatusHint(data);
    if (!quiet) setStatus(hint);
    else if (state._boardStatusWasError) setStatus(hint);
    state._boardStatusWasError = false;
  } catch {
    state._boardStatusWasError = true;
    setStatus("Connection lost. Reconnecting when the network is back…");
  } finally {
    state.boardBusy = false;
  }
}

function reconnectBoard() {
  if (state.view !== "board" || !canView() || document.hidden) return;
  void loadBoard({ quiet: true, force: true });
}

function canView() {
  return state.staff && state.permissions.includes("sales.orders.view");
}

/** Edit allowed while OPEN until Ready / delivered / collected / out with rider (paid OK). */
function canEditOpenOrder(order) {
  if (!canEditOrders()) return false;
  if (String(order.fulfillmentStatus || "") !== "OPEN") return false;
  const ops = String(order.operationalStatus || "").toUpperCase();
  if (ops === "DELIVERY_DELIVERED" || ops === "COLLECTED" || ops === "READY_FOR_DELIVERY") {
    return false;
  }
  if (ops === "DELIVERY_CANCELLED" || ops === "DELIVERY_CANCEL_REQUESTED") return false;
  if (order.deliveryBoyName || order.deliveryAcceptedAt) return false;
  const life = String(order.deliveryLifecycle?.status || "").toUpperCase();
  if (life === "DELIVERED" || life === "CANCELLED" || life === "CANCEL_REQUESTED") return false;
  if (order.dispatch?.ready) return false;
  return true;
}

function canEditOrders() {
  if (state.role === "admin" || state.role === "device") return true;
  return state.staff && state.permissions.includes("sales.order.create");
}

function setStatus(message) {
  $("orders-status").textContent = message || "";
}

function moneyFor(order) {
  return createMoneyFormatter({
    currencyLabel: String(order.currencyLabel || order.currencyCode || "").trim().replace(/:$/, ""),
    currencyDecimals: order.currencyDecimals,
  });
}

function when(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "";
  return date.toLocaleString();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function paymentBadge(order) {
  if (order.fulfillmentStatus === 'VOID') return '<span class="pay-badge unpaid">VOID</span>';
  const status = String(order.paymentStatus || 'UNPAID');
  let label = ({PAID:'Paid', CREDIT:'Credit', PARTIAL:'Partial',UNPAID:'Unpaid'})[status] || status;
  if (status === 'PAID') {
    // Paid · Cash / Paid · Benefit (short bank name) / Paid · Cash + Benefit
    const ways = [];
    if (Number(order.cashCents || 0) > 0) ways.push('Cash');
    if (Number(order.bankCents || 0) > 0) {
      const names = Array.isArray(order.bankNames) ? order.bankNames.filter(Boolean) : [];
      ways.push(...(names.length ? names : [String(order.bankAccountLabel || '').split(' · ')[0] || 'Bank']));
    }
    if (Number(order.advanceCents || 0) > 0) ways.push('Advance');
    if (Number(order.creditCents || 0) > 0) ways.push('Credit');
    if (ways.length) label = `Paid · ${ways.join(' + ')}`;
  }
  // Nothing left to pay, part on credit: "Cash + Credit" (not "Partial").
  if (status === 'PARTIAL' && order.hasAllocations && Number(order.unallocatedCents ?? 1) <= 0 && Number(order.creditCents || 0) > 0) {
    const ways = [];
    if (Number(order.cashCents || 0) > 0) ways.push('Cash');
    if (Number(order.bankCents || 0) > 0) {
      const names = Array.isArray(order.bankNames) ? order.bankNames.filter(Boolean) : [];
      ways.push(...(names.length ? names : ['Bank']));
    }
    if (Number(order.advanceCents || 0) > 0) ways.push('Advance');
    ways.push('Credit');
    return `<span class="pay-badge paid">${escapeHtml(ways.join(' + '))}</span>`;
  }
  return `<span class="pay-badge ${status === 'PAID' ? 'paid' : 'unpaid'}">${escapeHtml(label)}</span>`;
}

function tokenLabel(order) {
  return order.tokenNumber == null ? 'Legacy — no shift token' : `Token #${String(order.tokenNumber).padStart(3, '0')}`;
}
function currentStatusLabel(order) {
  return String(order.operationalStatus || order.kitchenStatus || order.fulfillmentStatus || 'UNKNOWN')
    .replaceAll('_', ' ');
}
function deliveryBoyLine(order) {
  // An unassigned delivery is not useful information in a compact list.
  if (order.fulfillmentBehavior !== 'DELIVERY' || !order.deliveryBoyName) return '';
  return `<div class="order-secondary order-delivery-boy">Rider · ${escapeHtml(order.deliveryBoyName)}</div>`;
}

function deliveryPaymentStatusLine(order) {
  if (order.fulfillmentBehavior !== 'DELIVERY' || !order.deliveryPaymentReport) return '';
  const labels = {
    CASH_WITH_BOY:'Cash with rider · awaiting handover',
    SHOP_PAID_REPORTED:'Shop paid · rider report (unverified)',
    CREDIT_REPORTED:'Credit · rider report (unapproved)',
    PAID_CONFIRMED:'Shop payment verified',
  };
  const label = labels[order.deliveryPaymentReport.status];
  return label ? `<div class="order-secondary order-delivery-payment">${escapeHtml(label)}</div>` : '';
}

function statusTone(order) {
  const status = String(order.operationalStatus || order.kitchenStatus || order.fulfillmentStatus || '').toUpperCase();
  if (status === 'FINISHED' || status === 'READY_FOR_DELIVERY' || status === 'DELIVERED') return 'is-success';
  if (status === 'ACCEPTED' || status === 'PREPARING' || status === 'ACCEPTED_BY_DELIVERY_BOY') return 'is-active';
  if (status === 'PACKING_RECHECK_REQUIRED') return 'is-warning';
  if (status === 'VOID') return 'is-warning';
  return 'is-neutral';
}

function statusChip(order) {
  return `<span class="fulfill-badge current-status ${statusTone(order)}">${escapeHtml(currentStatusLabel(order))}</span>`;
}

function shortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function tokenMarkup(order) {
  return order.tokenNumber == null
    ? ''
    : `<span class="order-token">TOKEN ${escapeHtml(String(order.tokenNumber).padStart(3, '0'))}</span>`;
}

function customerLine(order) {
  return [order.customerCode, order.customerName, order.customerPhone].filter(Boolean).join(" · ");
}

function placeLine(order) {
  if (order.fulfillmentBehavior === "DELIVERY") {
    const parts = [];
    if (order.blockNumber) parts.push(`Block ${order.blockNumber}`);
    if (order.roadNumber) parts.push(`Road ${order.roadNumber}`);
    if (order.buildingNumber) parts.push(`Building ${order.buildingNumber}`);
    if (order.addressNote) parts.push(order.addressNote);
    if (order.addressLabel) parts.push(order.addressLabel);
    return parts.join(" · ") || "Address incomplete";
  }
  if (order.tableNumber) return `Table ${order.tableNumber}`;
  if (order.vehicleNumber || order.parkingLocation) {
    return [order.vehicleNumber, order.parkingLocation].filter(Boolean).join(" · ");
  }
  return "";
}

/* ---------- Payment filter (tick one or more; a split bill shows under each way) ---------- */
const PAY_OPTIONS = [
  { group: "Not paid" },
  { key: "UNPAID", name: "Unpaid" },
  { key: "PARTIAL", name: "Partial", hint: "Part paid, balance due" },
  { key: "CREDIT", name: "Credit", hint: "On the customer's credit" },
  { group: "Paid" },
  { key: "CASH", name: "Cash" },
  { key: "BANK", name: "Bank (any account)" },
  { banks: true },
  { key: "MULTI", name: "Multiple", hint: "Paid 2 or more ways" },
  { key: "ADVANCE", name: "Advance used" },
  { group: "Other" },
  { key: "VOID", name: "Void" },
];
state.pay = new Set();
state.payCounts = null;
state.payBanks = [];

function payKeyName(key) {
  if (key.startsWith("BANK:")) {
    const acc = state.payBanks.find((b) => `BANK:${b.accountId}` === key);
    return acc ? acc.name : "Bank account";
  }
  return PAY_OPTIONS.find((o) => o.key === key)?.name.replace(" (any account)", "") || key;
}

function appendPayParams(params) {
  if (state.pay.size) params.set("pay", [...state.pay].join(","));
}

function renderPayButton() {
  const keys = [...state.pay];
  const label = !keys.length ? "All" : keys.length <= 2 ? keys.map(payKeyName).join(" + ") : `${keys.length} selected`;
  $("pay-filter-label").textContent = label;
  $("pay-filter")?.classList.toggle("is-on", keys.length > 0);
}

function payOptionRow(key, name, hint, sub) {
  const counts = state.payCounts;
  const n = counts ? Number(counts[key] || 0) : null;
  const on = state.pay.has(key);
  return `<label class="pf-opt${sub ? " sub" : ""}"><input type="checkbox" data-pay-key="${escapeHtml(key)}" ${on ? "checked" : ""} />
    <span class="pf-name">${escapeHtml(name)}${hint ? `<span class="pf-hint">${escapeHtml(hint)}</span>` : ""}</span>
    ${n == null ? "" : `<span class="pf-n${n ? "" : " zero"}">${n}</span>`}</label>`;
}

function renderPayPanel() {
  const panel = $("pay-filter-panel");
  if (!panel) return;
  const html = [];
  for (const o of PAY_OPTIONS) {
    if (o.group) html.push(`<div class="pf-group">${escapeHtml(o.group)}</div>`);
    else if (o.banks) {
      for (const b of state.payBanks) {
        const key = `BANK:${b.accountId}`;
        if (!b.isActive && !Number(state.payCounts?.[key] || 0) && !state.pay.has(key)) continue;
        html.push(payOptionRow(key, b.name, b.isActive ? "" : "Old account", true));
      }
    } else html.push(payOptionRow(o.key, o.name, o.hint, false));
  }
  html.push(`<div class="pf-foot"><button type="button" class="btn ghost small" data-pay-clear>Show all</button><button type="button" class="btn primary small" data-pay-done>Done</button></div>`);
  panel.innerHTML = html.join("");
}

async function loadPayCounts() {
  const params = new URLSearchParams(queryString());
  params.delete("pay");
  params.delete("counts");
  params.set("page", "1");
  params.set("pageSize", "1");
  params.set("payCounts", "1");
  const res = await api(`/v1/order-register?${params.toString()}`);
  if (!res.ok) return;
  if (!res.json.payCounts) {
    // Page is new but the POS server is still the old one (not restarted after the update).
    state.payCounts = null;
    state.payBanks = [];
    renderPayPanel();
    $("pay-filter-panel")?.insertAdjacentHTML("afterbegin", '<p class="pf-warn">Restart the POS to finish the update — the payment filter and bank accounts need it.</p>');
    return;
  }
  state.payCounts = res.json.payCounts;
  state.payBanks = res.json.bankAccounts || [];
  renderPayPanel();
  renderPayButton();
}

function setPayPanel(open) {
  const panel = $("pay-filter-panel");
  if (!panel) return;
  panel.hidden = !open;
  $("pay-filter-btn")?.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    renderPayPanel();
    void loadPayCounts();
  }
}

let payReloadTimer = null;
function payChanged() {
  state.page = 1;
  state.boardPage = 1;
  renderPayButton();
  clearTimeout(payReloadTimer);
  payReloadTimer = setTimeout(() => void refreshCurrentView(), 250);
}

function renderPaySummary(totals) {
  const host = $("pay-summary");
  if (!host) return;
  if (!state.pay.size || !totals) {
    host.hidden = true;
    return;
  }
  const money = (c) => (state.money ? state.money.format(Number(c || 0)) : String(c));
  const paidKeys = [...state.pay].filter((k) => !["UNPAID", "PARTIAL", "VOID"].includes(k));
  const ways = paidKeys.length
    ? ` · received by ${paidKeys.map(payKeyName).join(" + ")} <strong>${escapeHtml(money(totals.wayCents))}</strong>`
    : "";
  host.innerHTML = `<strong>${Number(totals.orders || 0)}</strong> order${totals.orders === 1 ? "" : "s"} · bills <strong>${escapeHtml(money(totals.billCents))}</strong>${ways}${totals.capped ? " · first 5000 only" : ""}`;
  host.hidden = false;
}

$("pay-filter-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  setPayPanel($("pay-filter-panel").hidden);
});
$("pay-filter-panel")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (e.target.closest("[data-pay-done]")) { setPayPanel(false); return; }
  if (e.target.closest("[data-pay-clear]")) {
    state.pay.clear();
    renderPayPanel();
    payChanged();
  }
});
$("pay-filter-panel")?.addEventListener("change", (e) => {
  const box = e.target.closest("[data-pay-key]");
  if (!box) return;
  const key = box.dataset.payKey;
  if (box.checked) state.pay.add(key);
  else state.pay.delete(key);
  payChanged();
});
document.addEventListener("click", (e) => {
  if (!$("pay-filter-panel")?.hidden && !e.target.closest("#pay-filter")) setPayPanel(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("pay-filter-panel")?.hidden) setPayPanel(false);
});

function queryString() {
  const params = new URLSearchParams();
  params.set("page", String(state.page));
  params.set("pageSize", "40");
  if (state.behavior) params.set("behavior", state.behavior);
  if (state.orderTypeId) params.set("orderTypeId", state.orderTypeId);
  const q = $("order-search").value.trim();
  if (q) params.set("q", q);
  const token = tokenFilterValue();
  if (token) params.set("token", token);
  params.set("counts", "1");
  appendPeriodParams(params);
  appendPayParams(params);
  if (state.behavior === "DELIVERY") {
    params.set("sort", state.deliverySort === "block-road" ? "block-road" : "token");
    const block = $("filter-block").value.trim();
    const road = $("filter-road").value.trim();
    const building = $("filter-building").value.trim();
    if (block) params.set("block", block);
    if (road) params.set("road", road);
    if (building) params.set("building", building);
    if (state.addressLabel) params.set("addressLabel", state.addressLabel);
  }
  return params.toString();
}

function renderTabs() {
  const types = state.register?.orderTypes || [];
  const tabs = [{ name: "All orders", behavior: "", orderTypeId: "" }, ...types.map((type) => ({
    name: type.name,
    behavior: type.behavior,
    orderTypeId: type.orderTypeId,
  }))];
  $("type-tabs").innerHTML = tabs.map((tab) => {
    const selected = tab.behavior === state.behavior && tab.orderTypeId === state.orderTypeId;
    const counts = state.tabCounts;
    const n = !counts
      ? null
      : !tab.behavior && !tab.orderTypeId
        ? counts.all
        : Number(counts.byType?.[tab.orderTypeId] || 0);
    const badge = n == null ? "" : ` <span class="chip-count">${n}</span>`;
    return `<button type="button" class="chip" role="tab" aria-selected="${selected}" data-behavior="${escapeHtml(tab.behavior)}" data-type="${escapeHtml(tab.orderTypeId)}">${escapeHtml(tab.name)}${badge}</button>`;
  }).join("");
  syncDeliveryTools();
  const labels = ["", ...(state.register?.addressLabels || [])];
  if ($("address-type-tabs")) {
    $("address-type-tabs").innerHTML = labels.map((label) => {
      const selected = label === state.addressLabel;
      const text = label || "All address types";
      return `<button type="button" class="chip" role="tab" aria-selected="${selected}" data-label="${escapeHtml(label)}">${escapeHtml(text)}</button>`;
    }).join("");
  }
}

function orderCells(order) {
  const money = moneyFor(order);
  return {
    number: `<div class="order-ref"><button type="button" class="linkish" data-order="${escapeHtml(order.orderId)}">${escapeHtml(order.invoiceNumber || order.orderNumber)}</button>${
      canEditOpenOrder(order)
        ? `<button type="button" class="btn ghost orders-edit" data-edit="${escapeHtml(order.orderId)}">Edit</button>`
        : ""
    }</div><div class="order-subline">${tokenMarkup(order)}<span class="order-secondary">${escapeHtml(shortDate(order.createdAt))}</span></div>${
      // Search results: say why this bill matched ("Total 2.500", "Item: Shawarma (Large)").
      order.matched?.text ? `<div class="order-match" title="Matched your search">${escapeHtml(order.matched.text)}</div>` : ""
    }`,
    type: escapeHtml(order.orderTypeName || order.fulfillmentBehavior),
    customer: escapeHtml(customerLine(order) || "—"),
    place: escapeHtml(placeLine(order)),
    total: escapeHtml(money.format(order.totalCents)),
    payment: paymentBadge(order),
    status: statusChip(order),
  };
}

function renderTable(orders) {
  const rows = orders.map((order) => {
    const cell = orderCells(order);
    return `<tr data-open-order="${escapeHtml(order.orderId)}" tabindex="0" aria-label="Open details for ${escapeHtml(order.invoiceNumber || order.orderNumber)}">
      <td class="order-main-cell">${cell.number}</td>
      <td><strong class="order-type">${cell.type}</strong>${cell.place ? `<div class="order-secondary order-place" title="${cell.place}">${cell.place}</div>` : ''}</td>
      <td><div class="order-customer">${cell.customer}</div>${deliveryBoyLine(order)}</td>
      <td><strong class="order-total">${cell.total}</strong><div class="order-payment">${cell.payment}</div></td>
      <td>${cell.status}${deliveryPaymentStatusLine(order)}</td>
    </tr>`;
  }).join("");
  return `<div class="orders-table-wrap"><table class="orders-table">
    <thead><tr><th>Order</th><th>Type</th><th>Customer</th><th>Total</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function renderCards(orders) {
  return `<div class="orders-cards">${orders.map((order) => {
    const cell = orderCells(order);
    return `<article class="order-card" data-open-order="${escapeHtml(order.orderId)}" tabindex="0" role="button" aria-label="Open details for ${escapeHtml(order.invoiceNumber || order.orderNumber)}">
      <div class="order-card-top">${cell.number}${cell.status}</div>
      <div class="order-card-middle"><strong class="order-type">${cell.type}</strong>${customerLine(order) ? `<span class="order-secondary">${cell.customer}</span>` : ''}</div>
      ${cell.place ? `<div class="order-secondary order-place" title="${cell.place}">${cell.place}</div>` : ''}
      ${deliveryBoyLine(order)}
      ${deliveryPaymentStatusLine(order)}
      <div class="order-card-bottom"><strong class="order-total">${cell.total}</strong>${cell.payment}</div>
    </article>`;
  }).join("")}</div>`;
}

function renderDelivery(groups) {
  const sections = (groups.blocks || []).map((block) => {
    const roads = block.roads.map((road) => {
      const buildings = road.buildings.map((building) => {
        const title = building.buildingNumber
          ? `Building ${building.buildingNumber}`
          : "Building not recorded";
        return `<div class="delivery-building"><h4>${escapeHtml(title)}</h4>${renderCards(building.orders)}${renderTable(building.orders)}</div>`;
      }).join("");
      const roadTitle = road.roadNumber ? `Road ${road.roadNumber}` : "Road not recorded";
      return `<div class="delivery-road"><h3>${escapeHtml(roadTitle)}</h3>${buildings}</div>`;
    }).join("");
    return `<section class="delivery-block"><h2>Block ${escapeHtml(block.blockNumber)}</h2>${roads}</section>`;
  }).join("");
  const incomplete = groups.incomplete?.length
    ? `<section class="delivery-block"><h2>Address incomplete</h2><p class="hint">These delivery orders do not have a saved block number.</p>${renderCards(groups.incomplete)}${renderTable(groups.incomplete)}</section>`
    : "";
  return sections + incomplete;
}

function renderTypeBlocks(orders) {
  const byType = new Map();
  for (const order of orders) {
    const key = String(order.fulfillmentBehavior || order.orderTypeName || "OTHER").toUpperCase();
    if (!byType.has(key)) byType.set(key, []);
    byType.get(key).push(order);
  }
  const typeOrder = ["DELIVERY", "TAKEAWAY", "COUNTER", "TABLE", "CAR_HOP"];
  const keys = [...byType.keys()].sort((a, b) => {
    const ia = typeOrder.indexOf(a);
    const ib = typeOrder.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return keys
    .map((key) => {
      const rows = byType.get(key);
      const title = key.replaceAll("_", " ");
      return `<section class="orders-type-block"><h2 class="orders-type-heading">${escapeHtml(title)} · ${rows.length}</h2>${renderCards(rows)}${renderTable(rows)}</section>`;
    })
    .join("");
}

function renderList() {
  const register = state.register;
  if (!register) return;
  renderTabs();
  const orders = register.orders || [];
  $("page-label").textContent = register.total
    ? `Page ${register.page} · ${register.total} orders`
    : "No orders";
  $("page-prev").disabled = register.page <= 1;
  $("page-next").disabled = register.page * register.pageSize >= register.total;
  if (!orders.length) {
    $("orders-list").innerHTML = `<p class="hint">${
      periodStatusHint(register) || "No accepted orders match these filters."
    }</p>`;
    setStatus(periodStatusHint(register));
    return;
  }
  if (register.deliveryGroups) {
    $("orders-list").innerHTML = renderDelivery(register.deliveryGroups);
  } else if (!state.behavior) {
    $("orders-list").innerHTML = renderTypeBlocks(orders);
  } else {
    $("orders-list").innerHTML = renderTable(orders) + renderCards(orders);
  }
  setStatus(periodStatusHint(register));
}

async function loadOrders() {
  setStatus("Loading orders…");
  const result = await api(`/v1/order-register?${queryString()}`);
  if (result.status === 401) {
    showLogin("Sign in to view orders.");
    return;
  }
  if (!result.ok) {
    setStatus(result.json?.error || "Could not load orders.");
    return;
  }
  state.register = result.json;
  if (result.json.typeCounts) state.tabCounts = result.json.typeCounts;
  const first = result.json.orders?.[0];
  if (first) state.money = moneyFor(first);
  renderPaySummary(result.json.payTotals);
  renderList();
}

async function openOrder(orderId) {
  const result = await api(`/v1/order-register/${encodeURIComponent(orderId)}`);
  if (!result.ok) {
    setStatus(result.json?.error || "Could not open this order.");
    return;
  }
  const order = result.json.order;
  const money = moneyFor(order);
  $("detail-title").textContent = `Invoice ${order.invoiceNumber || order.orderNumber}`;
  const lines = (order.lines || []).map((line) => {
    const extras = [
      line.variantName,
      ...(line.addons || []).map((addon) => `${addon.name} × ${addon.quantity}`),
      ...(line.instructions || []),
    ].filter(Boolean).join(" · ");
    return `<li class="detail-item">
      <div class="detail-item-info"><strong>${escapeHtml(line.quantity)} × ${escapeHtml(line.itemName)}</strong>${extras ? `<div class="detail-item-notes">${escapeHtml(extras)}</div>` : ''}</div>
      <strong class="detail-item-price">${escapeHtml(money.format(line.lineTotalCents))}</strong>
    </li>`;
  }).join("");
  const orderMeta = [
    order.orderTypeName,
    shortDate(order.createdAt),
    order.businessDate ? `Business ${order.businessDate}` : '',
  ].filter(Boolean);
  const customer = customerLine(order);
  const place = placeLine(order) || order.destination || '';
  const showAddress = Boolean(place);
  const deliveryBoy = order.fulfillmentBehavior === 'DELIVERY' && order.deliveryBoyName
    ? `<div class="detail-secondary">Rider · ${escapeHtml(order.deliveryBoyName)}</div>` : '';
  const taxRow = Number(order.taxCents || 0) !== 0
    ? `<div class="detail-summary-row"><span>Tax</span><span>${escapeHtml(money.format(order.taxCents))}</span></div>` : '';
  const deliveryRow = Number(order.deliveryChargeCents || 0) !== 0
    ? `<div class="detail-summary-row"><span>Delivery</span><span>${escapeHtml(money.format(order.deliveryChargeCents))}</span></div>` : '';
  const paymentObservation = deliveryPaymentStatusLine(order);
  const tender = order.paymentStatus === 'PAID' && order.paymentTender
    ? `<span class="detail-secondary">${escapeHtml(order.paymentTender)}${order.bankAccountLabel ? ` · ${escapeHtml(order.bankAccountLabel)}` : ''}</span>` : '';
  $("detail-body").innerHTML = `
    <div class="detail-hero">
      <div class="detail-hero-top"><div class="detail-token">${tokenMarkup(order)}</div>${statusChip(order)}</div>
      <div class="detail-secondary">${escapeHtml(orderMeta.join(' · '))}</div>
    </div>
    ${customer || showAddress || deliveryBoy ? `<section class="detail-section detail-contact">
      ${customer ? `<strong>${escapeHtml(customer)}</strong>` : ''}
      ${showAddress ? `<div class="detail-secondary">${escapeHtml(place)}</div>` : ''}
      ${deliveryBoy}
    </section>` : ''}
    ${order.orderNote ? `<section class="detail-section detail-order-note">📝 <strong>Note:</strong> ${escapeHtml(order.orderNote)}</section>` : ''}
    <section class="detail-section">
      <h3 class="detail-section-title">Items</h3>
      <ul class="detail-lines">${lines}</ul>
    </section>
    <section class="detail-section detail-summary">
      ${Number(order.discountCents || 0) > 0 ? `<div class="detail-summary-row"><span>Items</span><span>${escapeHtml(money.format(Number(order.goodsCents || 0) + Number(order.discountCents || 0)))}</span></div>
      <div class="detail-summary-row detail-discount"><span>🏷 Discount${order.discountType === 'PERCENT' ? ` ${(Number(order.discountValue || 0) / 100).toFixed(2).replace(/\.?0+$/, '')}%` : ''}${order.discountReason ? ` · ${escapeHtml(order.discountReason)}` : ''}</span><span>−${escapeHtml(money.format(order.discountCents))}</span></div>` : ''}
      <div class="detail-summary-row"><span>${Number(order.discountCents || 0) > 0 ? 'After discount' : 'Subtotal'}</span><span>${escapeHtml(money.format(order.goodsCents))}</span></div>
      ${taxRow}${deliveryRow}
      <div class="detail-total"><span>Total</span><strong>${escapeHtml(money.format(order.totalCents))}</strong></div>
      <div class="detail-payment">${order.fulfillmentStatus === 'VOID' ? '<span class="fulfill-badge is-warning">VOID</span>' : paymentBadge(order)}${order.fulfillmentStatus === 'VOID' ? '' : tender}${order.fulfillmentStatus === 'VOID' ? '' : paymentObservation}</div>
      ${order.fulfillmentStatus === 'VOID' ? '<p class="detail-secondary">Voided invoice · payment disabled</p>' : ''}
      <div class="payment-allocation-summary">
        <span>Shop Cash: <strong>${escapeHtml(money.format(order.cashCents || 0))}</strong></span>
        <span>Shop Bank: <strong>${escapeHtml(money.format(order.bankCents || 0))}</strong></span>
        <span>Shop Credit: <strong>${escapeHtml(money.format(order.creditCents || 0))}</strong></span>
        <span>Not yet allocated: <strong>${escapeHtml(money.format(order.unallocatedCents ?? order.totalCents))}</strong></span>
      </div>
    </section>
    ${order.fulfillmentStatus !== 'VOID' && state.staff && state.permissions.includes('sales.payment.receive') && Number(order.unallocatedCents ?? order.totalCents) > 0
      ? `<div class="detail-actions"><a class="btn primary" href="/?payOrder=${encodeURIComponent(order.orderId)}">Take Payment</a></div>`
      : ''}
    ${order.fulfillmentStatus !== 'VOID' && state.staff && ['admin', 'cashier'].includes(state.role)
      && state.permissions.includes('sales.payment.receive')
      && Number(order.totalCents || 0) - Number(order.unallocatedCents ?? order.totalCents) > 0
      ? `<div class="detail-actions"><button type="button" id="edit-payment-btn" class="btn ghost">✏️ Edit payment</button></div>`
      : ''}
    ${canEditOpenOrder(order)
      ? `<div class="detail-actions"><a class="btn ghost" href="/?editOrder=${encodeURIComponent(order.orderId)}">Edit order</a> <button type="button" id="quick-add-btn" class="btn ghost">＋ Add item</button>${['admin', 'cashier'].includes(state.role) ? ` <button type="button" id="discount-btn" class="btn ghost">🏷 Discount${Number(order.discountCents || 0) > 0 ? ' ✓' : ''}</button>` : ''}</div>`
      : ''}
    ${order.fulfillmentStatus !== 'VOID'
      ? `<div class="detail-actions"><button type="button" id="send-bill-btn" class="btn ghost send-bill-btn"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#15803d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.6A8.4 8.4 0 1 1 21 11.5z"/></svg> Send bill to customer</button></div>`
      : ''}
    ${canShowVoid(order)
      ? `<div class="detail-actions"><button type="button" id="void-invoice-btn" class="btn ghost">Void Bill</button></div>
         <section id="void-panel" class="void-confirm-panel" hidden>
           <h3>Void this invoice</h3>
           <p class="muted hold-hint" id="void-pay-hint"></p>
           <div id="void-refund-box" hidden>
             <p class="field-label">How do you return the shop payment to the customer?</p>
             <div class="void-refund-modes" role="radiogroup" aria-label="Refund method">
               <label class="void-mode"><input type="radio" name="void-refund-mode" value="cash" checked /> Cash</label>
               <label class="void-mode"><input type="radio" name="void-refund-mode" value="bank" /> Bank</label>
               <label class="void-mode"><input type="radio" name="void-refund-mode" value="both" /> Cash + Bank</label>
               <label class="void-mode"><input type="radio" name="void-refund-mode" value="credit" /> Balance to customer (redeem later)</label>
             </div>
             <label id="void-bank-wrap" class="field" hidden>Bank account
               <select id="void-bank-account"></select>
             </label>
             <div id="void-split-wrap" class="void-split" hidden>
               <label class="field">Cash return
                 <input id="void-refund-cash" type="text" inputmode="decimal" autocomplete="off" />
               </label>
               <label class="field">Bank return
                 <input id="void-refund-bank" type="text" inputmode="decimal" autocomplete="off" />
               </label>
             </div>
             <p id="void-credit-hint" class="muted hold-hint" hidden>The paid amount is kept as store credit on this customer for a later bill.</p>
           </div>
           <label for="void-reason">Reason
             <input id="void-reason" type="text" maxlength="240" autocomplete="off" placeholder="Reason for voiding" />
           </label>
           <label for="void-word">Type VOID to confirm
             <input id="void-word" type="text" maxlength="4" autocomplete="off" placeholder="VOID" />
           </label>
           <p id="void-error" role="alert" class="void-error" hidden></p>
           <div class="void-confirm-actions">
             <button id="void-cancel-btn" type="button" class="btn ghost">Cancel</button>
             <button id="void-confirm-btn" type="button" class="btn primary" disabled>Confirm Void</button>
           </div>
         </section>` : ''}
  `;
  if (!$('order-detail').open) $('order-detail').showModal();
  $('quick-add-btn')?.addEventListener('click', () => {
    void openQuickAdd({
      order,
      api: boardApi,
      onDone: async () => {
        await openOrder(order.orderId);
        await loadOrders();
      },
    });
  });
  $('discount-btn')?.addEventListener('click', () => {
    const has = Number(order.discountCents || 0) > 0;
    openDiscount({
      itemsCents: Number(order.goodsCents || 0) + Number(order.discountCents || 0),
      current: has ? { type: order.discountType, value: Number(order.discountValue || 0), reason: order.discountReason || '', note: order.discountNote || '' } : null,
      money: { label: order.currencyLabel || order.currencyCode || 'BD', decimals: Number(order.currencyDecimals ?? 3) },
      sub: [order.orderNumber, order.customerName].filter(Boolean).join(' · '),
      onApply: async (d) => {
        const sid = globalThis.crypto?.randomUUID ? `dc_${crypto.randomUUID()}` : `dc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        const res = await boardApi(`/v1/orders/${encodeURIComponent(order.orderId)}/discount`, 'POST', { submissionId: sid, deferPrint: true, ...(d || { type: '' }) });
        if (!res.ok) return { ok: false, error: res.status === 404 && !res.json?.code ? 'Restart the POS server, then try again.' : res.json?.error || 'Could not save the discount.' };
        await openOrder(order.orderId);
        await loadOrders();
        const answer = await askPrint({ title: d ? 'Discount saved' : 'Discount removed', question: 'Print the bill?' });
        if (answer) await boardApi(`/v1/orders/${encodeURIComponent(order.orderId)}/print-now`, 'POST', { bill: true });
        return { ok: true };
      },
    });
  });
  $('edit-payment-btn')?.addEventListener('click', () => {
    void openPaymentEdit({
      orderId: order.orderId,
      api: boardApi,
      onDone: async () => {
        await openOrder(order.orderId);
        await loadOrders();
      },
    });
  });
  // Send the bill to the customer on WhatsApp (picture / PDF / text).
  $("send-bill-btn")?.addEventListener("click", () => void openSendBill(order.orderId, { fetchJson: (path) => api(path) }));
  bindVoidPanel(order, money);
}

/** Admin may void until collected (takeaway) or delivered (delivery). */
function canShowVoid(order) {
  if (state.role !== "admin" || order.fulfillmentStatus !== "OPEN") return false;
  if (order.dispatchStatus === "COLLECTED" || order.operationalStatus === "COLLECTED") return false;
  if (String(order.operationalStatus || "").includes("DELIVERED")) return false;
  return true;
}

function parseMoneyToCents(raw, decimals) {
  const text = String(raw || "").trim().replace(/,/g, "");
  if (!text) return 0;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 10 ** decimals);
}

async function bindVoidPanel(order, money) {
  const voidBtn = $("void-invoice-btn");
  if (!voidBtn) return;
  const panel = $("void-panel");
  const reason = $("void-reason");
  const word = $("void-word");
  const confirmBtn = $("void-confirm-btn");
  const cancelBtn = $("void-cancel-btn");
  const error = $("void-error");
  const refundBox = $("void-refund-box");
  const payHint = $("void-pay-hint");
  const bankWrap = $("void-bank-wrap");
  const bankSelect = $("void-bank-account");
  const splitWrap = $("void-split-wrap");
  const creditHint = $("void-credit-hint");
  const cashIn = $("void-refund-cash");
  const bankIn = $("void-refund-bank");
  const shopMoney = Number(order.cashCents || 0) + Number(order.bankCents || 0);
  const decimals = Number(order.currencyDecimals ?? money.decimals ?? 3);
  const fmt = (c) => money.format(c);

  if (shopMoney > 0) {
    payHint.textContent = `Shop received ${fmt(shopMoney)} (cash ${fmt(order.cashCents || 0)} · bank ${fmt(order.bankCents || 0)}). Choose how to return it.`;
    refundBox.hidden = false;
  } else if (Number(order.creditCents || 0) > 0) {
    payHint.textContent = `This bill is on credit (${fmt(order.creditCents)}). Voiding clears that credit — no cash to return.`;
    refundBox.hidden = true;
  } else {
    payHint.textContent = "Unpaid bill — no payment to return.";
    refundBox.hidden = true;
  }

  let banks = [];
  if (shopMoney > 0) {
    const res = await api("/v1/bank-accounts");
    banks = (res.ok ? res.json?.accounts || res.json || [] : []).filter(
      (a) => a.isActive !== false && String(a.accountType || "OPERATIONAL").toUpperCase() === "OPERATIONAL"
    );
    bankSelect.innerHTML = banks.length
      ? banks.map((a) => `<option value="${escapeHtml(a.accountId)}">${escapeHtml(a.displayName || a.bankName || a.accountId)}</option>`).join("")
      : `<option value="">No operational bank account</option>`;
  }

  const modeOf = () =>
    document.querySelector('input[name="void-refund-mode"]:checked')?.value || "cash";

  const syncRefundUi = () => {
    const mode = modeOf();
    if (mode === "both" && cashIn && bankIn && !cashIn.value && !bankIn.value) {
      cashIn.value = (shopMoney / 10 ** decimals).toFixed(decimals);
      bankIn.value = "0";
    }
    const bankCents = mode === "both" ? parseMoneyToCents(bankIn?.value, decimals) : 0;
    const needBank = mode === "bank" || (mode === "both" && bankCents > 0);
    bankWrap.hidden = !needBank;
    splitWrap.hidden = mode !== "both";
    creditHint.hidden = mode !== "credit";
  };

  for (const el of document.querySelectorAll('input[name="void-refund-mode"]')) {
    el.addEventListener("change", () => {
      syncRefundUi();
      validate();
    });
  }
  cashIn?.addEventListener("input", () => {
    syncRefundUi();
    validate();
  });
  bankIn?.addEventListener("input", () => {
    syncRefundUi();
    validate();
  });
  bankSelect?.addEventListener("change", () => validate());
  syncRefundUi();

  const buildRefundBody = () => {
    if (shopMoney <= 0) return {};
    const mode = modeOf();
    if (mode === "cash") {
      return { refundCashCents: shopMoney, refundBankCents: 0, refundStoreCreditCents: 0 };
    }
    if (mode === "bank") {
      return {
        refundCashCents: 0,
        refundBankCents: shopMoney,
        refundBankAccountId: bankSelect.value || "",
        refundStoreCreditCents: 0,
      };
    }
    if (mode === "credit") {
      return {
        refundCashCents: 0,
        refundBankCents: 0,
        refundStoreCreditCents: shopMoney,
        refundCustomerId: order.customerId || "",
      };
    }
    const cashCents = parseMoneyToCents(cashIn?.value, decimals);
    const bankCents = parseMoneyToCents(bankIn?.value, decimals);
    return {
      refundCashCents: cashCents,
      refundBankCents: bankCents,
      ...(bankCents > 0 ? { refundBankAccountId: bankSelect.value || "" } : {}),
      refundStoreCreditCents: 0,
    };
  };

  voidBtn.addEventListener("click", () => {
    panel.hidden = false;
    voidBtn.hidden = true;
    reason.focus();
    validate();
  });
  cancelBtn.addEventListener("click", () => {
    panel.hidden = true;
    voidBtn.hidden = false;
    reason.value = "";
    word.value = "";
    confirmBtn.disabled = true;
    error.hidden = true;
  });
  const validate = () => {
    error.hidden = true;
    let ok = reason.value.trim().length >= 5 && word.value === "VOID";
    if (ok && shopMoney > 0) {
      const mode = modeOf();
      if (mode === "bank" && !bankSelect.value) ok = false;
      if (mode === "credit" && !order.customerId) {
        ok = false;
        error.textContent = "This bill has no customer. Add a customer before keeping a balance.";
        error.hidden = false;
      }
      if (mode === "both") {
        const cashCents = parseMoneyToCents(cashIn?.value, decimals);
        const bankCents = parseMoneyToCents(bankIn?.value, decimals);
        if (!Number.isFinite(cashCents) || !Number.isFinite(bankCents) || cashCents + bankCents !== shopMoney) {
          ok = false;
        } else if (bankCents > 0 && !bankSelect.value) {
          ok = false;
        }
      }
    }
    confirmBtn.disabled = !ok;
  };
  reason.addEventListener("input", validate);
  word.addEventListener("input", validate);
  confirmBtn.addEventListener("click", async () => {
    if (confirmBtn.disabled) return;
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    const body = {
      reason: reason.value.trim(),
      expectedUpdatedAt: order.updatedAt,
      ...buildRefundBody(),
    };
    if (shopMoney > 0 && modeOf() === "both") {
      const cashCents = parseMoneyToCents(cashIn?.value, decimals);
      const bankCents = parseMoneyToCents(bankIn?.value, decimals);
      if (!Number.isFinite(cashCents) || !Number.isFinite(bankCents) || cashCents + bankCents !== shopMoney) {
        error.textContent = `Cash + bank must equal ${fmt(shopMoney)}.`;
        error.hidden = false;
        cancelBtn.disabled = false;
        validate();
        return;
      }
    }
    const result = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/void`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!result.ok) {
      error.textContent = result.json?.error || "Void failed. Refresh invoice before retrying.";
      error.hidden = false;
      cancelBtn.disabled = false;
      validate();
      return;
    }
    await loadOrders();
    await openOrder(order.orderId);
  });
}

function showLogin(message = "") {
  $("login-view").hidden = false;
  $("main-view").hidden = true;
  $("login-error").hidden = !message;
  $("login-error").textContent = message;
}

async function showMain() {
  $("login-view").hidden = true;
  $("main-view").hidden = false;
  $("session-role").textContent = state.fullName || state.role || "";
  const prepLink = $("prep-link");
  if (prepLink) {
    prepLink.hidden = !(state.role === "admin" || (state.staff && state.permissions.includes("prep.station.work")));
  }
  const allowed = canView();
  $("orders-denied").hidden = allowed;
  $("orders-shell").hidden = !allowed;
  if (allowed) {
    state.view = resolveInitialView(state.role);
    persistView(state.view);
    state.period = "shift";
    syncPeriodUi();
    applyViewChrome();
    await loadShift();
    void refreshCurrentView();
  }
}

async function login() {
  const username = $("login-username").value.trim();
  const password = $("login-password").value;
  const result = await api("/v1/session/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  if (!result.ok) {
    showLogin(result.json?.error || "Sign-in failed.");
    return;
  }
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    showLogin("Signed in, but the session cookie was not kept.");
    return;
  }
  state.role = me.json.role;
  state.staff = Boolean(me.json.staff);
  state.permissions = me.json.permissions || [];
  state.fullName = me.json.fullName || "";
  void showMain();
}

$("login-btn").addEventListener("click", () => void login());
$("nav-menu-btn").addEventListener("click", () => {
  const open = !document.body.classList.contains("nav-menu-open");
  document.body.classList.toggle("nav-menu-open", open);
  $("nav-menu-btn").setAttribute("aria-expanded", open ? "true" : "false");
});
$("logout-btn").addEventListener("click", async () => {
  await api("/v1/session/logout", { method: "POST" });
  showLogin();
});
$("view-list-btn")?.addEventListener("click", () => setView("list"));
$("view-board-btn")?.addEventListener("click", () => setView("board"));
$("type-tabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-behavior]");
  if (!button) return;
  state.behavior = button.dataset.behavior || "";
  state.orderTypeId = button.dataset.type || "";
  state.page = 1;
  state.boardPage = 1;
  if (state.behavior !== "DELIVERY") state.deliverySort = "token";
  syncDeliveryTools();
  void refreshCurrentView();
});
$("delivery-sort")?.addEventListener("change", () => {
  state.deliverySort =
    $("delivery-sort").value === "block-road" ? "block-road" : "token";
  state.page = 1;
  state.boardPage = 1;
  void refreshCurrentView();
});
$("address-type-tabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-label]");
  if (!button) return;
  state.addressLabel = button.dataset.label || "";
  state.page = 1;
  void loadOrders();
});
let searchTimer = 0;
function onOrderSearchChanged() {
  state.page = 1;
  state.boardPage = 1;
  void refreshCurrentView();
}
$("order-search").addEventListener("change", onOrderSearchChanged);
$("order-search").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(onOrderSearchChanged, 250);
});
$("order-period")?.addEventListener("change", () => {
  const value = $("order-period").value;
  state.period = value === "day" || value === "range" ? value : "shift";
  syncPeriodUi();
  if (state.period === "day" && !$("order-date").value && state.activeShift?.businessDate) {
    $("order-date").value = state.activeShift.businessDate;
  }
  if (state.period === "range") {
    const today = state.activeShift?.businessDate || "";
    if (!$("order-date-from").value && today) $("order-date-from").value = today;
    if (!$("order-date-to").value && today) $("order-date-to").value = today;
  }
  state.page = 1;
  state.boardPage = 1;
  void refreshCurrentView();
});
for (const id of ["order-date", "order-date-from", "order-date-to"]) {
  $(id)?.addEventListener("change", () => {
    state.page = 1;
    state.boardPage = 1;
    void refreshCurrentView();
  });
}
for (const id of ["filter-block", "filter-road", "filter-building"]) {
  $(id).addEventListener("change", () => {
    state.page = 1;
    void loadOrders();
  });
}
$("clear-filters").addEventListener("click", () => {
  state.page = 1;
  state.boardPage = 1;
  state.behavior = "";
  state.orderTypeId = "";
  state.addressLabel = "";
  state.deliverySort = "token";
  state.period = "shift";
  $("order-search").value = "";
  if ($("order-token")) $("order-token").value = "";
  state.lane = "";
  if ($("order-date")) $("order-date").value = "";
  if ($("order-date-from")) $("order-date-from").value = "";
  if ($("order-date-to")) $("order-date-to").value = "";
  if ($("order-period")) $("order-period").value = "shift";
  if ($("delivery-sort")) $("delivery-sort").value = "token";
  $("filter-block").value = "";
  $("filter-road").value = "";
  $("filter-building").value = "";
  state.pay.clear();
  renderPayButton();
  if ($("pay-filter-panel") && !$("pay-filter-panel").hidden) renderPayPanel();
  syncPeriodUi();
  syncDeliveryTools();
  void refreshCurrentView();
});
$("page-prev").addEventListener("click", () => {
  if (state.page > 1) {
    state.page -= 1;
    void loadOrders();
  }
});
$("page-next").addEventListener("click", () => {
  state.page += 1;
  void loadOrders();
});
$("board-page-prev")?.addEventListener("click", () => {
  if (state.boardPage > 1) {
    state.boardPage -= 1;
    void loadBoard();
  }
});
$("board-page-next")?.addEventListener("click", () => {
  state.boardPage += 1;
  void loadBoard();
});
window.setInterval(() => {
  if (state.view !== "board" || !canView() || document.hidden) return;
  void loadBoard({ quiet: true });
}, 8000);
window.addEventListener("online", reconnectBoard);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) reconnectBoard();
});
$("orders-list").addEventListener("click", (event) => {
  const edit = event.target.closest("[data-edit]");
  if (edit) {
    location.href = `/?editOrder=${encodeURIComponent(edit.dataset.edit)}`;
    return;
  }
  const target = event.target.closest("[data-order], [data-open-order]");
  if (!target) return;
  void openOrder(target.dataset.order || target.dataset.openOrder);
});
$("orders-list").addEventListener("keydown", (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (event.target.closest('button, a, input, select')) return;
  const row = event.target.closest('[data-open-order]');
  if (!row) return;
  event.preventDefault();
  void openOrder(row.dataset.openOrder);
});

const LANE_CHIPS = [
  { key: "pending", label: "Pending" },
  { key: "ready", label: "Ready" },
  { key: "out", label: "Out" },
  { key: "done", label: "Done" },
];

/** Status strip above the board: counts per status (tap to filter), unpaid total, last update. */
/** Rider app sync is failing: tell the cashier to give orders to riders from here. */
function renderRiderAppBanner(health) {
  const box = $("rider-app-banner");
  if (!box) return;
  const since = health?.failingSince ? new Date(health.failingSince).getTime() : NaN;
  // Short blips (one failed sync) stay quiet; show after ~45 seconds of failures.
  const offline = Boolean(health?.configured) && Number.isFinite(since) && Date.now() - since > 45000;
  box.hidden = !offline;
  if (!offline) return;
  const last = health.lastOkAt ? new Date(health.lastOkAt) : null;
  const mins = last ? Math.max(1, Math.round((Date.now() - last.getTime()) / 60000)) : null;
  const lastText = last
    ? `last sync ${last.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (${mins} min ago)`
    : "not synced since the POS started";
  box.replaceChildren();
  const strong = document.createElement("strong");
  strong.textContent = "Rider app offline";
  const text = document.createElement("span");
  text.textContent = ` · ${lastText} · give orders with 🛵 Assign on Delivery cards. They reach the rider app when the internet is back.`;
  box.append(strong, text);
}

function renderBoardSummary(summary) {
  const host = $("board-lanes");
  if (!host) return;
  // Older server without board counts: hide the strip instead of showing zeros.
  host.hidden = !summary;
  const lanes = summary?.lanes || {};
  const isDelivery = state.behavior === "DELIVERY";
  const showOut = isDelivery || !state.behavior;
  host.innerHTML = LANE_CHIPS.filter((c) => c.key !== "out" || showOut || Number(lanes.out || 0) > 0)
    .map((c) => {
      const on = state.lane === c.key;
      return `<button type="button" class="board-lane-chip lane-${c.key}${on ? " is-on" : ""}" data-lane="${c.key}" aria-pressed="${on}"><strong>${Number(lanes[c.key] || 0)}</strong>${c.label}</button>`;
    })
    .join("");
  const unpaid = $("board-unpaid");
  const cents = Number(summary?.unpaidCents || 0);
  unpaid.hidden = !(cents > 0);
  if (cents > 0) unpaid.innerHTML = `<strong>${escapeHtml(state.money.format(cents))}</strong>Unpaid`;
  const hide = $("board-hide-done");
  if (hide) {
    hide.checked = state.hideDone;
    hide.disabled = Boolean(state.lane);
    hide.closest(".board-hide-done")?.setAttribute(
      "title",
      state.hideDone && isSearching() ? "Searching: finished bills are shown too" : ""
    );
  }
  const searchNote = $("board-search-note");
  if (searchNote) searchNote.hidden = !(state.hideDone && isSearching() && !state.lane);
  const t = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  $("board-updated").textContent = `Updated ${t}`;
}

$("board-lanes")?.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-lane]");
  if (!chip) return;
  state.lane = state.lane === chip.dataset.lane ? "" : chip.dataset.lane;
  state.boardPage = 1;
  void loadBoard({ force: true });
});
$("board-hide-done")?.addEventListener("change", () => {
  state.hideDone = $("board-hide-done").checked;
  try {
    localStorage.setItem("gtct.orders.hideDone", state.hideDone ? "1" : "0");
  } catch {
    /* not remembered */
  }
  state.boardPage = 1;
  void loadBoard({ force: true });
});
let tokenTimer = 0;
$("order-token")?.addEventListener("input", () => {
  const el = $("order-token");
  const digits = el.value.replace(/\D/g, "");
  if (digits !== el.value) el.value = digits;
  window.clearTimeout(tokenTimer);
  tokenTimer = window.setTimeout(onOrderSearchChanged, 250);
});

function shiftDayLabel(businessDate) {
  const d = new Date(`${businessDate}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return businessDate;
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

/** Whole days between the shift's business date and today (local). */
function shiftAgeDays(businessDate) {
  const start = new Date(`${businessDate}T00:00:00`);
  if (!Number.isFinite(start.getTime())) return 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today - start) / 86400000));
}

// Shift UI is intentionally operational only. It NEVER settles Cash/Bank.
async function loadShift() {
  const result = await api('/v1/business-shift');
  if (!result.ok) {
    $('shift-info').textContent = result.json?.error || 'Could not load business shift.';
    return;
  }
  const active = result.json.active;
  state.activeShift = active;
  if (active) {
    const age = shiftAgeDays(active.businessDate);
    $('shift-info').innerHTML =
      `<strong>Shift: ${escapeHtml(shiftDayLabel(active.businessDate))}</strong> · Next token ${escapeHtml(String(active.nextTokenNumber).padStart(3, '0'))}` +
      (age >= 1 ? ` <span class="shift-age-warn">Shift open ${age} day${age === 1 ? '' : 's'}</span>` : '');
  } else {
    $('shift-info').textContent = `No shift${result.json.requiresManualStart ? ' — open to take orders' : ''}`;
  }
  // Cashier or admin may open / close the shift.
  const admin = state.role === 'admin' || state.role === 'cashier';
  $('shift-actions').hidden = !admin;
  $('shift-close').hidden = !admin || !active;
  $('shift-open').hidden = !admin || Boolean(active);
  $('shift-next-date').hidden = !admin || Boolean(active);
  if (!active) $('shift-next-date').value = result.json.suggestedBusinessDate || '';
}
$('shift-close').addEventListener('click', async () => {
  const active = state.activeShift;
  if (!active || state.role !== 'admin') return;
  const approved = confirm(`Close shift ${active.businessDate}? New orders will be blocked until you open the next shift. This does NOT settle payments or delivery cash.`);
  if (!approved) return;
  const result = await api('/v1/business-shift/close', {
    method: 'POST', body: JSON.stringify({ shiftId: active.shiftId, confirm: true }),
  });
  if (!result.ok) { setStatus(result.json?.error || 'Could not close shift.'); return; }
  await loadShift();
  if (state.period === "shift") void refreshCurrentView();
});
$('shift-open').addEventListener('click', async () => {
  if (state.role !== 'admin' || state.activeShift) return;
  const businessDate = $('shift-next-date').value;
  if (!businessDate) { setStatus('Choose the business date.'); return; }
  const result = await api('/v1/business-shift/open', {
    method: 'POST', body: JSON.stringify({ businessDate }),
  });
  if (!result.ok) { setStatus(result.json?.error || 'Could not open shift.'); return; }
  await loadShift();
  if (state.period === "shift") void refreshCurrentView();
});

const session = await api("/v1/session/me");
if (session.ok && session.json?.authenticated) {
  state.role = session.json.role;
  state.staff = Boolean(session.json.staff);
  state.permissions = session.json.permissions || [];
  state.fullName = session.json.fullName || "";
  void showMain();
} else {
  showLogin();
}
