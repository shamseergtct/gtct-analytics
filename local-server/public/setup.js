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
  document.querySelectorAll("[data-device]").forEach((el) => {
    el.textContent = tablet ? "tablet" : "PC";
  });
  if (tablet) {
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
    setTimeout(() => {
      window.location.replace(body?.next?.printers || "/settings.html");
    }, 900);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Setup failed.");
  } finally {
    btn.disabled = false;
  }
});

loadStatus().catch((err) => {
  showError(err instanceof Error ? err.message : "Setup failed to load.");
});
