import { askPrint } from "./printAsk.js?v=2";
import { openCreditReceipt } from "./creditReceipt.js?v=pr1";
import { mountOpeningBalance } from "./openingBalance.js?v=1";
const state = {
  role: null,
  permissions: [],
  customers: [],
  total: 0,
  limit: 50,
  offset: 0,
  q: "",
  editingId: "",
  editingAddressId: "", // saved address loaded into the form (empty = new address)
  editingCustomer: null,
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...options,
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
  return { ok: res.ok, status: res.status, json, text };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setLoginError(message = "") {
  const el = $("login-error");
  if (!el) return;
  el.hidden = !message;
  el.textContent = message || "";
}

function showLogin(msg = "") {
  $("login-view").hidden = false;
  $("main-view").hidden = true;
  setLoginError(msg);
}

function canManageCustomers() {
  if (state.role === "admin") return true;
  return state.permissions.includes("customers.manage");
}

function showMain() {
  $("login-view").hidden = true;
  $("main-view").hidden = false;
  $("session-role").textContent = state.role || "";
  const isAdmin = state.role === "admin";
  $("menu-setup-link").hidden = !isAdmin;
  $("shop-settings-link").hidden = !isAdmin;
  $("settings-link").hidden = !isAdmin;
  $("users-link").hidden = !(isAdmin && state.permissions.includes("staff.manage"));
  const terminalsLink = $("terminals-link");
  if (terminalsLink) terminalsLink.hidden = !(isAdmin && state.permissions.includes("staff.manage"));
  const allowed = canManageCustomers();
  $("denied-block").hidden = allowed;
  $("customers-shell").hidden = !allowed;
  if (allowed) void loadCustomers();
}

function setStatus(message = "", tone = "") {
  const el = $("customer-status");
  if (!el) return;
  el.hidden = !message;
  el.textContent = message || "";
  el.dataset.tone = tone || "";
}

function formatAddress(customer) {
  const addr = customer.addresses?.length
    ? customer.addresses.find((a) => a.isDefault) || customer.addresses[0]
    : customer.blockNumber || customer.buildingNumber || customer.roadNumber
      ? customer
      : null;
  if (!addr) return "—";
  return [
    addr.label || "",
    addr.buildingNumber ? `Bldg ${addr.buildingNumber}` : "",
    addr.flatNumber ? `Flat ${addr.flatNumber}` : "",
    addr.roadNumber ? `Road ${addr.roadNumber}` : "",
    addr.blockNumber ? `Block ${addr.blockNumber}` : "No block",
    addr.addressNote || "",
    addr.phone || (addr === customer ? customer.addressPhone : "") || "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function canReceivePayment() {
  return state.role === "admin" || (state.role === "cashier" && (state.permissions || []).includes("sales.payment.receive"));
}
function creditMoney(cents) {
  const d = Number(state.currencyDecimals ?? 3);
  return `${state.currencyLabel || "BD"} ${(Number(cents || 0) / 10 ** d).toFixed(d)}`;
}

/** Advance balance + history; Admin can give it back in cash. */
async function openAdvance(customerId) {
  let dlg = document.getElementById("advance-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "advance-dialog";
    dlg.className = "pe-dialog";
    document.body.append(dlg);
  }
  dlg.innerHTML = `<div class="pe-panel"><p class="pe-loading">Loading…</p></div>`;
  if (!dlg.open) dlg.showModal();
  const [res, bankRes] = await Promise.all([
    api(`/v1/customers/${encodeURIComponent(customerId)}/advance`),
    api("/v1/bank-accounts"),
  ]);
  const d = res.json || {};
  const accounts = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
  if (!res.ok) {
    dlg.innerHTML = `<div class="pe-panel"><p class="pe-error">${escapeHtml(d.error || "Could not load the advance.")}</p>
      <button type="button" class="btn ghost pe-full" data-x>Close</button></div>`;
    dlg.querySelector("[data-x]").addEventListener("click", () => dlg.close());
    return;
  }
  const c = d.customer || {};
  const rows = (d.history || []).map((h) => `<li><span>${escapeHtml(h.businessDate)} · ${escapeHtml(h.label)}${h.ref ? ` · ${escapeHtml(h.ref)}` : ""}${h.by ? ` · ${escapeHtml(h.by)}` : ""}</span>
      <strong class="${h.amountCents < 0 ? "adv-minus" : "adv-plus"}">${h.amountCents < 0 ? "−" : "+"}${escapeHtml(creditMoney(Math.abs(h.amountCents)))}</strong></li>`).join("");
  const admin = state.role === "admin";
  dlg.innerHTML = `<div class="pe-panel">
      <header class="pe-head"><div><h2 class="pe-title">Customer advance</h2>
        <p class="pe-sub">${escapeHtml([c.customerCode, c.name, c.phone].filter(Boolean).join(" · "))}</p></div>
        <button type="button" class="btn ghost pe-x" data-x aria-label="Close">✕</button></header>
      <div class="pc-due"><span>Advance available</span><strong>${escapeHtml(creditMoney(d.balanceCents))}</strong></div>
      ${admin && d.balanceCents > 0 ? `<p class="pe-label">Give advance back to the customer</p>
        <div class="pc-methods" role="radiogroup" aria-label="Give back by">
          <label><input type="radio" name="adv-ret-how" value="CASH" checked /><span>Cash</span></label>
          <label><input type="radio" name="adv-ret-how" value="BANK" ${accounts.length ? "" : "disabled"} /><span>Bank</span></label>
        </div>
        <label class="pe-bank" data-bankrow hidden><span>Bank account</span>
          <select data-bank><option value="">Select account</option>${accounts.map((a) =>
            `<option value="${escapeHtml(a.accountId)}">${escapeHtml(`${a.displayName} · ${a.bankName}`)}</option>`).join("")}</select></label>
        <label class="pe-row"><span class="pe-row-name">Amount</span>
        <input class="pe-amount" data-ret inputmode="decimal" autocomplete="off" placeholder="${escapeHtml((d.balanceCents / 10 ** Number(state.currencyDecimals ?? 3)).toFixed(Number(state.currencyDecimals ?? 3)))}" /></label>
        <input class="pe-reason-input" data-note maxlength="200" placeholder="Note (optional)" />
        <p class="pe-error" data-err hidden></p>
        <button type="button" class="btn primary pe-full" data-give>Give back</button>` : ""}
      <p class="pe-label">History</p>
      <ul class="cr-bill-items adv-history">${rows || `<li><span class="muted">No advance yet.</span></li>`}</ul>
      <button type="button" class="btn ghost pe-full" data-x>Close</button>
    </div>`;
  dlg.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", () => dlg.close()));
  const how = () => dlg.querySelector('input[name="adv-ret-how"]:checked')?.value || "CASH";
  const bankSel = dlg.querySelector("[data-bank]");
  if (bankSel && accounts.length === 1) bankSel.value = accounts[0].accountId;
  dlg.querySelectorAll('input[name="adv-ret-how"]').forEach((r) => r.addEventListener("change", () => {
    dlg.querySelector("[data-bankrow]").hidden = how() !== "BANK";
  }));
  dlg.querySelector("[data-give]")?.addEventListener("click", async (ev) => {
    const dec = Number(state.currencyDecimals ?? 3);
    const raw = String(dlg.querySelector("[data-ret]").value || "").trim();
    const cents = Math.round(Number(raw) * 10 ** dec);
    const err = dlg.querySelector("[data-err]");
    if (!raw || !Number.isFinite(cents) || cents <= 0) { err.hidden = false; err.textContent = "Enter the amount to give back."; return; }
    const byBank = how() === "BANK";
    if (byBank && !bankSel?.value) { err.hidden = false; err.textContent = "Select the bank account."; return; }
    const btn = ev.currentTarget;
    btn.disabled = true;
    const r = await api(`/v1/customers/${encodeURIComponent(customerId)}/advance/return`, {
      method: "POST",
      body: JSON.stringify({ cashCents: byBank ? 0 : cents, bankCents: byBank ? cents : 0,
        bankAccountId: byBank ? bankSel.value : undefined, note: dlg.querySelector("[data-note]").value.trim(),
        submissionId: `advret_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}` }),
    });
    if (!r.ok) { btn.disabled = false; err.hidden = false; err.textContent = r.json?.error || "Could not save."; return; }
    const pay = r.json?.payment;
    if (pay?.paymentId) {
      const answer = await askPrint({ title: `Payment ${pay.paymentNo} saved`, question: "Print the voucher?" });
      if (answer) await api(`/v1/advance-payments/${encodeURIComponent(pay.paymentId)}/print`, { method: "POST", body: "{}" });
    }
    await loadCustomers?.();
    void openAdvance(customerId);
  });
}

function renderRows() {
  const host = $("customer-rows");
  if (!host) return;
  if (!state.customers.length) {
    host.innerHTML = `<tr><td colspan="6" class="muted">No customers found.</td></tr>`;
  } else {
    host.innerHTML = state.customers
      .map((row) => {
        const count = row.addresses?.length || 0;
        return `<tr data-id="${escapeHtml(row.customerId)}">
          <td><span class="cust-code">${escapeHtml(row.customerCode || "—")}</span></td>
          <td><strong>${escapeHtml(row.name || "")}</strong></td>
          <td>${escapeHtml(row.phone || "")}</td>
          <td><div class="customers-addr">${escapeHtml(formatAddress(row) || "—")}</div></td>
          <td>${count}</td>
          <td class="customers-actions">
            <button type="button" class="btn ghost small" data-edit="${escapeHtml(row.customerId)}">Edit</button>
            ${Number(row.advanceCents) > 0 && canReceivePayment()
              ? `<button type="button" class="btn ghost small" data-advance="${escapeHtml(row.customerId)}" title="Advance balance">💵 Advance ${escapeHtml(creditMoney(row.advanceCents))}</button>`
              : ""}
            ${Number(row.creditOpenCents) > 0 && canReceivePayment()
              ? `<button type="button" class="btn primary small" data-receive="${escapeHtml(row.customerId)}" title="Credit due">💰 ${escapeHtml(creditMoney(row.creditOpenCents))}</button>`
              : ""}
          </td>
        </tr>`;
      })
      .join("");
  }
  host.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => openEdit(btn.getAttribute("data-edit")));
  });
  host.querySelectorAll("[data-advance]").forEach((btn) => {
    btn.addEventListener("click", () => void openAdvance(btn.getAttribute("data-advance")));
  });
  host.querySelectorAll("[data-receive]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void openCreditReceipt({
        customerId: btn.getAttribute("data-receive"),
        isAdmin: state.role === "admin",
        api: (path, method = "GET", body) => api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
        onDone: async () => {
          await loadCustomers?.();
        },
      });
    });
  });
  const from = state.total ? state.offset + 1 : 0;
  const to = Math.min(state.offset + state.customers.length, state.total);
  $("customer-page-label").textContent = state.total
    ? `${from}–${to} of ${state.total}`
    : "0 customers";
  $("customer-prev").disabled = state.offset <= 0;
  $("customer-next").disabled = state.offset + state.limit >= state.total;
}

async function loadCustomers() {
  if (!canManageCustomers()) return;
  setStatus("Loading…");
  const params = new URLSearchParams({
    list: "1",
    limit: String(state.limit),
    offset: String(state.offset),
  });
  if (state.q) params.set("q", state.q);
  const res = await api(`/v1/customers?${params}`);
  if (!res.ok) {
    setStatus(res.json?.error || "Could not load customers.", "bad");
    return;
  }
  state.customers = res.json.customers || [];
  state.total = Number(res.json.total) || 0;
  setStatus("");
  renderRows();
}

function clearAddressFields() {
  for (const id of [
    "ce-label",
    "ce-building",
    "ce-flat",
    "ce-road",
    "ce-block",
    "ce-note",
    "ce-address-phone",
  ]) {
    if ($(id)) $(id).value = "";
  }
}

function addressFormBody() {
  return {
    label: $("ce-label")?.value || "",
    buildingNumber: $("ce-building")?.value || "",
    flatNumber: $("ce-flat")?.value || "",
    roadNumber: $("ce-road")?.value || "",
    blockNumber: $("ce-block")?.value || "",
    addressNote: $("ce-note")?.value || "",
    addressPhone: $("ce-address-phone")?.value || "",
  };
}

function addressFieldsFilled(body = addressFormBody()) {
  return ["label", "buildingNumber", "flatNumber", "roadNumber", "blockNumber", "addressNote", "addressPhone"].some(
    (key) => String(body[key] || "").trim()
  );
}

function openCreate() {
  state.editingId = "";
  state.editingAddressId = "";
  state.editingCustomer = null;
  if ($("ce-saved-wrap")) $("ce-saved-wrap").hidden = true;
  $("customer-edit-title").textContent = "Add customer";
  $("ce-address-fields").hidden = false;
  if ($("ce-address-heading")) $("ce-address-heading").hidden = true;
  $("ce-name").value = "";
  $("ce-phone").value = "";
  clearAddressFields();
  $("ce-error").hidden = true;
  void mountOpeningBalance($("ce-opening"), { api, customerId: "", isAdmin: state.role === "admin" });
  $("customer-edit-dialog")?.showModal();
  $("ce-name")?.focus();
}

function addressLine(addr) {
  return [
    addr.buildingNumber ? `Bldg ${addr.buildingNumber}` : "",
    addr.flatNumber ? `Flat ${addr.flatNumber}` : "",
    addr.roadNumber ? `Road ${addr.roadNumber}` : "",
    addr.blockNumber ? `Block ${addr.blockNumber}` : "No block",
    addr.addressNote || "",
    addr.phone ? `Tel ${addr.phone}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function escapeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Address form: a new address, or the saved address being edited. */
function setAddressFormMode(addr = null) {
  state.editingAddressId = addr?.addressId || "";
  clearAddressFields();
  if (addr) {
    $("ce-label").value = addr.label || "";
    $("ce-building").value = addr.buildingNumber || "";
    $("ce-flat").value = addr.flatNumber || "";
    $("ce-road").value = addr.roadNumber || "";
    $("ce-block").value = addr.blockNumber || "";
    $("ce-note").value = addr.addressNote || "";
    $("ce-address-phone").value = addr.phone || "";
  }
  const heading = $("ce-address-heading");
  if (heading) {
    heading.hidden = false;
    heading.textContent = addr
      ? `Editing address “${addr.label || "Home"}”. Change the fields and press Save.`
      : "Add a new address (optional). Leave blank to only update name and number.";
  }
  const addNew = $("ce-add-new");
  if (addNew) addNew.textContent = addr ? "Cancel edit" : "+ Add new address";
  renderSavedAddresses();
  if (addr) $("ce-building")?.focus();
}

function renderSavedAddresses() {
  const wrap = $("ce-saved-wrap");
  const list = $("ce-saved-list");
  const customer = state.editingCustomer;
  if (!wrap || !list) return;
  const addresses = (customer?.addresses || []).filter((a) => a.isActive !== false);
  wrap.hidden = !state.editingId;
  if (!addresses.length) {
    list.innerHTML = '<li class="ce-saved-empty muted">No saved address yet.</li>';
    return;
  }
  list.innerHTML = addresses
    .map((a) => {
      const editing = a.addressId === state.editingAddressId;
      return `<li class="ce-saved-item${editing ? " is-editing" : ""}">
        <div class="ce-saved-text">
          <strong>${escapeText(a.label || "Home")}</strong>
          ${a.isDefault ? '<span class="ce-badge">Default</span>' : ""}
          ${editing ? '<span class="ce-badge ce-badge-edit">Editing</span>' : ""}
          <div class="muted">${escapeText(addressLine(a)) || "—"}</div>
        </div>
        <div class="ce-saved-actions">
          <button type="button" class="btn ghost small" data-addr-edit="${escapeText(a.addressId)}">Edit</button>
          ${a.isDefault ? "" : `<button type="button" class="btn ghost small" data-addr-default="${escapeText(a.addressId)}">Make default</button>`}
          <button type="button" class="btn ghost small danger" data-addr-remove="${escapeText(a.addressId)}">Remove</button>
        </div>
      </li>`;
    })
    .join("");
}

async function reloadEditingCustomer() {
  const res = await api(`/v1/customers/${encodeURIComponent(state.editingId)}`);
  if (res.ok && res.json?.customer) state.editingCustomer = res.json.customer;
  renderSavedAddresses();
}

async function onSavedAddressClick(event) {
  const btn = event.target?.closest?.("button");
  if (!btn || !state.editingCustomer) return;
  const addresses = state.editingCustomer.addresses || [];
  const err = $("ce-error");
  err.hidden = true;
  if (btn.dataset.addrEdit) {
    setAddressFormMode(addresses.find((a) => a.addressId === btn.dataset.addrEdit) || null);
    return;
  }
  if (btn.dataset.addrDefault) {
    const addr = addresses.find((a) => a.addressId === btn.dataset.addrDefault);
    if (!addr) return;
    btn.disabled = true;
    const res = await api(
      `/v1/customers/${encodeURIComponent(state.editingId)}/addresses/${encodeURIComponent(addr.addressId)}`,
      {
        method: "PUT",
        body: JSON.stringify({
          label: addr.label || "",
          buildingNumber: addr.buildingNumber || "",
          flatNumber: addr.flatNumber || "",
          roadNumber: addr.roadNumber || "",
          blockNumber: addr.blockNumber || "",
          addressNote: addr.addressNote || "",
          addressPhone: addr.phone || "",
          isDefault: true,
        }),
      }
    );
    if (!res.ok) {
      err.hidden = false;
      err.textContent = res.json?.error || "Could not change the default address.";
    }
    await reloadEditingCustomer();
    return;
  }
  if (btn.dataset.addrRemove) {
    const addr = addresses.find((a) => a.addressId === btn.dataset.addrRemove);
    if (!addr) return;
    if (!window.confirm(`Remove address “${addr.label || "Home"}”? Past orders keep their address.`)) return;
    btn.disabled = true;
    const res = await api(
      `/v1/customers/${encodeURIComponent(state.editingId)}/addresses/${encodeURIComponent(addr.addressId)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      err.hidden = false;
      err.textContent = res.json?.error || "Could not remove the address.";
    }
    if (state.editingAddressId === addr.addressId) setAddressFormMode(null);
    await reloadEditingCustomer();
  }
}

async function openEdit(customerId) {
  const row = state.customers.find((c) => c.customerId === customerId);
  if (!row) return;
  state.editingId = customerId;
  state.editingCustomer = row;
  $("customer-edit-title").textContent = row.customerCode ? `Edit customer · ${row.customerCode}` : "Edit customer";
  $("ce-address-fields").hidden = false;
  $("ce-name").value = row.name || "";
  $("ce-phone").value = row.phone || "";
  $("ce-error").hidden = true;
  setAddressFormMode(null);
  void mountOpeningBalance($("ce-opening"), { api, customerId, isAdmin: state.role === "admin" });
  $("customer-edit-dialog")?.showModal();
  $("ce-name")?.focus();
  await reloadEditingCustomer();
}

async function saveCustomer(event) {
  event.preventDefault();
  const err = $("ce-error");
  err.hidden = true;
  const name = $("ce-name")?.value || "";
  const phone = $("ce-phone")?.value || "";
  const address = addressFormBody();
  const addingAddress = addressFieldsFilled(address);

  if (state.editingId) {
    const res = await api(`/v1/customers/${encodeURIComponent(state.editingId)}`, {
      method: "PUT",
      body: JSON.stringify({ name, phone }),
    });
    if (!res.ok) {
      err.hidden = false;
      err.textContent = res.json?.error || "Could not save.";
      return;
    }
    if (state.editingAddressId) {
      const addrRes = await api(
        `/v1/customers/${encodeURIComponent(state.editingId)}/addresses/${encodeURIComponent(state.editingAddressId)}`,
        { method: "PUT", body: JSON.stringify(address) }
      );
      if (!addrRes.ok) {
        err.hidden = false;
        err.textContent = addrRes.json?.error || "Customer saved, but the address could not be updated.";
        return;
      }
    } else if (addingAddress) {
      const addrRes = await api(`/v1/customers/${encodeURIComponent(state.editingId)}/addresses`, {
        method: "POST",
        body: JSON.stringify(address),
      });
      if (!addrRes.ok) {
        err.hidden = false;
        err.textContent = addrRes.json?.error || "Customer saved, but the address could not be added.";
        return;
      }
    }
  } else {
    const body = { name, phone, ...address };
    const res = await api("/v1/customers", { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) {
      err.hidden = false;
      err.textContent = res.json?.error || "Could not save.";
      return;
    }
  }
  $("customer-edit-dialog")?.close();
  setStatus(
    state.editingId && (addingAddress || state.editingAddressId) ? "Customer and address saved." : "Customer saved.",
    "good"
  );
  await loadCustomers();
}

async function exportCsv() {
  const res = await fetch("/v1/customers/export", { credentials: "same-origin" });
  if (!res.ok) {
    setStatus("Export failed.", "bad");
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "customers.csv";
  a.click();
  URL.revokeObjectURL(url);
  setStatus("Exported customers.csv", "good");
}

async function runImport() {
  const err = $("import-error");
  const result = $("import-result");
  err.hidden = true;
  result.hidden = true;
  const text = String($("import-text")?.value || "").trim();
  if (!text) {
    err.hidden = false;
    err.textContent = "Paste CSV or choose a file.";
    return;
  }
  const res = await api("/v1/customers/import", {
    method: "POST",
    body: JSON.stringify({ csv: text }),
  });
  if (!res.ok) {
    err.hidden = false;
    err.textContent = res.json?.error || "Import failed.";
    return;
  }
  const data = res.json;
  result.hidden = false;
  result.textContent = `Created ${data.created}, updated ${data.updated}, addresses added ${data.addressesAdded}${
    data.errors?.length ? ` · ${data.errors.length} row error(s)` : ""
  }.`;
  await loadCustomers();
}

function applySession(data) {
  state.role = data?.role || "";
  state.permissions = Array.isArray(data?.permissions) ? data.permissions : [];
}

async function loadShopMoney() {
  const shop = await api("/v1/shop-settings");
  if (!shop.ok) return;
  const s = shop.json?.shop || shop.json || {};
  state.currencyLabel = s.currencyLabel || s.currencyCode || state.currencyLabel || "BD";
  state.currencyDecimals = Number(s.currencyDecimals ?? state.currencyDecimals ?? 3);
}

async function bootstrap() {
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    showLogin();
    return;
  }
  applySession(me.json);
  await loadShopMoney();
  showMain();
}

async function login() {
  setLoginError("");
  const username = $("login-username")?.value || "";
  const password = $("login-password")?.value || "";
  const res = await api("/v1/session/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    setLoginError(res.json?.error || "Sign in failed.");
    return;
  }
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    setLoginError("Signed in, but the session cookie was not kept.");
    return;
  }
  applySession(me.json);
  await loadShopMoney();
  showMain();
}

function bind() {
  $("login-btn")?.addEventListener("click", () => void login());
  $("toggle-password-btn")?.addEventListener("click", () => {
    const input = $("login-password");
    const btn = $("toggle-password-btn");
    if (!input || !btn) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "Hide" : "Show";
  });
  $("logout-btn")?.addEventListener("click", async () => {
    await api("/v1/session/logout", { method: "POST", body: "{}" });
    showLogin();
  });
  let timer = null;
  $("customer-search")?.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.q = $("customer-search")?.value.trim() || "";
      state.offset = 0;
      void loadCustomers();
    }, 200);
  });
  $("customer-refresh")?.addEventListener("click", () => void loadCustomers());
  $("customer-export")?.addEventListener("click", () => void exportCsv());
  $("customer-import-open")?.addEventListener("click", () => {
    $("import-error").hidden = true;
    $("import-result").hidden = true;
    $("customer-import-dialog")?.showModal();
  });
  $("customer-add")?.addEventListener("click", openCreate);
  $("customer-prev")?.addEventListener("click", () => {
    state.offset = Math.max(0, state.offset - state.limit);
    void loadCustomers();
  });
  $("customer-next")?.addEventListener("click", () => {
    state.offset += state.limit;
    void loadCustomers();
  });
  $("customer-edit-form")?.addEventListener("submit", (e) => void saveCustomer(e));
  $("ce-cancel")?.addEventListener("click", () => $("customer-edit-dialog")?.close());
  $("ce-saved-list")?.addEventListener("click", (e) => void onSavedAddressClick(e));
  $("ce-add-new")?.addEventListener("click", () => {
    setAddressFormMode(null);
    $("ce-label")?.focus();
  });
  $("import-cancel")?.addEventListener("click", () => $("customer-import-dialog")?.close());
  $("import-run")?.addEventListener("click", () => void runImport());
  $("import-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    $("import-text").value = await file.text();
  });
}

bind();
void bootstrap();
