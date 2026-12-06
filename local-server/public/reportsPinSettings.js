/**
 * Shop Settings → Tax & billing → 🔒 Reports PIN (admin only).
 * On/off + set or change the 4-digit PIN (entered twice). The PIN is never shown.
 */
const $ = (id) => document.getElementById(id);
let status = { enabled: false, pinSet: false };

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
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { error: "Connection lost." } };
  }
}

function msg(text, ok) {
  const m = $("rpin-msg");
  m.hidden = !text;
  m.textContent = text || "";
  m.classList.toggle("is-ok", Boolean(ok));
  m.classList.toggle("is-bad", !ok);
}

function paint() {
  $("rpin-enabled").checked = status.enabled;
  $("rpin-new-label").textContent = status.pinSet ? "New PIN (leave empty to keep)" : "New PIN";
  $("rpin-state").textContent = status.enabled
    ? "On · Reports ask for the PIN every time they are opened."
    : status.pinSet
      ? "Off · a PIN is saved; switch on to use it."
      : "Off · no PIN set yet.";
}

const digits = (el) => {
  el.value = el.value.replace(/\D/g, "").slice(0, 4);
};

async function save() {
  const enabled = $("rpin-enabled").checked;
  const pin = $("rpin-new").value;
  const confirm = $("rpin-confirm").value;
  if (pin || confirm) {
    if (!/^\d{4}$/.test(pin)) return msg("The PIN must be exactly 4 digits.", false);
    if (pin !== confirm) return msg("The two PINs are not the same.", false);
  }
  if (enabled && !pin && !status.pinSet) return msg("Set a 4-digit PIN first.", false);
  $("rpin-save").disabled = true;
  const res = await api("/v1/shop-settings/reports-lock", "PUT", { enabled, ...(pin ? { pin } : {}) });
  $("rpin-save").disabled = false;
  if (!res.ok) {
    msg(
      res.status === 404 && !res.json?.code
        ? "Restart the POS server to use the Reports PIN."
        : res.json?.error || "Could not save.",
      false
    );
    return;
  }
  status = res.json;
  $("rpin-new").value = "";
  $("rpin-confirm").value = "";
  paint();
  msg(enabled ? (pin ? "✓ PIN saved. Reports are locked." : "✓ Reports are locked.") : "✓ Reports PIN switched off.", true);
}

async function start() {
  if (!$("reports-pin-card")) return;
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    setTimeout(start, 3000);
    return;
  }
  if (me.json.role !== "admin") {
    $("reports-pin-card").hidden = true;
    return;
  }
  const res = await api("/v1/shop-settings/reports-lock");
  if (res.ok && res.json) status = res.json;
  paint();
  for (const id of ["rpin-new", "rpin-confirm"]) $(id).addEventListener("input", (e) => digits(e.target));
  $("rpin-save").addEventListener("click", () => void save());
}

void start();
