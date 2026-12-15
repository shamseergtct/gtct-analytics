/**
 * Receipts page: customers who owe credit, search, receive payment (receipt),
 * and recent receipts with print / cancel.
 */
import { openCreditReceipt } from "./creditReceipt.js?v=pr1";
import { startAdvancePayments } from "./advancePayments.js?v=2";

const $ = (id) => document.getElementById(id);
const state = { role: "", permissions: [], money: { label: "BD", decimals: 3 }, customers: [], receipts: [], timer: 0 };

async function api(path, method = "GET", body) {
  try {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { error: "Connection lost." } };
  }
}

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function fmt(c) {
  const d = state.money.decimals;
  return `${state.money.label} ${(Number(c || 0) / 10 ** d).toFixed(d)}`;
}
function when(iso) {
  const t = new Date(iso);
  return Number.isFinite(t.getTime()) ? t.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
}

function dateText(d) {
  const t = new Date(`${d}T12:00:00`);
  return d && Number.isFinite(t.getTime()) ? t.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "—";
}

function paintCards() {
  const due = state.customers.reduce((n, c) => n + c.openCents, 0);
  const today = new Date().toDateString();
  const todayReceipts = state.receipts.filter((r) => r.status === "ACTIVE" && new Date(r.createdAt).toDateString() === today);
  const cards = [
    ["Customers with credit", String(state.customers.filter((c) => c.openCents > 0).length)],
    ["Total credit due", fmt(due), due > 0 ? "is-warn" : ""],
    ["Collected today", fmt(todayReceipts.reduce((n, r) => n + r.totalCents, 0))],
    ["Receipts today", String(todayReceipts.length)],
  ];
  $("rc-cards").innerHTML = `<div class="reports-stat-grid">${cards
    .map(([k, v, cls]) => `<div${cls ? ` class="${cls}"` : ""}><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`)
    .join("")}</div>`;
}

function paintCustomers() {
  const host = $("rc-customers");
  if (!state.customers.length) {
    host.innerHTML = `<p class="empty">${$("rc-search").value.trim() ? "No customer found with that search." : "No customer owes credit right now."}</p>`;
    return;
  }
  host.innerHTML = `<div class="reports-table-wrap"><table class="reports-table rc-table">
    <thead><tr><th>C-no.</th><th>Name</th><th>Phone</th><th class="num">Bills</th><th>Oldest bill</th><th>Last receipt</th><th class="num">Credit due</th><th class="act"></th></tr></thead>
    <tbody>${state.customers
      .map(
        (c) => `<tr>
        <td><span class="cust-code">${esc(c.customerCode || "—")}</span></td>
        <td><strong>${esc(c.name)}</strong></td>
        <td>${esc(c.phone)}</td>
        <td class="num">${c.billCount}</td>
        <td>${esc(dateText(c.oldestBillDate))}</td>
        <td>${c.lastReceiptAt ? esc(when(c.lastReceiptAt)) : "—"}</td>
        <td class="num"><strong class="${c.openCents > 0 ? "rc-due" : "rc-clear"}">${esc(fmt(c.openCents))}</strong></td>
        <td class="act">${c.openCents > 0 ? `<button type="button" class="btn primary small" data-receive="${esc(c.customerId)}">💰 Receive</button>` : `<button type="button" class="btn ghost small" data-receive="${esc(c.customerId)}">View</button>`}</td>
      </tr>`
      )
      .join("")}
    <tr class="reports-total-row"><td colspan="3"><strong>Total · ${state.customers.length} customer${state.customers.length === 1 ? "" : "s"}</strong></td><td class="num"><strong>${state.customers.reduce((n, c) => n + c.billCount, 0)}</strong></td><td></td><td></td><td class="num"><strong>${esc(fmt(state.customers.reduce((n, c) => n + c.openCents, 0)))}</strong></td><td></td></tr></tbody>
  </table></div>`;
  host.querySelectorAll("[data-receive]").forEach((b) =>
    b.addEventListener("click", () =>
      openCreditReceipt({
        customerId: b.dataset.receive,
        isAdmin: state.role === "admin",
        api,
        onDone: () => loadAll(),
      })
    )
  );
}

/** Bill numbers of a receipt: short on the row ("19 bills · A …"), tap to see all (wraps). */
function billsCellHtml(numbers, esc) {
  const list = (numbers || []).filter(Boolean);
  if (list.length <= 2) return esc(list.join(", ")) || "—";
  return `<details class="bills-more"><summary>${list.length} bills · ${esc(list[0])} …</summary><div class="bills-list">${esc(list.join(", "))}</div></details>`;
}

function paintReceipts() {
  const host = $("rc-receipts");
  if (!state.receipts.length) {
    host.innerHTML = `<p class="empty">No receipts yet.</p>`;
    return;
  }
  host.innerHTML = `<div class="reports-table-wrap"><table class="reports-table rc-table">
    <thead><tr><th>Receipt</th><th>When</th><th>Customer</th><th>Bills</th><th class="num">Cash</th><th class="num">Bank</th><th class="num">Advance</th><th class="num">Total</th><th>By</th><th class="act"></th></tr></thead>
    <tbody>${state.receipts
      .map(
        (r) => `<tr class="${r.status === "ACTIVE" ? "" : "rc-cancelled"}">
        <td><strong>${esc(r.receiptNo)}</strong>${r.status === "ACTIVE" ? "" : ` <span class="reports-warn">Cancelled</span>`}</td>
        <td>${esc(when(r.createdAt))}</td>
        <td>${r.customerCode ? `<span class="cust-code">${esc(r.customerCode)}</span> ` : ""}${esc(r.customerName)}</td>
        <td>${billsCellHtml(r.lines.map((l) => l.orderNumber), esc)}</td>
        <td class="num">${esc(fmt(r.cashCents))}</td>
        <td class="num">${esc(fmt(r.bankCents))}${r.bankShort ? ` <small class="reports-bank-name">${esc(r.bankShort)}</small>` : ""}</td>
        <td class="num">${r.advanceCents ? esc(fmt(r.advanceCents)) : "—"}</td>
        <td class="num"><strong>${esc(fmt(r.totalCents))}</strong></td>
        <td>${esc(r.createdBy)}</td>
        <td class="act">${r.status === "ACTIVE" ? `<button type="button" class="btn ghost small" data-print="${esc(r.receiptId)}">🖨 Print</button>` : ""}</td>
      </tr>`
      )
      .join("")}${(() => {
        const live = state.receipts.filter((r) => r.status === "ACTIVE");
        const sum = (k) => live.reduce((n, r) => n + r[k], 0);
        return `<tr class="reports-total-row"><td colspan="4"><strong>Total · ${live.length} receipt${live.length === 1 ? "" : "s"}</strong></td><td class="num"><strong>${esc(fmt(sum("cashCents")))}</strong></td><td class="num"><strong>${esc(fmt(sum("bankCents")))}</strong></td><td class="num"><strong>${esc(fmt(sum("advanceCents")))}</strong></td><td class="num"><strong>${esc(fmt(sum("totalCents")))}</strong></td><td></td><td></td></tr>`;
      })()}</tbody>
  </table></div>`;
  host.querySelectorAll("[data-print]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      const res = await api(`/v1/credit-receipts/${encodeURIComponent(b.dataset.print)}/print`, "POST", {});
      b.disabled = false;
      b.textContent = res.ok ? "✓ Sent" : "Failed";
      if (!res.ok) window.alert(res.json?.error || "Could not print.");
    })
  );
}

async function loadCustomers() {
  const q = $("rc-search").value.trim();
  const res = await api(`/v1/credit-customers${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  if (res.status === 404 && !res.json?.code) {
    $("rc-customers").innerHTML = `<p class="pe-error">The POS server is running an older version. Restart the POS server, then refresh this page.</p>`;
    return;
  }
  state.customers = res.ok ? res.json.customers || [] : [];
  paintCustomers();
  paintCards();
}

async function loadReceipts() {
  const res = await api("/v1/credit-receipts?limit=50");
  state.receipts = res.ok ? res.json.receipts || [] : [];
  paintReceipts();
  paintCards();
}

async function loadAll() {
  await Promise.all([loadCustomers(), loadReceipts()]);
}

async function boot() {
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    $("signin-view").hidden = false;
    return;
  }
  state.role = me.json.role || "";
  state.permissions = me.json.permissions || [];
  if (!(state.role === "admin" || (state.role === "cashier" && state.permissions.includes("sales.payment.receive")))) {
    $("signin-view").hidden = false;
    $("signin-view").querySelector("p").textContent = "You need Cashier or Admin payment permission for Receipts.";
    return;
  }
  const shop = await api("/v1/shop-settings");
  const s = shop.json?.shop || shop.json || {};
  state.money = {
    label: String(s.currencyLabel || s.currencyCode || "BD").replace(/:$/, ""),
    decimals: Number(s.currencyDecimals ?? 3),
  };
  $("main-view").hidden = false;
  $("rc-search").addEventListener("input", () => {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => void loadCustomers(), 250);
  });
  $("rc-refresh").addEventListener("click", () => void loadAll());
  // 💵 Payments tab (Admin): give customers their advance back.
  if (state.role === "admin") {
    $("rc-tabs").hidden = false;
    let paymentsStarted = false;
    const show = (tab) => {
      document.querySelectorAll("[data-rc-tab]").forEach((b) => {
        const on = b.dataset.rcTab === tab;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      $("rc-tab-receipts").hidden = tab !== "receipts";
      $("rc-tab-payments").hidden = tab !== "payments";
      if (tab === "payments" && !paymentsStarted) {
        paymentsStarted = true;
        startAdvancePayments({ api, money: state.money });
      }
      try { history.replaceState(null, "", tab === "payments" ? "#payments" : location.pathname); } catch { /* ignore */ }
    };
    document.querySelectorAll("[data-rc-tab]").forEach((b) => b.addEventListener("click", () => show(b.dataset.rcTab)));
    if (location.hash === "#payments") show("payments");
  }
  await loadAll();
}

void boot();
