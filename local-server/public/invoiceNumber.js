/**
 * Shop Settings → Tax & billing → Invoice number (admin only).
 * Prefix / suffix / digits / next number, with a live preview of the next bill.
 */
const $ = (id) => document.getElementById(id);
let current = null;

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

function clean(v) {
  return String(v || "").trim();
}

function paintPreview() {
  const prefix = clean($("inv-prefix").value);
  const suffix = clean($("inv-suffix").value);
  const digits = Number($("inv-digits").value || 6);
  const next = Math.max(1, Number($("inv-next").value || current?.nextNumber || 1));
  const bad = [prefix, suffix].some((p) => !/^[A-Za-z0-9/-]{0,10}$/.test(p));
  $("inv-preview").textContent = bad
    ? "Use only letters, digits, - or /"
    : `${current?.testMark ?? ""}${prefix}${String(next).padStart(digits, "0")}${suffix}`;
  $("inv-preview").classList.toggle("is-bad", bad);
}

function msg(text, ok) {
  const m = $("inv-msg");
  m.hidden = !text;
  m.textContent = text || "";
  m.className = `inv-msg ${ok ? "is-ok" : "is-bad"}`;
}

async function load() {
  const res = await api("/v1/shop-settings/invoice-number");
  if (!res.ok) {
    msg(res.status === 404 ? "Restart the POS server to set up invoice numbers." : res.json?.error || "Could not load.", false);
    return;
  }
  current = res.json;
  $("inv-prefix").value = current.prefix;
  $("inv-suffix").value = current.suffix;
  $("inv-digits").value = String(current.digits);
  $("inv-next").value = String(current.nextNumber);
  $("inv-next").min = String(current.nextNumber);
  paintPreview();
}

async function save() {
  const btn = $("inv-save");
  btn.disabled = true;
  msg("", true);
  const res = await api("/v1/shop-settings/invoice-number", "PUT", {
    prefix: clean($("inv-prefix").value),
    suffix: clean($("inv-suffix").value),
    digits: Number($("inv-digits").value),
    nextNumber: Number($("inv-next").value || 0) || null,
  });
  btn.disabled = false;
  if (!res.ok) {
    msg(res.json?.error || "Could not save.", false);
    if (res.json?.code === "NEXT_NUMBER_LOWER" && current) {
      $("inv-next").value = String(current.nextNumber);
      paintPreview();
    }
    return;
  }
  current = res.json;
  $("inv-next").min = String(current.nextNumber);
  $("inv-next").value = String(current.nextNumber);
  paintPreview();
  msg(`✓ Saved. Next bill: ${current.preview}`, true);
}

async function start() {
  if (!$("invoice-number-card")) return;
  const me = await api("/v1/session/me");
  if (!me.ok || me.json?.role !== "admin") return;
  for (const id of ["inv-prefix", "inv-suffix", "inv-digits", "inv-next"]) {
    $(id).addEventListener("input", paintPreview);
    $(id).addEventListener("change", paintPreview);
  }
  $("inv-save").addEventListener("click", () => void save());
  await load();
}

void start();
