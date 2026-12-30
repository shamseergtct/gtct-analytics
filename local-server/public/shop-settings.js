/**
 * Shop Settings — admin UI (Phase 1.7).
 */
import { createMoneyFormatter } from "./money.js";
import { pcTimeZone, timeZoneList, timeZoneMismatch } from "./tzCheck.js?v=1";
import { initVirtualKeyboard } from "./virtualKeyboard.js";

const $ = (id) => document.getElementById(id);

const state = {
  shop: null,
  savedSnapshot: "",
  dirty: false,
  role: null,
  orderCount: 0,
  testOrderCount: 0,
  orderTypes: [],
  blockRates: [],
  editingTypeId: null,
  editingRateId: null,
  bankAccounts: [],
  editingAccountId: null,
  backupConfirmPhrase: "",
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });
  let json = null;
  const text = await res.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json };
}

function showLogin(msg) {
  $("login-view").hidden = false;
  $("main-view").hidden = true;
  if (msg) {
    $("login-error").hidden = false;
    $("login-error").textContent = msg;
  }
}

function showMain() {
  $("login-view").hidden = true;
  $("main-view").hidden = false;
}

function setStatus(message, ok = true) {
  const el = $("save-status");
  el.hidden = !message;
  el.textContent = message || "";
  el.className = `status-line ${ok ? "ok" : "err"}`;
}

function snapshotForm() {
  return JSON.stringify(collectForm());
}

function markDirty() {
  const next = snapshotForm();
  state.dirty = next !== state.savedSnapshot;
  $("dirty-hint").hidden = !state.dirty;
}

function collectForm() {
  const taxMode =
    document.querySelector('input[name="tax-mode"]:checked')?.value ||
    "exclusive";
  return {
    displayName: $("f-display-name").value,
    legalName: $("f-legal-name").value,
    addressText: $("f-address").value,
    city: $("f-city").value,
    country: $("f-country").value,
    phone: $("f-phone").value,
    phoneSecondary: $("f-phone2").value,
    whatsapp: $("f-whatsapp").value,
    email: $("f-email").value,
    registrationNumber: $("f-registration").value,
    currencyPreset: $("f-currency-preset").value || undefined,
    currencyCode: $("f-currency-code").value,
    currencyLabel: $("f-currency-label").value,
    currencyDecimals: Number($("f-currency-decimals").value),
    cloudBridgeEnabled: Boolean($("f-cloud-bridge-enabled")?.checked),
    cloudClientId: $("f-cloud-client-id")?.value || "",
    cloudBridgeUrl: $("f-cloud-bridge-url")?.value || "",
    taxEnabled: $("f-tax-enabled").checked,
    taxName: $("f-tax-name").value,
    taxRatePercent: $("f-tax-rate").value,
    taxMode,
    taxRegistrationNumber: $("f-tax-reg").value,
    timezone: $("f-timezone").value,
    phoneCountryCode: $("f-phone-cc")?.value || "",
    dateFormat: $("f-date-format").value,
    subcategoryDisplay:
      document.querySelector('input[name="subcategory-display"]:checked')?.value || "cards",
    receipt: {
      showDisplayName: $("r-show-display").checked,
      showLegalName: $("r-show-legal").checked,
      showAddress: $("r-show-address").checked,
      showPhone: $("r-show-phone").checked,
      showWhatsapp: $("r-show-whatsapp").checked,
      showTaxName: $("r-show-tax-name").checked,
      showTaxNumber: $("r-show-tax-number").checked,
      showRegistration: $("r-show-registration").checked,
      showLogo: $("r-show-logo").checked,
      compact: $("r-compact") ? $("r-compact").checked : true,
      footer: $("f-receipt-footer").value,
    },
    customerCopy: {
      color: document.querySelector('input[name="copy-color"]:checked')?.value || "#0f3d5e",
      localTitle: $("f-copy-local-title")?.value || "",
      localThanks: $("f-copy-local-thanks")?.value || "",
    },
  };
}

function fillForm(shop) {
  $("f-display-name").value = shop.displayName || "";
  $("f-legal-name").value = shop.legalName || "";
  $("f-address").value = shop.addressText || "";
  $("f-city").value = shop.city || "";
  $("f-country").value = shop.country || "";
  $("f-phone").value = shop.phone || "";
  $("f-phone2").value = shop.phoneSecondary || "";
  $("f-whatsapp").value = shop.whatsapp || "";
  $("f-email").value = shop.email || "";
  $("f-registration").value = shop.registrationNumber || "";

  $("f-currency-preset").value = "";
  $("f-currency-code").value = shop.currencyCode || "";
  $("f-currency-label").value = shop.currencyLabel || "";
  $("f-currency-decimals").value = String(shop.currencyDecimals ?? 2);
  if ($("f-cloud-bridge-enabled")) {
    $("f-cloud-bridge-enabled").checked = Boolean(shop.cloudBridgeEnabled);
  }
  if ($("f-cloud-client-id")) $("f-cloud-client-id").value = shop.cloudClientId || "";
  if ($("f-cloud-bridge-url")) $("f-cloud-bridge-url").value = shop.cloudBridgeUrl || "";
  fillTimeZone(shop.timezone || "UTC");
  if ($("f-phone-cc")) $("f-phone-cc").value = shop.phoneCountryCode || "";
  $("f-date-format").value = shop.dateFormat || "YYYY-MM-DD";
  const subDisplay = shop.subcategoryDisplay === "pills" ? "pills" : "cards";
  document.querySelectorAll('input[name="subcategory-display"]').forEach((r) => {
    r.checked = r.value === subDisplay;
  });

  $("f-tax-enabled").checked = Boolean(shop.taxEnabled);
  $("f-tax-name").value = shop.taxName || "VAT";
  $("f-tax-rate").value = shop.taxRatePercent || "0";
  $("f-tax-reg").value = shop.taxRegistrationNumber || "";
  const mode = shop.taxMode === "inclusive" ? "inclusive" : "exclusive";
  document.querySelectorAll('input[name="tax-mode"]').forEach((el) => {
    el.checked = el.value === mode;
  });

  const r = shop.receipt || {};
  $("r-show-display").checked = r.showDisplayName !== false;
  $("r-show-legal").checked = Boolean(r.showLegalName);
  $("r-show-address").checked = r.showAddress !== false;
  $("r-show-phone").checked = r.showPhone !== false;
  if ($("r-compact")) $("r-compact").checked = r.compact !== false;
  $("r-show-whatsapp").checked = r.showWhatsapp !== false;
  $("r-show-tax-name").checked = r.showTaxName !== false;
  $("r-show-tax-number").checked = r.showTaxNumber !== false;
  $("r-show-registration").checked = Boolean(r.showRegistration);
  $("r-show-logo").checked = r.showLogo !== false;
  $("f-receipt-footer").value = r.footer || "Thank you! Visit again.";
  const cc = shop.customerCopy || {};
  const color = cc.color || "#0f3d5e";
  document.querySelectorAll('input[name="copy-color"]').forEach((el) => { el.checked = el.value === color; });
  if (!document.querySelector('input[name="copy-color"]:checked')) {
    const navy = document.querySelector('input[name="copy-color"][value="#0f3d5e"]');
    if (navy) navy.checked = true;
  }
  if ($("f-copy-local-title")) $("f-copy-local-title").value = cc.localTitle || "";
  if ($("f-copy-local-thanks")) $("f-copy-local-thanks").value = cc.localThanks || "";

  renderLogo(shop);
  syncTaxUi();
  updateMoneyExample();
  state.savedSnapshot = snapshotForm();
  state.dirty = false;
  $("dirty-hint").hidden = true;
}

function renderLogo(shop) {
  const host = $("logo-preview");
  if (shop.logoUrl) {
    host.innerHTML = `<img src="${shop.logoUrl}" alt="Shop logo" />`;
  } else {
    host.textContent = "No logo";
  }
}

function syncTaxUi() {
  const on = $("f-tax-enabled").checked;
  $("tax-fields").dataset.disabled = on ? "0" : "1";
  $("tax-disabled-note").hidden = on;
}

function updateMoneyExample() {
  const label = $("f-currency-label").value || $("f-currency-code").value;
  const dec = Number($("f-currency-decimals").value || 2);
  const sample = (1500 / 10 ** dec).toFixed(dec);
  $("money-example").textContent = `Example: ${label} ${sample} (1500 minor units). Changing decimals does not rescale stored prices.`;
  $("currency-pill").textContent = `${$("f-currency-code").value || "—"} · ${dec} DP`;
}

function switchTab(tab) {
  document.querySelectorAll(".shop-tabs .ms-tab").forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  ["profile", "tax", "currency", "receipt", "orders", "banks", "backup"].forEach((id) => {
    const panel = $(`panel-${id}`);
    if (panel) panel.hidden = id !== tab;
  });
  const saveBar = document.querySelector(".ss-save-bar");
  if (saveBar) saveBar.hidden = tab === "orders" || tab === "banks" || tab === "backup";
  if (tab === "receipt") refreshPreview();
  if (tab === "orders") loadOrderDelivery();
  if (tab === "banks") void loadBankAccounts();
  if (tab === "backup") void loadBackupPanel();
}

function updateOrderLockUi() {
  const text = $("order-lock-text");
  const btn = $("clear-orders-btn");
  const n = Number(state.orderCount || 0);
  const t = Number(state.testOrderCount || 0);
  if (!text || !btn) return;
  if (n <= 0) {
    text.textContent =
      "No orders on file. Currency and decimal precision can be changed (menu confirmation still required).";
    btn.disabled = true;
    btn.textContent = "Clear test orders";
  } else {
    text.textContent = `Currency/precision is locked while orders exist (${n} total, ${t} test). Clearing removes test orders and their MOCK print jobs only — menu and settings are kept.`;
    btn.disabled = t <= 0;
    btn.textContent =
      t > 0 ? `Clear ${t} test order${t === 1 ? "" : "s"}` : "No test orders to clear";
  }
}

async function loadShop() {
  const res = await api("/v1/shop-settings");
  if (!res.ok) {
    if (res.status === 401) {
      showLogin("Session expired. Sign in again.");
      return;
    }
    setStatus(res.json?.error || "Failed to load settings", false);
    return;
  }
  state.shop = res.json.shop;
  state.orderCount = Number(res.json.orderCount || 0);
  state.testOrderCount = Number(res.json.testOrderCount || 0);
  fillForm(state.shop);
  updateOrderLockUi();
}

async function clearTestOrders() {
  const t = Number(state.testOrderCount || 0);
  if (t <= 0) {
    setStatus("No test orders to clear.", false);
    return;
  }
  const ok = confirm(
    `Permanently delete ${t} test order${t === 1 ? "" : "s"} and related MOCK print jobs?\n\n` +
      "Menu items, add-ons, and shop settings are not deleted. This cannot be undone."
  );
  if (!ok) return;
  const res = await api("/v1/test-orders", {
    method: "DELETE",
    body: JSON.stringify({ confirm: true }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "Could not clear orders", false);
    return;
  }
  state.orderCount = Number(res.json.remainingOrders || 0);
  state.testOrderCount = Number(res.json.remainingTestOrders || 0);
  updateOrderLockUi();
  setStatus(
    `Cleared ${res.json.deleted || 0} test order(s). You can change currency now.`
  );
}

async function syncCloudBridge() {
  const statusEl = $("cloud-bridge-sync-status");
  const btn = $("cloud-bridge-sync-btn");
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = "Syncing…";
  try {
    // Persist bridge fields first — sync reads saved shop settings, not the open form.
    const draft = collectForm();
    if (!draft.cloudBridgeEnabled || !String(draft.cloudClientId || "").trim()) {
      const msg = "Enable the bridge and enter a clientId, then Save Changes.";
      if (statusEl) statusEl.textContent = msg;
      setStatus(msg, false);
      return;
    }
    const saveRes = await api("/v1/shop-settings", {
      method: "PUT",
      body: JSON.stringify(draft),
    });
    if (!saveRes.ok) {
      const msg = saveRes.json?.error || "Save bridge settings failed";
      if (statusEl) statusEl.textContent = msg;
      setStatus(msg, false);
      return;
    }
    state.shop = saveRes.json.shop;
    fillForm(state.shop);
    state.savedSnapshot = snapshotForm();
    markDirty();

    const res = await api("/v1/cloud-delivery-bridge/sync", { method: "POST" });
    if (!res.ok) {
      const msg = res.json?.error || "Bridge sync failed";
      if (statusEl) statusEl.textContent = msg;
      setStatus(msg, false);
      return;
    }
    const result = res.json?.result || {};
    let msg;
    if (result.skipped) {
      const why = result.reason || "disabled";
      msg =
        why === "missing_secret"
          ? "Bridge skipped — this POS is not activated yet. Enter the activation code and tap Activate."
          : why === "missing_client_id"
            ? "Bridge skipped — clientId not saved."
            : `Bridge skipped (${why})`;
    } else {
      msg = `Published ${result.published || 0} · claims ${result.claimsApplied || 0} · status ${result.statusesApplied || 0} · payment ${result.paymentsApplied || 0}`;
    }
    if (statusEl) statusEl.textContent = msg;
    setStatus(msg, !result.skipped || result.reason === "disabled");
  } catch (err) {
    const msg = err?.message || "Bridge sync failed";
    if (statusEl) statusEl.textContent = msg;
    setStatus(msg, false);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showActivation(activation, note = "") {
  const on = Boolean(activation?.activated);
  $("cloud-activate-off").hidden = on;
  $("cloud-activate-on").hidden = !on;
  if (on) {
    $("cloud-activate-shop").textContent = activation.clientName || activation.clientId;
    $("cloud-activate-device").textContent = activation.deviceId;
  }
  // The shop is fixed by the activation; the clientId box only shows it.
  const clientInput = $("f-cloud-client-id");
  if (clientInput) {
    clientInput.readOnly = on;
    if (on) clientInput.value = activation.clientId;
  }
  const status = $("cloud-activate-status");
  if (status) {
    status.textContent = note;
    status.classList.toggle("ok", note.startsWith("✓"));
  }
}

async function loadActivationStatus() {
  try {
    const res = await api("/v1/cloud-delivery-bridge/activation");
    if (res.ok) showActivation(res.json?.activation);
  } catch {
    /* optional */
  }
}

async function activateThisPos() {
  const input = $("f-cloud-activation-code");
  const btn = $("cloud-activate-btn");
  const code = String(input?.value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 10) {
    showActivation(null, "Enter the 10-character code, like ABCDE-FGH23.");
    input?.focus();
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Activating…";
  }
  try {
    const res = await api("/v1/cloud-delivery-bridge/activate", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      showActivation(null, res.json?.error || "Activation failed.");
      return;
    }
    input.value = "";
    if (res.json?.shop) {
      state.shop = res.json.shop;
      fillForm(state.shop);
      state.savedSnapshot = snapshotForm();
      markDirty();
    }
    showActivation(res.json?.activation, "✓ Activated. Tap Sync now to test.");
    setStatus("POS activated", true);
  } catch (err) {
    showActivation(null, err?.message || "Activation failed.");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Activate";
    }
  }
}

async function deactivateThisPos() {
  if (!window.confirm("Disconnect this POS from the cloud? Delivery orders will stop syncing until it is activated again with a new code.")) {
    return;
  }
  const res = await api("/v1/cloud-delivery-bridge/activation", { method: "DELETE" });
  if (!res.ok) {
    showActivation({ activated: true }, res.json?.error || "Could not disconnect.");
    await loadActivationStatus();
    return;
  }
  showActivation(res.json?.activation, "Disconnected. Ask GTCT admin to also revoke this POS in the cloud.");
}

function showBridgeSecretStatus(secret, note = "") {
  const el = $("cloud-bridge-secret-status");
  const input = $("f-cloud-bridge-secret");
  const btn = $("cloud-bridge-secret-btn");
  if (!el || !input) return;
  const fromEnv = secret?.source === "environment";
  input.disabled = fromEnv;
  if (btn) btn.disabled = fromEnv;
  input.placeholder = secret?.set
    ? "Key saved ✓ — paste a new key only to replace it"
    : "Paste the key from Firebase";
  el.textContent =
    note ||
    (fromEnv
      ? "✓ Key is set by this PC's server settings."
      : secret?.set
        ? "✓ Key saved on this PC."
        : "No key saved yet — sync cannot start without it.");
  el.classList.toggle("ok", Boolean(secret?.set));
}

async function loadBridgeSecretStatus() {
  try {
    const res = await api("/v1/cloud-delivery-bridge/secret");
    if (res.ok) showBridgeSecretStatus(res.json?.secret);
  } catch {
    /* optional */
  }
}

async function saveBridgeSecret() {
  const input = $("f-cloud-bridge-secret");
  const btn = $("cloud-bridge-secret-btn");
  const value = String(input?.value || "").trim();
  if (!value) {
    showBridgeSecretStatus(null, "Paste the key first.");
    input?.focus();
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const res = await api("/v1/cloud-delivery-bridge/secret", {
      method: "PUT",
      body: JSON.stringify({ secret: value }),
    });
    if (!res.ok) {
      showBridgeSecretStatus(null, res.json?.error || "Could not save the key.");
      return;
    }
    input.value = "";
    showBridgeSecretStatus(res.json?.secret, "✓ Key saved. Tap Sync now to test it.");
    setStatus("Bridge key saved", true);
  } catch (err) {
    showBridgeSecretStatus(null, err?.message || "Could not save the key.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveShop(e) {
  e?.preventDefault();
  const body = collectForm();
  if (!String(body.displayName || "").trim()) {
    setStatus("Shop display name is required.", false);
    switchTab("profile");
    return;
  }
  if (body.taxEnabled) {
    const ok = confirm(
      "Save tax and billing settings? New orders will use these values. Historical orders will not change."
    );
    if (!ok) return;
  }
  const currencyChanged =
    body.currencyCode !== state.shop?.currencyCode ||
    Number(body.currencyDecimals) !== Number(state.shop?.currencyDecimals) ||
    body.currencyPreset;
  if (currencyChanged) {
    const ok = confirm(
      "Currency or decimal precision changes do NOT convert existing amounts. " +
        "Menu prices keep the same numbers under the new label. Continue?"
    );
    if (!ok) return;
    body.confirmCurrencyChange = true;
  }

  $("save-btn").disabled = true;
  setStatus("Saving…");
  const res = await api("/v1/shop-settings", {
    method: "PUT",
    body: JSON.stringify(body),
  });
  $("save-btn").disabled = false;
  if (!res.ok) {
    setStatus(res.json?.error || "Save failed", false);
    return;
  }
  state.shop = res.json.shop;
  fillForm(state.shop);
  setStatus("Shop settings saved.");
  refreshPreview();
}

async function refreshPreview() {
  const body = {
    ...collectForm(),
    previewMode: $("preview-mode").value,
  };
  const res = await api("/v1/shop-settings/receipt-preview", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    $("receipt-preview").textContent = res.json?.error || "Preview failed";
    return;
  }
  $("receipt-preview").textContent = res.json.text || "";
}

async function uploadLogo() {
  const file = $("f-logo").files?.[0];
  if (!file) {
    setStatus("Choose a logo file first.", false);
    return;
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const base64Data = btoa(binary);
  const res = await api("/v1/shop-settings/logo", {
    method: "PUT",
    body: JSON.stringify({ mimeType: file.type, base64Data }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "Logo upload failed", false);
    return;
  }
  state.shop = res.json.shop;
  renderLogo(state.shop);
  setStatus("Logo uploaded.");
}

async function clearLogo() {
  if (!confirm("Remove the shop logo?")) return;
  const res = await api("/v1/shop-settings/logo", { method: "DELETE" });
  if (!res.ok) {
    setStatus(res.json?.error || "Remove failed", false);
    return;
  }
  state.shop = res.json.shop;
  renderLogo(state.shop);
  $("f-logo").value = "";
  setStatus("Logo removed.");
}

async function bootstrap() {
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    showLogin();
    return;
  }
  state.role = me.json.role;
  $("session-role").textContent = String(state.role || "").toUpperCase();
  showMain();
  if (state.role !== "admin") {
    $("device-block").hidden = false;
    $("admin-shell").hidden = true;
    return;
  }
  $("device-block").hidden = true;
  $("admin-shell").hidden = false;
  await loadShop();
  await refreshPreview();
}

async function login() {
  const username = $("login-username").value.trim();
  const password = $("login-password").value;
  if (!username || !password) {
    showLogin("Enter your username and password.");
    return;
  }
  const btn = $("login-btn");
  btn.disabled = true;
  btn.textContent = "Signing in…";
  btn.setAttribute("aria-busy", "true");
  $("login-error").hidden = true;
  try {
    const res = await api("/v1/session/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      showLogin(res.json?.error || "Sign-in failed");
      return;
    }
    $("login-password").value = "";
    await bootstrap();
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign in";
    btn.removeAttribute("aria-busy");
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const comma = text.indexOf(",");
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.onerror = () => reject(reader.error || new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

function triggerDownloadBase64(filename, base64Data, mimeType) {
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "gtct-backup.sqlite";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function loadBackupPanel() {
  const healthLine = $("backup-health-line");
  const hint = $("backup-import-hint");
  const phrase = $("backup-import-phrase");
  if (healthLine) healthLine.textContent = "Checking backup health…";

  const info = await api("/v1/admin/backup/info");
  if (info.ok) {
    state.backupConfirmPhrase = info.json?.confirmPhrase || "";
    if (hint && state.backupConfirmPhrase) {
      hint.textContent = `Type exactly: ${state.backupConfirmPhrase}`;
    }
    if (phrase && !phrase.value && state.backupConfirmPhrase) {
      phrase.placeholder = state.backupConfirmPhrase;
    }
  }

  const health = await api("/v1/admin/backup-health");
  if (!healthLine) return;
  if (!health.ok) {
    healthLine.textContent =
      health.json?.error ||
      "Scheduled backup health unavailable (download backup still works).";
    return;
  }
  const status = health.json || {};
  const latest = status.latestBackup?.createdAt
    ? ` Last verified: ${new Date(status.latestBackup.createdAt).toLocaleString()}.`
    : "";
  healthLine.textContent = `${status.message || "Backup status unknown."}${latest}`;
}

async function downloadPortableBackup() {
  const btn = $("backup-download-btn");
  const status = $("backup-download-status");
  if (btn) btn.disabled = true;
  if (status) status.textContent = "Creating backup…";
  try {
    const res = await api("/v1/admin/backup/export", {
      method: "POST",
      body: "{}",
    });
    if (!res.ok) {
      if (status) status.textContent = "";
      setStatus(res.json?.error || "Backup download failed.", false);
      return;
    }
    triggerDownloadBase64(
      res.json.filename,
      res.json.base64Data,
      res.json.mimeType
    );
    if (status) {
      status.textContent = `Downloaded (${Math.round((res.json.bytes || 0) / 1024)} KB).`;
    }
    setStatus("Backup downloaded.");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function importPortableBackupFile() {
  const error = $("backup-import-error");
  const status = $("backup-import-status");
  const btn = $("backup-import-btn");
  const fileInput = $("backup-import-file");
  const phraseInput = $("backup-import-phrase");
  if (error) {
    error.hidden = true;
    error.textContent = "";
  }
  const file = fileInput?.files?.[0];
  if (!file) {
    if (error) {
      error.hidden = false;
      error.textContent = "Choose a .sqlite backup file first.";
    }
    return;
  }
  const confirmPhrase = String(phraseInput?.value || "").trim();
  const expected = state.backupConfirmPhrase || "";
  if (expected && confirmPhrase !== expected) {
    if (error) {
      error.hidden = false;
      error.textContent = `Type exactly: ${expected}`;
    }
    return;
  }
  if (
    !confirm(
      "Import will replace the live POS database with this backup. Continue?"
    )
  ) {
    return;
  }
  if (btn) btn.disabled = true;
  if (status) status.textContent = "Importing…";
  try {
    const base64Data = await fileToBase64(file);
    const res = await api("/v1/admin/backup/import", {
      method: "POST",
      body: JSON.stringify({ base64Data, confirmPhrase }),
    });
    if (!res.ok) {
      if (status) status.textContent = "";
      if (error) {
        error.hidden = false;
        error.textContent = res.json?.error || "Import failed.";
      }
      setStatus(res.json?.error || "Import failed.", false);
      return;
    }
    if (status) status.textContent = "Import complete. Reloading…";
    setStatus("Backup imported. Reloading…");
    window.setTimeout(() => {
      window.location.href = "/shop-settings.html";
    }, 700);
  } catch (err) {
    if (status) status.textContent = "";
    if (error) {
      error.hidden = false;
      error.textContent = err?.message || "Import failed.";
    }
    setStatus(err?.message || "Import failed.", false);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindUi() {
  initVirtualKeyboard({ enabled: true });
  $("login-btn").addEventListener("click", login);
  $("logout-btn")?.addEventListener("click", async () => {
    if (state.dirty && !confirm("Discard unsaved changes and sign out?")) return;
    await api("/v1/session/logout", { method: "POST" });
    showLogin();
  });
  for (const id of ["login-username", "login-password"]) {
    $(id)?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        login();
      }
    });
  }
  $("toggle-password-btn")?.addEventListener("click", () => {
    const input = $("login-password");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("toggle-password-btn").textContent = show ? "Hide" : "Show";
  });

  document.querySelectorAll(".shop-tabs .ms-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  $("backup-download-btn")?.addEventListener("click", () => void downloadPortableBackup());
  $("backup-import-btn")?.addEventListener("click", () => void importPortableBackupFile());
  $("bank-save")?.addEventListener("click", () => void saveBankAccount());
  $("bank-cancel")?.addEventListener("click", resetBankForm);
  $("bank-account-list")?.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-bank-edit]");
    if (edit) {
      const account = state.bankAccounts.find((row) => row.accountId === edit.dataset.bankEdit);
      if (account) fillBankForm(account);
      return;
    }
    const toggle = event.target.closest("[data-bank-toggle]");
    if (toggle) {
      const account = state.bankAccounts.find((row) => row.accountId === toggle.dataset.bankToggle);
      if (account) void toggleBankAccount(account);
    }
  });

  $("shop-form").addEventListener("submit", saveShop);
  // Sales screen style is outside the main form: save it as soon as it is chosen.
  document.querySelectorAll('input[name="subcategory-display"]').forEach((radio) => {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      const res = await api("/v1/shop-settings", {
        method: "PUT",
        body: JSON.stringify({ subcategoryDisplay: radio.value }),
      });
      if (res.ok) {
        state.shop = res.json.shop;
        setStatus(
          radio.value === "cards"
            ? "Saved — subcategories show as cards on the Sales screen."
            : "Saved — subcategories show as pills on the Sales screen.",
          true
        );
      } else {
        setStatus(res.json?.error || "Could not save", false);
      }
    });
  });
  $("shop-form").addEventListener("input", () => {
    markDirty();
    syncTaxUi();
    updateMoneyExample();
  });
  $("shop-form").addEventListener("change", () => {
    markDirty();
    syncTaxUi();
    updateMoneyExample();
  });

  $("f-tax-enabled").addEventListener("change", syncTaxUi);
  $("f-currency-preset").addEventListener("change", () => {
    const p = $("f-currency-preset").value;
    if (p === "BHD") {
      $("f-currency-code").value = "BHD";
      $("f-currency-label").value = "BHD";
      $("f-currency-decimals").value = "3";
    } else if (p === "QAR") {
      $("f-currency-code").value = "QAR";
      $("f-currency-label").value = "QR";
      $("f-currency-decimals").value = "2";
    } else if (p === "INR") {
      $("f-currency-code").value = "INR";
      $("f-currency-label").value = "₹";
      $("f-currency-decimals").value = "2";
    }
    updateMoneyExample();
    markDirty();
  });

  $("reload-btn").addEventListener("click", async () => {
    if (state.dirty && !confirm("Discard unsaved changes?")) return;
    await loadShop();
    setStatus("Changes discarded.");
    refreshPreview();
  });
  $("preview-receipt-btn").addEventListener("click", refreshPreview);
  $("preview-mode").addEventListener("change", refreshPreview);
  $("upload-logo-btn").addEventListener("click", uploadLogo);
  $("clear-logo-btn").addEventListener("click", clearLogo);
  $("clear-orders-btn")?.addEventListener("click", clearTestOrders);
  $("cloud-bridge-sync-btn")?.addEventListener("click", () => void syncCloudBridge());
  $("cloud-bridge-secret-btn")?.addEventListener("click", () => void saveBridgeSecret());
  $("cloud-activate-btn")?.addEventListener("click", () => void activateThisPos());
  $("f-cloud-activation-code")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void activateThisPos();
    }
  });
  $("cloud-deactivate-btn")?.addEventListener("click", () => void deactivateThisPos());
  void loadBridgeSecretStatus();
  void loadActivationStatus();

  window.addEventListener("beforeunload", (e) => {
    if (!state.dirty) return;
    e.preventDefault();
    e.returnValue = "";
  });

  $("add-order-type-btn").addEventListener("click", () => openOrderTypeDialog(null));
  $("ot-cancel").addEventListener("click", () => $("order-type-dialog").close());
  $("ot-behavior").addEventListener("change", syncOrderTypeHint);
  $("order-type-form").addEventListener("submit", saveOrderType);
  $("add-block-btn").addEventListener("click", () => openBlockDialog(null));
  $("br-cancel").addEventListener("click", () => $("block-rate-dialog").close());
  $("br-charge").addEventListener("blur", () => {
    const money = shopMoney();
    const raw = $("br-charge").value.trim();
    if (!raw) return;
    try {
      $("br-charge").value = money.formatPlain(money.parse(raw));
    } catch {
      /* leave the typed value so Save can show the error */
    }
  });
  $("br-tax")?.addEventListener("change", syncBlockTaxHint);
  $("block-rate-form").addEventListener("submit", saveBlockRate);
}

const FIELD_COPY = {
  COUNTER: "No extra fields.",
  TAKEAWAY: "No extra fields.",
  DELIVERY: "Requires a block number.",
  TABLE: "Requires a table number.",
  CAR_HOP: "Vehicle number and parking location are optional.",
};

function shopMoney() {
  return createMoneyFormatter(state.shop || {});
}

function syncOrderTypeHint() {
  const behavior = $("ot-behavior").value;
  $("ot-fields").textContent = FIELD_COPY[behavior] || "";
}

async function loadOrderDelivery() {
  const [types, rates] = await Promise.all([
    api("/v1/order-types"),
    api("/v1/block-delivery-rates"),
  ]);
  if (!types.ok || !rates.ok) {
    setStatus(types.json?.error || rates.json?.error || "Could not load order settings", false);
    return;
  }
  state.orderTypes = types.json.orderTypes || [];
  state.blockRates = rates.json.rates || [];
  if (types.json.deliveryChargeTax?.reason) {
    $("delivery-tax-note").textContent = types.json.deliveryChargeTax.reason;
  }
  renderOrderTypes();
  renderBlockRates();
}

function renderOrderTypes() {
  const root = $("order-type-list");
  root.replaceChildren();
  state.orderTypes.forEach((row, index) => {
    const item = document.createElement("div");
    item.className = "od-row";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = row.name;
    copy.append(title);
    if (!row.isActive) {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = "Inactive";
      copy.append(pill);
    }
    const hint = document.createElement("p");
    hint.className = "hint";
    const fields = (row.fieldRequirements || []).map((field) => field.label);
    hint.textContent = fields.length
      ? `${row.behaviorLabel} · ${fields.join(", ")}`
      : `${row.behaviorLabel} · No extra fields`;
    copy.append(hint);

    const actions = document.createElement("div");
    actions.className = "od-actions";
    actions.append(
      iconButton("Up", index === 0, () => moveOrderType(index, -1)),
      iconButton("Down", index === state.orderTypes.length - 1, () => moveOrderType(index, 1)),
      iconButton("Edit", false, () => openOrderTypeDialog(row)),
      iconButton(row.isActive ? "Deactivate" : "Activate", false, () => toggleOrderType(row))
    );
    item.append(copy, actions);
    root.append(item);
  });
}

function renderBlockRates() {
  const root = $("block-rate-list");
  root.replaceChildren();
  const money = shopMoney();
  if (!state.blockRates.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "No block charges yet.";
    root.append(empty);
    return;
  }
  state.blockRates.forEach((row) => {
    const item = document.createElement("div");
    item.className = "od-row";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = `Block ${row.blockNumber}`;
    copy.append(title);
    if (!row.isActive) {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = "Inactive";
      copy.append(pill);
    }
    const hint = document.createElement("p");
    hint.className = "hint";
    const taxLabel = row.taxApplicable ? "Taxable" : "No tax";
    hint.textContent = `${money.format(row.chargeCents)} · ${taxLabel}`;
    copy.append(hint);
    const actions = document.createElement("div");
    actions.className = "od-actions";
    actions.append(
      iconButton("Edit", false, () => openBlockDialog(row)),
      iconButton(row.isActive ? "Deactivate" : "Activate", false, () => toggleBlockRate(row))
    );
    item.append(copy, actions);
    root.append(item);
  });
}

function iconButton(label, disabled, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn ghost small";
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener("click", onClick);
  return btn;
}

function openOrderTypeDialog(row) {
  state.editingTypeId = row?.orderTypeId || null;
  $("order-type-dialog-title").textContent = row ? "Edit order type" : "Add order type";
  $("ot-name").value = row?.name || "";
  $("ot-behavior").value = row?.behavior || "COUNTER";
  $("ot-behavior").disabled = Boolean(row?.behaviorLocked);
  $("ot-active").checked = row ? row.isActive : true;
  $("ot-error").hidden = true;
  syncOrderTypeHint();
  $("order-type-dialog").showModal();
}

function deliveryTaxHintText(taxable) {
  const shop = state.shop || {};
  if (!taxable) return "This delivery charge is not taxed.";
  if (!shop.taxEnabled) {
    return "Shop tax is off. This choice is saved and used when tax is turned on.";
  }
  const name = shop.taxName || "VAT";
  const rate = shop.taxRatePercent || "0";
  if (shop.taxMode === "inclusive") {
    return `The charge includes ${name} (${rate}%). The customer pays the amount you enter.`;
  }
  return `${name} (${rate}%) is added on top of this charge.`;
}

function syncBlockTaxHint() {
  $("br-tax-hint").textContent = deliveryTaxHintText($("br-tax").checked);
}

function openBlockDialog(row) {
  state.editingRateId = row?.rateId || null;
  $("block-dialog-title").textContent = row ? "Edit block charge" : "Add block charge";
  $("br-block").value = row?.blockNumber || "";
  const money = shopMoney();
  $("br-currency").textContent = state.shop?.currencyLabel || state.shop?.currencyCode || "";
  $("br-charge").value = row ? money.formatPlain(row.chargeCents) : "";
  $("br-tax").checked = row ? Boolean(row.taxApplicable) : true;
  $("br-active").checked = row ? row.isActive : true;
  $("br-error").hidden = true;
  syncBlockTaxHint();
  $("block-rate-dialog").showModal();
}

async function saveOrderType(event) {
  event.preventDefault();
  const body = {
    name: $("ot-name").value.trim(),
    behavior: $("ot-behavior").value,
    isActive: $("ot-active").checked,
  };
  if (state.editingTypeId) body.orderTypeId = state.editingTypeId;
  const res = await api("/v1/order-types", { method: "PUT", body: JSON.stringify(body) });
  if (!res.ok) {
    $("ot-error").hidden = false;
    $("ot-error").textContent = res.json?.error || "Save failed";
    return;
  }
  $("order-type-dialog").close();
  setStatus(state.editingTypeId ? "Order type updated." : "Order type added.");
  await loadOrderDelivery();
}

async function toggleOrderType(row) {
  const res = await api("/v1/order-types", {
    method: "PUT",
    body: JSON.stringify({
      orderTypeId: row.orderTypeId,
      name: row.name,
      behavior: row.behavior,
      isActive: !row.isActive,
    }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "Could not update order type", false);
    return;
  }
  await loadOrderDelivery();
}

async function moveOrderType(index, delta) {
  const next = state.orderTypes.slice();
  const target = index + delta;
  if (target < 0 || target >= next.length) return;
  const [row] = next.splice(index, 1);
  next.splice(target, 0, row);
  const res = await api("/v1/order-types/reorder", {
    method: "PUT",
    body: JSON.stringify({ orderTypeIds: next.map((item) => item.orderTypeId) }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "Could not reorder", false);
    return;
  }
  state.orderTypes = res.json.orderTypes || next;
  renderOrderTypes();
}

async function saveBlockRate(event) {
  event.preventDefault();
  const money = shopMoney();
  let chargeCents;
  try {
    chargeCents = money.parse($("br-charge").value);
  } catch (err) {
    $("br-error").hidden = false;
    $("br-error").textContent = err.message || "Enter a valid charge";
    return;
  }
  if (chargeCents < 0) {
    $("br-error").hidden = false;
    $("br-error").textContent = "Delivery charge cannot be negative.";
    return;
  }
  const body = {
    blockNumber: $("br-block").value.trim(),
    chargeCents,
    taxApplicable: $("br-tax").checked,
    isActive: $("br-active").checked,
  };
  if (state.editingRateId) body.rateId = state.editingRateId;
  const res = await api("/v1/block-delivery-rates", {
    method: "PUT",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    $("br-error").hidden = false;
    $("br-error").textContent = res.json?.error || "Save failed";
    return;
  }
  $("block-rate-dialog").close();
  setStatus(state.editingRateId ? "Block charge updated." : "Block charge added.");
  await loadOrderDelivery();
}

async function toggleBlockRate(row) {
  const res = await api("/v1/block-delivery-rates", {
    method: "PUT",
    body: JSON.stringify({
      rateId: row.rateId,
      blockNumber: row.blockNumber,
      chargeCents: row.chargeCents,
      taxApplicable: Boolean(row.taxApplicable),
      isActive: !row.isActive,
    }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "Could not update block charge", false);
    return;
  }
  await loadOrderDelivery();
}

function escapeBank(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resetBankForm() {
  state.editingAccountId = null;
  $("bank-form-title").textContent = "Add bank account";
  $("bank-display-name").value = "";
  $("bank-name").value = "";
  $("bank-type").value = "OPERATIONAL";
  $("bank-reference").value = "";
  $("bank-active").checked = true;
  $("bank-cancel").hidden = true;
  $("bank-form-error").hidden = true;
}

function fillBankForm(account) {
  state.editingAccountId = account.accountId;
  $("bank-form-title").textContent = "Edit bank account";
  $("bank-display-name").value = account.displayName || "";
  $("bank-name").value = account.bankName || "";
  $("bank-type").value = account.accountType || "OPERATIONAL";
  $("bank-reference").value = account.maskedReference || "";
  $("bank-active").checked = account.isActive !== false;
  $("bank-cancel").hidden = false;
  $("bank-form-error").hidden = true;
}

function renderBankAccounts() {
  const list = $("bank-account-list");
  if (!state.bankAccounts.length) {
    list.innerHTML = `<p class="muted">No bank accounts yet.</p>`;
    return;
  }
  list.innerHTML = state.bankAccounts
    .map((account) => {
      const kind = account.accountType === "RESERVE" ? "Reserve" : "Operational";
      const status = account.isActive ? "Active" : "Inactive";
      const mask = account.maskedReference ? ` · ${escapeBank(account.maskedReference)}` : "";
      return `<article class="bank-account-card">
        <div>
          <strong>${escapeBank(account.displayName)}</strong>
          <p class="hint">${escapeBank(account.bankName)} · ${kind} · ${status}${mask}</p>
        </div>
        <div class="item-actions">
          <button type="button" class="btn ghost small" data-bank-edit="${escapeBank(account.accountId)}">Edit</button>
          <button type="button" class="btn ghost small" data-bank-toggle="${escapeBank(account.accountId)}">${account.isActive ? "Deactivate" : "Activate"}</button>
        </div>
      </article>`;
    })
    .join("");
}

async function loadBankAccounts() {
  const res = await api("/v1/bank-accounts?manage=1");
  if (!res.ok) {
    $("bank-account-list").innerHTML = `<p class="error">${escapeBank(res.json?.error || "Bank accounts could not be loaded.")}</p>`;
    return;
  }
  state.bankAccounts = res.json?.accounts || [];
  renderBankAccounts();
}

async function saveBankAccount() {
  const body = {
    displayName: $("bank-display-name").value.trim(),
    bankName: $("bank-name").value.trim(),
    accountType: $("bank-type").value,
    maskedReference: $("bank-reference").value.trim(),
    isActive: $("bank-active").checked,
  };
  const editing = state.editingAccountId;
  const res = await api(editing ? `/v1/bank-accounts/${encodeURIComponent(editing)}` : "/v1/bank-accounts", {
    method: editing ? "PUT" : "POST",
    body: JSON.stringify(body),
  });
  const error = $("bank-form-error");
  if (!res.ok) {
    error.hidden = false;
    error.textContent = res.json?.error || "The account could not be saved.";
    return;
  }
  resetBankForm();
  setStatus(editing ? "Bank account updated." : "Bank account added.");
  await loadBankAccounts();
}

async function toggleBankAccount(account) {
  const res = await api(`/v1/bank-accounts/${encodeURIComponent(account.accountId)}`, {
    method: "PUT",
    body: JSON.stringify({
      displayName: account.displayName,
      bankName: account.bankName,
      accountType: account.accountType,
      maskedReference: account.maskedReference || "",
      isActive: !account.isActive,
    }),
  });
  if (!res.ok) {
    setStatus(res.json?.error || "The account could not be updated.", false);
    return;
  }
  setStatus(account.isActive ? "Bank account deactivated." : "Bank account activated.");
  await loadBankAccounts();
}

bindUi();
bootstrap();


/* ---------- Caller ID device (USB modem listener, Windows) ---------- */
async function loadCallerIdAgent() {
  const statusEl = $("cid-status");
  const logEl = $("cid-log");
  if (!statusEl) return;
  const res = await api("/v1/caller-id/agent");
  if (!res.ok) {
    statusEl.textContent = res.json?.error || "Caller ID status not available.";
    return;
  }
  const a = res.json || {};
  let text;
  if (!a.enabled) {
    text = `Caller ID listener is off on this computer (${a.reason || "not Windows"}).`;
  } else if (!a.running) {
    text = "Caller ID listener is restarting…";
  } else {
    text = `Running${a.comPort ? ` on ${a.comPort}` : ""}` +
      (a.confirmedCountry
        ? ` · caller ID format found (${a.confirmedCountry})`
        : " · finding the caller ID format: call the shop a few times");
  }
  if (a.status) text += `\nLast: ${a.status.split(/\r?\n/).slice(-1)[0]}`;
  statusEl.textContent = text;
  statusEl.style.whiteSpace = "pre-line";
  if (logEl) logEl.textContent = (a.log || []).join("\n") || "No log yet.";
}

document.addEventListener("click", async (event) => {
  const id = event.target?.id;
  if (id === "cid-refresh") {
    void loadCallerIdAgent();
  } else if (id === "cid-restart") {
    event.target.disabled = true;
    await api("/v1/caller-id/agent/restart", { method: "POST", body: "{}" });
    setTimeout(() => {
      event.target.disabled = false;
      void loadCallerIdAgent();
    }, 6000);
  }
});

const cidTimer = setInterval(() => {
  if ($("main-view") && !$("main-view").hidden && $("caller-id-card")?.offsetParent) {
    void loadCallerIdAgent();
  }
}, 5000);
void cidTimer;
setTimeout(() => void loadCallerIdAgent(), 1500);

/* ---------- Caller ID from phones (GTCT Calls app: mobile + WhatsApp) ---------- */
let cphState = null;
let cphTimer = null;

function cphTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return today ? hm : `${d.getDate()}/${d.getMonth() + 1} ${hm}`;
}

function renderCallerPhones(s) {
  cphState = s;
  const status = $("cph-status");
  if (!status) return;
  // The USB modem works only on the Windows PC: hide it on the tablet.
  const modemCard = $("caller-id-card");
  if (modemCard) modemCard.hidden = s?.deviceKind === "tablet";
  if (!s) return;
  if (!s.enabled) {
    status.textContent = "Phone caller ID is turned off on this computer.";
    $("cph-add").hidden = true;
    return;
  }
  const n = (s.devices || []).length;
  status.textContent = n
    ? `${n} phone${n === 1 ? "" : "s"} paired.${s.running ? "" : " Not listening — the Wi-Fi port may be in use; restart the POS."}`
    : "No phone paired yet. Tap Add phone.";
  const list = $("cph-list");
  list.innerHTML = "";
  for (const d of s.devices || []) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "cph-name";
    name.textContent = `📱 ${d.name}`;
    const seen = document.createElement("span");
    seen.className = "cph-seen";
    seen.textContent = d.lastCallAt ? `Last call ${cphTime(d.lastCallAt)}` : `Paired ${cphTime(d.pairedAt)}`;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn ghost";
    rm.dataset.cphRemove = d.deviceId;
    rm.textContent = "Remove";
    li.append(name, seen, rm);
    list.append(li);
  }
  const box = $("cph-code-box");
  box.hidden = !s.pairing;
  $("cph-add").hidden = Boolean(s.pairing);
  if (s.pairing) {
    $("cph-code").textContent = s.pairing.code.replace(/(\d{3})(\d{3})/, "$1 $2");
    $("cph-shop").textContent = $("f-display-name")?.value || "this shop";
  }
  const addr = (s.addresses || [])[0];
  $("cph-address").textContent = addr && (s.pairing || n)
    ? `If the phone does not find the POS, type this address on the phone: ${addr} (port ${s.port}). The phone and this ${s.deviceKind === "tablet" ? "tablet" : "PC"} must be on the same Wi-Fi.`
    : "";
  tickPairing();
}

function tickPairing() {
  const left = $("cph-left");
  if (!left || !cphState?.pairing) return;
  const ms = Date.parse(cphState.pairing.expiresAt) - Date.now();
  if (ms <= 0) {
    void loadCallerPhones();
    return;
  }
  const m = Math.floor(ms / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  left.textContent = `Valid for ${m}:${String(sec).padStart(2, "0")}`;
}

async function loadCallerPhones() {
  if (!$("cph-status")) return;
  const res = await api("/v1/caller-helper");
  if (!res.ok) {
    $("cph-status").textContent = res.json?.error || "Phone caller ID status not available.";
    return;
  }
  const before = (cphState?.devices || []).length;
  renderCallerPhones(res.json);
  if (cphState?.pairing === null && before < (res.json.devices || []).length) {
    $("cph-msg").textContent = "✓ Phone paired. Tap “Send test call” on the phone to check.";
  }
}

document.addEventListener("click", async (event) => {
  const t = event.target;
  if (!(t instanceof HTMLElement)) return;
  const msg = $("cph-msg");
  if (t.id === "cph-add") {
    t.disabled = true;
    if (msg) msg.textContent = "";
    const res = await api("/v1/caller-helper/pairing", { method: "POST", body: "{}" });
    t.disabled = false;
    if (!res.ok) {
      if (msg) msg.textContent = res.json?.error || "Could not start pairing.";
      return;
    }
    renderCallerPhones(res.json);
  } else if (t.id === "cph-cancel") {
    const res = await api("/v1/caller-helper/pairing", { method: "DELETE" });
    if (res.ok) renderCallerPhones(res.json);
  } else if (t.dataset.cphRemove) {
    const name = t.closest("li")?.querySelector(".cph-name")?.textContent || "this phone";
    if (!window.confirm(`Remove ${name}? Its calls will stop showing in Sales.`)) return;
    const res = await api(`/v1/caller-helper/devices/${encodeURIComponent(t.dataset.cphRemove)}`, { method: "DELETE" });
    if (res.ok) renderCallerPhones(res.json);
    else if (msg) msg.textContent = res.json?.error || "Could not remove.";
  }
});

cphTimer = setInterval(() => {
  if (!$("caller-phones-card")?.offsetParent) return;
  if (cphState?.pairing) {
    tickPairing();
    // While a code waits, watch for the phone to pair.
    if (Date.now() % 3000 < 1000) void loadCallerPhones();
  }
}, 1000);
void cphTimer;
setTimeout(() => void loadCallerPhones(), 1200);

function fillTimeZone(zone) {
  const sel = $("f-timezone");
  if (!sel) return;
  const { top, rest } = timeZoneList(zone);
  sel.innerHTML = "";
  const add = (parent, z) => {
    const o = document.createElement("option");
    o.value = z;
    o.textContent = z === pcTimeZone() ? `${z} (this PC)` : z;
    parent.append(o);
  };
  top.forEach((z) => add(sel, z));
  if (rest.length) {
    const g = document.createElement("optgroup");
    g.label = "All time zones";
    rest.forEach((z) => add(g, z));
    sel.append(g);
  }
  sel.value = zone;
  showTimeZoneWarn();
}

function showTimeZoneWarn() {
  const warn = $("f-timezone-warn");
  if (!warn) return;
  const m = timeZoneMismatch($("f-timezone")?.value);
  warn.hidden = !m;
  warn.textContent = m ? `⚠ ${m.text} Pick ${m.pcZone} and Save.` : "";
}

document.addEventListener("DOMContentLoaded", () => {
  $("f-timezone")?.addEventListener("change", showTimeZoneWarn);
  $("f-timezone-pc")?.addEventListener("click", () => {
    const pc = pcTimeZone();
    if (!pc) return;
    if (![...$("f-timezone").options].some((o) => o.value === pc)) fillTimeZone(pc);
    $("f-timezone").value = pc;
    // Same path as picking it by hand: marks the form changed (Save).
    $("f-timezone").dispatchEvent(new Event("change", { bubbles: true }));
  });
});
