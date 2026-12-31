const $ = (id) => document.getElementById(id);

function showError(message) {
  const el = $("setup-error");
  el.hidden = !message;
  el.textContent = message || "";
}

async function loadStatus() {
  const res = await fetch("/v1/setup/status", { credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    showError(body.error || "Could not read setup status.");
    return null;
  }
  if (!body.needsSetup) {
    $("setup-form").hidden = true;
    $("restore-box").hidden = true;
    $("setup-done").hidden = false;
    $("setup-done").textContent =
      "Setup is already complete. Opening the main application…";
    setTimeout(() => {
      window.location.replace("/");
    }, 800);
    return body;
  }
  $("backup-dir").value = body.suggestedBackupDir || "";
  applyDevice(body.deviceKind);
  fillCurrencies(body.currencies, body.currencyPresetDefault || "BHD");
  return body;
}

// Tablet app: say "tablet", and the app keeps backups in its own safe folder (no path to type).
function applyDevice(kind) {
  const tablet = kind === "tablet";
  document.documentElement.dataset.deviceKind = tablet ? "tablet" : "pc";
  document.querySelectorAll("[data-device]").forEach((el) => {
    el.textContent = tablet ? "tablet" : "PC";
  });
  if (tablet) {
    $("link-row").hidden = false;
    $("backup-row").hidden = true;
    $("backup-dir").required = false;
  }
}

let currencyList = [];
function fillCurrencies(list, preferred) {
  currencyList = Array.isArray(list) && list.length ? list : [{ code: "BHD", name: "Bahraini Dinar", decimals: 3 }];
  const sel = $("currency");
  sel.innerHTML = "";
  for (const c of currencyList) {
    const o = document.createElement("option");
    o.value = c.code;
    o.textContent = `${c.code} — ${c.name}`;
    sel.appendChild(o);
  }
  const other = document.createElement("option");
  other.value = "__other";
  other.textContent = "Other…";
  sel.appendChild(other);
  sel.value = currencyList.some((c) => c.code === preferred) ? preferred : currencyList[0].code;
  onCurrencyChange();
}

function onCurrencyChange() {
  const code = $("currency").value;
  const isOther = code === "__other";
  $("currency-other-row").hidden = !isOther;
  const known = currencyList.find((c) => c.code === code);
  $("currency-decimals").value = String(known ? known.decimals : 2);
  if (isOther) $("currency-other").focus();
}
$("currency").addEventListener("change", onCurrencyChange);

$("setup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("");
  const btn = $("setup-submit");
  btn.disabled = true;
  try {
    const payload = {
      shopName: $("shop-name").value.trim(),
      addressText: $("shop-address").value.trim(),
      fullName: $("admin-name").value.trim(),
      username: $("admin-username").value.trim(),
      password: $("admin-password").value,
      confirmPassword: $("admin-confirm").value,
      backupDir: $("backup-dir").value.trim(),
      currencyCode: $("currency").value === "__other" ? $("currency-other").value.trim().toUpperCase() : $("currency").value,
      currencyDecimals: Number($("currency-decimals").value),
    };
    const res = await fetch("/v1/setup/bootstrap", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showError(body.error || "Setup failed.");
      return;
    }
    $("setup-form").hidden = true;
    $("setup-done").hidden = false;
    const next = body?.next?.printers || "/settings.html";
    const code = $("link-code").value.trim();
    if (!code) {
      setTimeout(() => window.location.replace(next), 900);
      return;
    }
    // Tablet: link to GTCT Analytics now (same as Shop Settings → Activate this POS).
    $("setup-done").textContent = "Setup saved. Linking to GTCT Analytics…";
    const linked = await linkToAnalytics(payload.username, payload.password, code);
    if (linked.ok) {
      $("setup-done").textContent = `Setup saved. ✓ Linked to ${linked.shop} in GTCT Analytics.`;
      setTimeout(() => window.location.replace(next), 1800);
      return;
    }
    $("setup-done").textContent = "Setup saved, but this tablet is not linked yet.";
    $("link-result").hidden = false;
    $("link-result").textContent = `${linked.error} You can link later in Shop Settings → Activate this POS.`;
    $("link-next-row").hidden = false;
    $("link-next").onclick = () => window.location.replace(next);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Setup failed.");
  } finally {
    btn.disabled = false;
  }
});

async function linkToAnalytics(username, password, code) {
  try {
    const login = await fetch("/v1/session/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!login.ok) return { ok: false, error: "Could not sign in to link." };
    const res = await fetch("/v1/cloud-delivery-bridge/activate", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.activation?.activated) return { ok: false, error: body.error || "Linking failed." };
    return { ok: true, shop: body.activation.clientName || body.activation.clientId };
  } catch {
    return { ok: false, error: "Cannot reach the cloud. Check the internet." };
  }
}

// Restore from a GTCT backup file instead of starting empty (new PC / replaced tablet).
$("restore-file").addEventListener("change", () => {
  $("restore-btn").disabled = !$("restore-file").files?.length;
});
$("restore-btn").addEventListener("click", async () => {
  const file = $("restore-file").files?.[0];
  const msg = $("restore-msg");
  if (!file) return;
  if (!/\.sqlite$/i.test(file.name)) {
    msg.hidden = false;
    msg.textContent = "Choose the .sqlite backup file from the GTCT office (not the locked .gtctbk file).";
    return;
  }
  if (!window.confirm(`Restore "${file.name}"? Everything on this device now is replaced.`)) return;
  const btn = $("restore-btn");
  btn.disabled = true;
  btn.textContent = `Restoring… (${(file.size / 1048576).toFixed(1)} MB)`;
  msg.hidden = true;
  showError("");
  try {
    const dir = $("backup-row") && !$("backup-row").hidden ? $("backup-dir").value.trim() : "";
    const res = await fetch(`/v1/setup/restore${dir ? `?backupDir=${encodeURIComponent(dir)}` : ""}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      msg.hidden = false;
      msg.textContent = body.error || "Restore failed.";
      btn.disabled = false;
      btn.textContent = "Restore this backup";
      return;
    }
    $("setup-form").hidden = true;
    $("restore-box").hidden = true;
    $("setup-done").hidden = false;
    const tablet = document.documentElement.dataset.deviceKind === "tablet";
    $("setup-done").textContent = `✓ Restored${body.shopName ? ` ${body.shopName}` : ""}. Sign in with the shop's usual Admin username and password.`
      + (tablet ? " Then link to GTCT Analytics again: Shop Settings → Activate this POS (new code from the office)." : "");
    setTimeout(() => window.location.replace(body?.next?.login || "/"), tablet ? 6000 : 3500);
  } catch (err) {
    msg.hidden = false;
    msg.textContent = err instanceof Error ? err.message : "Restore failed.";
    btn.disabled = false;
    btn.textContent = "Restore this backup";
  }
});

loadStatus().catch((err) => {
  showError(err instanceof Error ? err.message : "Setup failed to load.");
});
