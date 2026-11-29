const state = {
  role: null,
  permissions: [],
  customers: [],
  total: 0,
  limit: 50,
  offset: 0,
  q: "",
  editingId: "",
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
  const addr = customer.addresses?.find((a) => a.isDefault) || customer.addresses?.[0] || customer;
  if (!addr) return "—";
  return [
    addr.label || "",
    addr.buildingNumber ? `Bldg ${addr.buildingNumber}` : "",
    addr.flatNumber ? `Flat ${addr.flatNumber}` : "",
    addr.roadNumber ? `Road ${addr.roadNumber}` : "",
    addr.blockNumber ? `Block ${addr.blockNumber}` : "",
    addr.addressNote || "",
    addr.phone || customer.addressPhone || "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderRows() {
  const host = $("customer-rows");
  if (!host) return;
  if (!state.customers.length) {
    host.innerHTML = `<tr><td colspan="5" class="muted">No customers found.</td></tr>`;
  } else {
    host.innerHTML = state.customers
      .map((row) => {
        const count = row.addresses?.length || 0;
        return `<tr data-id="${escapeHtml(row.customerId)}">
          <td><strong>${escapeHtml(row.name || "")}</strong></td>
          <td>${escapeHtml(row.phone || "")}</td>
          <td><div class="customers-addr">${escapeHtml(formatAddress(row) || "—")}</div></td>
          <td>${count}</td>
          <td>
            <button type="button" class="btn ghost small" data-edit="${escapeHtml(row.customerId)}">Edit</button>
          </td>
        </tr>`;
      })
      .join("");
  }
  host.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => openEdit(btn.getAttribute("data-edit")));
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
  $("customer-edit-title").textContent = "Add customer";
  $("ce-address-fields").hidden = false;
  if ($("ce-address-heading")) $("ce-address-heading").hidden = true;
  $("ce-name").value = "";
  $("ce-phone").value = "";
  clearAddressFields();
  $("ce-error").hidden = true;
  $("customer-edit-dialog")?.showModal();
  $("ce-name")?.focus();
}

function openEdit(customerId) {
  const row = state.customers.find((c) => c.customerId === customerId);
  if (!row) return;
  state.editingId = customerId;
  $("customer-edit-title").textContent = "Edit customer";
  $("ce-address-fields").hidden = false;
  if ($("ce-address-heading")) $("ce-address-heading").hidden = false;
  $("ce-name").value = row.name || "";
  $("ce-phone").value = row.phone || "";
  clearAddressFields();
  $("ce-error").hidden = true;
  $("customer-edit-dialog")?.showModal();
  $("ce-name")?.focus();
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
    if (addingAddress) {
      if (!String(address.blockNumber || "").trim()) {
        err.hidden = false;
        err.textContent = "Enter a block number for the new address.";
        return;
      }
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
  setStatus(addingAddress && state.editingId ? "Customer and address saved." : "Customer saved.", "good");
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

async function bootstrap() {
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    showLogin();
    return;
  }
  applySession(me.json);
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
