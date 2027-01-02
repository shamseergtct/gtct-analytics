/*
 * GTCT caller bar: incoming calls under the top header, one card per caller.
 * Landline, mobile and WhatsApp can ring together: newest card on top, 3 shown, "+N more".
 * Each card: line icon · name · number · how long ago · [Select] [✕].
 * Select puts the customer on the cart; the order type is asked at Review & Send.
 * Caller number + Recent calls open as a floating window (drag by its title, Esc / outside click closes).
 * On Sales the buttons fill the order (app.js registers window.GTCTCallerHost);
 * elsewhere they open Sales with ?callerApply=DELIVERY|TAKEAWAY&callerId=…
 * The server's call list is the shared state: ✕ / using a card closes it on every screen.
 * The ☎ button opens "Caller number" lookup + Recent calls (last 20).
 */
(() => {
  "use strict";
  const POLL_MS = 1000;
  const SHOW_MAX = 3;
  let bar = null;
  let calls = []; // [{ call, customer }] newest first
  let recent = null; // [{ call, customer }] when the Recent list is open
  let recentCount = 0;
  let rev = "";
  let mode = "calls"; // calls | manual (lookup + recent)
  let prompt = null; // { id, behavior } cart has items: ask how to apply
  let expanded = false;
  const hidden = new Set(); // call ids closed here, until the server agrees
  let stopped = false;
  let busy = false;
  let busySince = 0;
  let shownKey = "";

  const css = `
.gtct-caller-bar{position:sticky;top:0;z-index:60;display:flex;flex-direction:column;gap:0;
  border-bottom:1px solid #b7dfc5;background:#f8fafc;color:#0f172a;font:inherit;box-sizing:border-box;max-width:100vw;overflow-wrap:anywhere}
.gtct-caller-bar[hidden],.gtct-caller-bar [hidden]{display:none !important}
.gcb-row{position:relative;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 62px 8px 14px;
  background:#e7f6ec;color:#14532d;border-top:1px solid rgba(0,0,0,.06)}
.gcb-row[data-tone="new"]{background:#fff4d6;color:#713f12}
.gcb-row[data-tone="manual"]{background:#fff4d6;color:#713f12}
.gcb-row .gcb-icon{font-size:20px;line-height:1;white-space:nowrap}
.gcb-row .gcb-who{display:flex;align-items:baseline;gap:10px;flex:1 1 260px;min-width:0;flex-wrap:wrap}
.gcb-row .gcb-name{font-weight:700;font-size:1.05rem}
.gcb-row .gcb-phone{font-size:1.05rem;font-variant-numeric:tabular-nums}
.gcb-row .gcb-meta{font-size:.82rem;opacity:.85}
.gcb-row .gcb-age{font-size:.82rem;font-variant-numeric:tabular-nums;opacity:.75}
.gcb-row .gcb-tag{font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.08)}
.gcb-row .gcb-line{font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;background:#fff;border:1px solid rgba(0,0,0,.12);white-space:nowrap}
.gcb-row .gcb-line.wa{background:#dcfce7;border-color:#86efac;color:#14532d}
.gcb-row button{min-height:40px;padding:6px 14px;border-radius:10px;border:1px solid rgba(0,0,0,.2);
  background:#fff;color:inherit;font:inherit;font-weight:700;cursor:pointer}
.gcb-row button.gcb-primary{background:#1e3a8a;border-color:#1e3a8a;color:#fff}
.gcb-row button.gcb-x{min-width:40px;padding:6px 10px;position:absolute;right:12px;top:8px}
.gcb-row input{min-height:40px;padding:6px 10px;border-radius:10px;border:1px solid rgba(0,0,0,.25);font:inherit;width:180px}
.gcb-row .gcb-err{color:#b91c1c;font-size:.85rem}
.gcb-row .gcb-second{background:#dbeafe;color:#1e3a8a}
.gcb-row .gcb-addr{opacity:1;font-weight:700}
.gcb-foot{display:flex;justify-content:flex-end;gap:8px;padding:4px 14px 6px;background:#f8fafc}
.gcb-foot button{min-height:34px;padding:4px 12px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#1e3a8a;font:inherit;font-size:.85rem;font-weight:700;cursor:pointer}
.gcb-recent{background:#fff;max-height:55vh;overflow:auto}
.gcb-recent h4{margin:0;padding:8px 14px 4px;font-size:.85rem;color:#475569}
.gcb-rc{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 14px;border-top:1px solid #eef2f7}
.gcb-rc .gcb-rc-who{flex:1 1 220px;min-width:0;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.gcb-rc .gcb-rc-name{font-weight:700}
.gcb-rc .gcb-rc-time{font-variant-numeric:tabular-nums;color:#475569;font-size:.85rem}
.gcb-rc .gcb-st{font-size:.75rem;font-weight:700;padding:2px 8px;border-radius:999px;background:#f1f5f9;color:#475569}
.gcb-rc .gcb-st.used{background:#dcfce7;color:#166534}
.gcb-rc .gcb-st.missed{background:#fee2e2;color:#991b1b}
.gcb-rc .gcb-st.ringing{background:#fef3c7;color:#92400e}
.gcb-rc button{min-height:36px;padding:4px 12px;border-radius:10px;border:1px solid rgba(0,0,0,.2);background:#fff;font:inherit;font-weight:700;font-size:.85rem;cursor:pointer}
.gcb-rc button.gcb-primary{background:#1e3a8a;border-color:#1e3a8a;color:#fff}
.gcb-empty{padding:8px 14px 10px;color:#64748b;font-size:.9rem}
.gcb-rc button.gcb-rc-x{min-width:36px;padding:4px 8px;color:#64748b;border-color:#e2e8f0}
.gcb-rc button.gcb-rc-x:hover{color:#b91c1c;border-color:#fca5a5;background:#fef2f2}
.gtct-caller-bar.gcb-float{position:fixed;z-index:1200;width:min(720px,96vw);max-height:80vh;overflow:hidden;
  border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 18px 48px rgba(15,23,42,.28);background:#fff}
.gtct-caller-bar.gcb-float .gcb-row[data-tone="manual"]{cursor:move;border-radius:14px 14px 0 0;border-top:0;user-select:none}
.gtct-caller-bar.gcb-float .gcb-row[data-tone="manual"] input,.gtct-caller-bar.gcb-float .gcb-row[data-tone="manual"] button{cursor:auto}
.gtct-caller-bar.gcb-float .gcb-recent{max-height:calc(80vh - 140px)}
@media (max-width:600px){.gcb-row{padding:8px 56px 8px 10px;gap:8px}.gcb-row .gcb-who{flex-basis:100%}
  .gcb-row[data-tone="manual"] .gcb-icon{display:none}
  .gcb-rc{padding:8px 10px}.gcb-rc .gcb-rc-who{flex-basis:100%}.gcb-rc button{flex:1 1 0}}`;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(path, body) {
    try {
      const res = await fetch(path, {
        method: body ? "POST" : "GET",
        credentials: "include",
        headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      return { ok: res.ok, status: res.status, json };
    } catch {
      return { ok: false, status: 0, json: null };
    }
  }

  function host() {
    return window.GTCTCallerHost || null;
  }

  function mount() {
    if (bar) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    bar = document.createElement("div");
    bar.className = "gtct-caller-bar";
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    bar.hidden = true;
    const topbar = document.querySelector("header.topbar");
    if (topbar?.parentNode) topbar.parentNode.insertBefore(bar, topbar.nextSibling);
    else document.body.prepend(bar);
    bar.addEventListener("click", onClick);
    bindFloat();
    bar.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target?.matches?.("input")) {
        e.preventDefault();
        void manualLookup();
      }
    });
  }

  /** Which line rang: landline modem, the shop mobile, WhatsApp, or typed by staff. */
  const LINES = {
    landline: { icon: "📞", label: "Landline" },
    mobile: { icon: "📱", label: "Mobile" },
    whatsapp: { icon: "🟢", label: "WhatsApp", cls: "wa" },
    typed: { icon: "☎", label: "Typed" },
    test: { icon: "✅", label: "Test" },
  };
  function lineOf(source) {
    const s = String(source || "").toLowerCase();
    if (s.includes("test")) return "test";
    if (s.includes("whatsapp")) return "whatsapp";
    if (s.includes("mobile") || s.includes("phone-helper") || s === "sim") return "mobile";
    if (s.includes("modem") || s.includes("landline")) return "landline";
    return "typed";
  }
  function linesOf(call) {
    const list = (call?.sources?.length ? call.sources : [call?.source]).map(lineOf);
    return [...new Set(list)];
  }
  function lineTags(call) {
    return linesOf(call)
      .map((k) => `<span class="gcb-line ${LINES[k].cls || ""}">${LINES[k].icon} ${LINES[k].label}</span>`)
      .join("");
  }
  function lineIcons(call) {
    return linesOf(call).map((k) => LINES[k].icon).join("");
  }

  function addressLine(c) {
    if (!c) return "";
    return [c.blockNumber && `Block ${c.blockNumber}`, c.roadNumber && `Road ${c.roadNumber}`,
      c.buildingNumber && `Bldg ${c.buildingNumber}`, c.flatNumber && `Flat ${c.flatNumber}`]
      .filter(Boolean).join(" · ");
  }

  /** Address shown for the caller: the one whose contact number rang, else the default. */
  function callerAddressHtml(c) {
    if (!c) return "";
    if (c.matchedBy === "address" && c.matchedAddressId) {
      const a = (c.addresses || []).find((row) => row.addressId === c.matchedAddressId);
      const line = a ? [a.label, addressLine(a) || "No block"].filter(Boolean).join(": ") : "";
      return `<span class="gcb-tag gcb-second">2nd number</span>
        ${line ? `<span class="gcb-meta gcb-addr">${esc(line)}</span>` : ""}
        ${c.phone ? `<span class="gcb-meta">main ${esc(c.phone)}</span>` : ""}`;
    }
    return addressLine(c) ? `<span class="gcb-meta">${esc(addressLine(c))}</span>` : "";
  }

  function shownPhone(call) {
    return call.international && call.e164 ? call.e164 : call.phone;
  }

  function age(iso) {
    const sec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (sec >= 3600) return `${Math.floor(sec / 3600)}h ago`;
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  }

  function clock(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  /** Saved customer name, else the name the phone showed (WhatsApp contact), else "New caller". */
  function callerName(p) {
    if (p.customer) return p.customer.name || "Saved customer";
    if (p.call?.label) return p.call.label;
    return "New caller";
  }

  function visibleCalls() {
    return calls.filter((p) => p?.call?.callId && !hidden.has(p.call.callId));
  }

  function whoHtml(p) {
    const call = p.call;
    const c = p.customer;
    return `<div class="gcb-who">
        ${lineTags(call)}
        ${c && c.customerCode ? `<span class="gcb-tag">${esc(c.customerCode)}</span>` : ""}
        <span class="gcb-name">${esc(callerName(p))}</span>
        ${call.phone ? `<span class="gcb-phone">${esc(shownPhone(call))}</span>` : linesOf(call).includes("test") ? "" : '<span class="gcb-meta">number not shown on the phone</span>'}
        ${call.international ? '<span class="gcb-tag">International</span>' : ""}
        ${callerAddressHtml(c)}
        <span class="gcb-age" data-age="${esc(call.firstAt || call.receivedAt)}">${age(call.firstAt || call.receivedAt)}</span>
      </div>`;
  }

  function rowHtml(p) {
    const id = esc(p.call.callId);
    const tone = p.customer ? "known" : "new";
    if (prompt && prompt.id === p.call.callId) {
      return `<div class="gcb-row" data-tone="${tone}" data-id="${id}">${whoHtml(p)}
        <span class="gcb-meta">The cart has items. For this caller:</span>
        <button type="button" data-act="current">Add to this cart</button>
        <button type="button" class="gcb-primary" data-act="new">Hold cart, new order</button>
        <button type="button" class="gcb-x" data-act="back" aria-label="Back">↩</button></div>`;
    }
    if (!p.call.phone) {
      const isTest = linesOf(p.call).includes("test");
      return `<div class="gcb-row" data-tone="${isTest ? "known" : "new"}" data-id="${id}">${whoHtml(p)}
      ${isTest ? '<span class="gcb-meta">The phone is connected ✓</span>' : '<button type="button" class="gcb-primary" data-act="typeNumber">Type number</button>'}
      <button type="button" class="gcb-x" data-act="dismiss" aria-label="Close this call">✕</button></div>`;
    }
    return `<div class="gcb-row" data-tone="${tone}" data-id="${id}">${whoHtml(p)}
      <button type="button" class="gcb-primary" data-act="SELECT">Select</button>
      <button type="button" class="gcb-x" data-act="dismiss" aria-label="Close this call">✕</button></div>`;
  }

  function statusChip(call) {
    if (call.status === "used") return '<span class="gcb-st used">✓ Order</span>';
    if (call.status === "ringing") return '<span class="gcb-st ringing">Ringing</span>';
    const typed = linesOf(call).every((k) => k === "typed");
    return typed ? '<span class="gcb-st">Closed</span>' : '<span class="gcb-st missed">No order</span>';
  }

  function recentHtml() {
    if (!recent) return '<div class="gcb-recent"><div class="gcb-empty">Loading recent calls…</div></div>';
    // Calls already showing as cards above are not repeated here.
    const onScreen = new Set(visibleCalls().map((p) => p.call.callId));
    const rows = recent.filter((p) => !onScreen.has(p.call.callId));
    if (!rows.length) return '<div class="gcb-recent"><div class="gcb-empty">No other calls yet.</div></div>';
    return `<div class="gcb-recent"><h4>Recent calls</h4>${rows
      .map((p) => {
        const call = p.call;
        const c = p.customer;
        return `<div class="gcb-rc" data-id="${esc(call.callId)}" data-recent="1">
          <div class="gcb-rc-who">
            <span class="gcb-rc-time">${esc(clock(call.firstAt || call.receivedAt))}</span>
            <span aria-hidden="true">${lineIcons(call)}</span>
            <span class="gcb-rc-name">${esc(callerName(p))}</span>
            <span>${esc(call.phone ? shownPhone(call) : "no number")}</span>
            ${statusChip(call)}
          </div>
          ${call.phone ? '<button type="button" class="gcb-primary" data-act="SELECT">Select</button>' : ""}
          <button type="button" class="gcb-rc-x" data-act="hide" aria-label="Remove this call from the list" title="Remove from list">✕</button>
        </div>`;
      })
      .join("")}</div>`;
  }

  function render(force = false) {
    if (!bar) return;
    const list = visibleCalls();
    // Redraw only when something changed: rebuilding the buttons every second
    // would swallow a tap that lands mid-redraw. The ages tick in place.
    const key = JSON.stringify([mode, prompt && [prompt.id, prompt.behavior], expanded, recent ? recent.length : -1, rev, recentCount,
      list.map((p) => [p.call.callId, p.call.receivedAt, (p.call.sources || []).join(","), p.customer?.customerId || "", p.customer?.name || ""])]);
    if (!force && key === shownKey && !bar.hidden) return tickAges();
    shownKey = key;
    let html = "";
    if (mode === "manual") {
      html += `<div class="gcb-row" data-tone="manual">
        <span class="gcb-icon" aria-hidden="true">☎</span>
        <div class="gcb-who"><span class="gcb-name">Caller number</span>
        <input type="tel" inputmode="tel" data-vk="tel" maxlength="30" placeholder="33450414" aria-label="Caller number" />
        <span class="gcb-err" hidden></span></div>
        <button type="button" class="gcb-primary" data-act="lookup">Look up</button>
        <button type="button" class="gcb-x" data-act="close" aria-label="Close">✕</button></div>`;
    }
    const shown = expanded ? list : list.slice(0, SHOW_MAX);
    html += shown.map(rowHtml).join("");
    if (mode === "manual") {
      html += recentHtml();
    } else if (list.length) {
      const more = list.length - shown.length;
      html += `<div class="gcb-foot">
        ${more > 0 ? `<button type="button" data-act="more">+${more} more</button>` : ""}
        ${expanded && list.length > SHOW_MAX ? '<button type="button" data-act="less">Show less</button>' : ""}
        <button type="button" data-act="recent">🕘 Recent calls${recentCount ? ` (${recentCount})` : ""}</button>
      </div>`;
    }
    const focusInput = mode === "manual" && !bar.querySelector("input");
    const typed = bar.querySelector("input")?.value || "";
    bar.innerHTML = html;
    if (mode === "manual") {
      const input = bar.querySelector("input");
      if (input) input.value = typed;
      if (focusInput) input?.focus();
    }
    bar.hidden = !html;
    placeFloat();
  }

  /* ---------- Floating window (Caller number + Recent calls) ---------- */
  const FLOAT_KEY = "gtct.callerFloatPos";
  function readFloatPos() {
    try { return JSON.parse(localStorage.getItem(FLOAT_KEY) || "null"); } catch { return null; }
  }
  function placeFloat() {
    if (!bar) return;
    const float = mode === "manual" && !bar.hidden;
    bar.classList.toggle("gcb-float", float);
    if (!float) { bar.style.left = bar.style.top = ""; return; }
    const pos = readFloatPos();
    const w = Math.min(720, window.innerWidth * 0.96);
    const left = pos ? pos.left : window.innerWidth - w - 16;
    const top = pos ? pos.top : 70;
    bar.style.left = `${Math.max(4, Math.min(left, window.innerWidth - 120))}px`;
    bar.style.top = `${Math.max(4, Math.min(top, window.innerHeight - 80))}px`;
  }
  function closeFloat() {
    if (mode !== "manual") return;
    mode = "calls";
    recent = null;
    render(true);
  }
  function bindFloat() {
    let drag = null;
    bar.addEventListener("pointerdown", (e) => {
      if (!bar.classList.contains("gcb-float")) return;
      const head = e.target.closest('.gcb-row[data-tone="manual"]');
      if (!head || e.target.closest("input,button")) return;
      const box = bar.getBoundingClientRect();
      drag = { dx: e.clientX - box.left, dy: e.clientY - box.top };
      head.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      bar.style.left = `${Math.max(4, Math.min(e.clientX - drag.dx, window.innerWidth - 120))}px`;
      bar.style.top = `${Math.max(4, Math.min(e.clientY - drag.dy, window.innerHeight - 60))}px`;
    });
    window.addEventListener("pointerup", () => {
      if (!drag) return;
      drag = null;
      try { localStorage.setItem(FLOAT_KEY, JSON.stringify({ left: parseFloat(bar.style.left), top: parseFloat(bar.style.top) })); } catch { /* ignore */ }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && bar.classList.contains("gcb-float")) closeFloat();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!bar.classList.contains("gcb-float") || bar.contains(e.target)) return;
      if (e.target.closest?.("#caller-id-btn, [data-caller-open]")) return; // the ☎ button toggles it itself
      if (e.target.closest?.("dialog[open]")) return;
      closeFloat();
    });
    window.addEventListener("resize", () => placeFloat());
  }

  function tickAges() {
    bar?.querySelectorAll("[data-age]").forEach((el) => {
      el.textContent = age(el.dataset.age);
    });
  }

  async function loadRecent() {
    const res = await api("/v1/caller-id/calls?recent=1");
    if (!res.ok) return;
    recent = res.json?.recent || [];
    recentCount = recent.length;
    render(true);
  }

  async function poll() {
    if (busy && Date.now() - busySince > 30000) busy = false; // never stay stuck
    if (stopped || busy || document.hidden) return;
    const res = await api("/v1/caller-id/calls");
    if (res.status === 401 || res.status === 403) {
      calls = [];
      if (bar) bar.hidden = true;
      return;
    }
    if (!res.ok) return;
    const nextRev = String(res.json?.rev || "");
    const changed = nextRev !== rev;
    calls = res.json?.active || [];
    recentCount = Number(res.json?.recentCount || 0);
    rev = nextRev;
    // Server agrees a card is closed: forget the local hide.
    for (const id of [...hidden]) if (!calls.some((p) => p.call.callId === id)) hidden.delete(id);
    // A call picked from Recent stays on screen while the cashier answers the cart question.
    if (prompt && !calls.some((p) => p.call.callId === prompt.id)) calls = [prompt.p, ...calls];
    if (changed && mode === "manual" && recent) void loadRecent();
    render();
  }

  function findCall(id) {
    return (
      calls.find((p) => p.call.callId === id) ||
      (recent || []).find((p) => p.call.callId === id) ||
      (prompt?.id === id ? prompt.p : null)
    );
  }

  async function closeOnServer(id, as) {
    await api("/v1/caller-id/clear", { callId: id, as });
  }

  async function choose(id, behavior) {
    const p = findCall(id);
    if (!p) return;
    const h = host();
    if (!h) {
      // Not on Sales: open Sales and fill the order there.
      window.location.href = `/?callerApply=${encodeURIComponent(behavior)}&callerId=${encodeURIComponent(id)}`;
      return;
    }
    if (h.hasCartItems?.()) {
      if (mode === "manual") mode = "calls";
      // A call picked from Recent shows as a card while the cashier answers.
      if (!calls.some((row) => row.call.callId === id)) calls = [p, ...calls];
      prompt = { id, behavior, p };
      render(true);
      return;
    }
    await apply(id, behavior, "current");
  }

  async function apply(id, behavior, cartMode) {
    const h = host();
    const p = findCall(id);
    if (!h || !p?.call?.phone) return;
    busy = true;
    busySince = Date.now();
    try {
      const ok = await h.apply(behavior, p, cartMode);
      if (ok === false) return;
      hidden.add(id);
      prompt = null;
      if (mode === "manual") { mode = "calls"; recent = null; }
      render(true);
      await closeOnServer(id, "used");
    } finally {
      busy = false;
    }
  }

  async function manualLookup() {
    const input = bar.querySelector("input");
    const err = bar.querySelector(".gcb-err");
    const phone = String(input?.value || "").trim();
    if (!phone) {
      if (err) { err.hidden = false; err.textContent = "Enter a phone number."; }
      return;
    }
    const res = await api("/v1/caller-id/incoming", { phone, source: "manual" });
    if (!res.ok) {
      if (err) { err.hidden = false; err.textContent = res.json?.error || "Could not look up this number."; }
      return;
    }
    const p = { call: res.json?.call || null, customer: res.json?.customer || null };
    if (p.call?.callId) {
      hidden.delete(p.call.callId);
      calls = [p, ...calls.filter((row) => row.call.callId !== p.call.callId)];
    }
    mode = "calls";
    recent = null;
    render(true);
  }

  function onClick(event) {
    const btn = event.target?.closest?.("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.closest("[data-id]")?.dataset.id || "";
    if (act === "SELECT" || act === "DELIVERY" || act === "TAKEAWAY") void choose(id, act);
    else if (act === "hide") {
      if (!id) return;
      recent = (recent || []).filter((p) => p.call.callId !== id);
      recentCount = Math.max(0, recentCount - 1);
      render(true);
      void closeOnServer(id, "hidden");
    }
    else if (act === "current" || act === "new") { if (prompt) void apply(prompt.id, prompt.behavior, act); }
    else if (act === "back") { prompt = null; render(true); }
    else if (act === "lookup") void manualLookup();
    else if (act === "close") { mode = "calls"; recent = null; render(true); }
    else if (act === "more") { expanded = true; render(true); }
    else if (act === "less") { expanded = false; render(true); }
    else if (act === "recent") { mode = "manual"; recent = null; render(true); void loadRecent(); }
    else if (act === "typeNumber") {
      // WhatsApp gave only a name: ask the caller's number, keep the card until used.
      mode = "manual";
      recent = null;
      render(true);
      void loadRecent();
    }
    else if (act === "dismiss") {
      if (!id) return;
      hidden.add(id);
      if (prompt?.id === id) prompt = null;
      render(true);
      void closeOnServer(id, "dismissed");
    }
  }

  /** Sales opened from another screen with ?callerApply=DELIVERY|TAKEAWAY&callerId=… */
  async function consumeApplyParam() {
    const url = new URL(window.location.href);
    const behavior = String(url.searchParams.get("callerApply") || "").toUpperCase();
    if (!["SELECT", "DELIVERY", "TAKEAWAY"].includes(behavior)) return;
    const id = String(url.searchParams.get("callerId") || "");
    url.searchParams.delete("callerApply");
    url.searchParams.delete("callerId");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    for (let i = 0; i < 40 && !host()?.ready?.(); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const res = await api("/v1/caller-id/calls?recent=1");
    if (!res.ok) return;
    calls = res.json?.active || [];
    recent = res.json?.recent || [];
    const target = id ? findCall(id) : calls[0];
    recent = null;
    if (!target) return;
    if (!calls.some((p) => p.call.callId === target.call.callId)) calls = [target, ...calls];
    await choose(target.call.callId, behavior);
  }

  window.GTCTCallerBar = {
    /** ☎ button: type a number, and see the recent calls. */
    openManual() {
      mount();
      mode = "manual";
      recent = null;
      render(true);
      void loadRecent();
    },
    stop() { stopped = true; if (bar) bar.hidden = true; },
    start() { stopped = false; },
  };

  function start() {
    mount();
    void poll();
    setInterval(() => void poll(), POLL_MS);
    void consumeApplyParam();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
