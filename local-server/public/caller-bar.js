/*
 * GTCT caller bar: one line under the top header when the landline rings.
 * Name · number · [Delivery] [Takeaway] [x]. Shown on Sales, Orders and Prep.
 * On Sales the buttons fill the order (app.js registers window.GTCTCallerHost);
 * elsewhere they open Sales with ?callerApply=DELIVERY|TAKEAWAY.
 * The server's latest call is the shared state: Dismiss / Use clears it everywhere.
 */
(() => {
  "use strict";
  // The bar stays until a new call comes in or the cashier closes it (✕ / uses it).
  const POLL_MS = 1000;
  let bar = null;
  let payload = null; // { call, customer }
  let mode = "call"; // call | prompt | manual
  let pendingBehavior = "";
  let hiddenFor = ""; // receivedAt hidden on this screen only (while applying)
  let stopped = false;
  let busy = false;
  let busySince = 0;
  let shownKey = ""; // what the bar currently shows (redraw only when it changes)

  const css = `
.gtct-caller-bar{position:sticky;top:0;z-index:60;display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:8px 62px 8px 14px;border-bottom:1px solid #b7dfc5;background:#e7f6ec;color:#14532d;font:inherit;
  box-sizing:border-box;max-width:100vw;overflow-wrap:anywhere}
.gtct-caller-bar[data-tone="new"]{background:#fff4d6;border-bottom-color:#f1d48a;color:#713f12}
.gtct-caller-bar[hidden]{display:none}
.gtct-caller-bar .gcb-icon{font-size:20px;line-height:1}
.gtct-caller-bar .gcb-who{display:flex;align-items:baseline;gap:10px;flex:1 1 260px;min-width:0;flex-wrap:wrap}
.gtct-caller-bar .gcb-name{font-weight:700;font-size:1.05rem}
.gtct-caller-bar .gcb-phone{font-size:1.05rem;font-variant-numeric:tabular-nums}
.gtct-caller-bar .gcb-meta{font-size:.82rem;opacity:.85}
.gtct-caller-bar .gcb-tag{font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.08)}
.gtct-caller-bar button{min-height:40px;padding:6px 14px;border-radius:10px;border:1px solid rgba(0,0,0,.2);
  background:#fff;color:inherit;font:inherit;font-weight:700;cursor:pointer}
.gtct-caller-bar button.gcb-primary{background:#1e3a8a;border-color:#1e3a8a;color:#fff}
.gtct-caller-bar button.gcb-x{min-width:40px;padding:6px 10px;position:absolute;right:12px;top:8px}
.gtct-caller-bar input{min-height:40px;padding:6px 10px;border-radius:10px;border:1px solid rgba(0,0,0,.25);font:inherit;width:180px}
.gtct-caller-bar .gcb-err{color:#b91c1c;font-size:.85rem}
.gtct-caller-bar .gcb-second{background:#dbeafe;color:#1e3a8a}
.gtct-caller-bar .gcb-addr{opacity:1;font-weight:700}`;

  const $ = (sel, root = bar) => root.querySelector(sel);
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
    bar.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target?.matches?.("input")) {
        e.preventDefault();
        void manualLookup();
      }
    });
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

  function render() {
    if (!bar) return;
    // Redraw only when something changed: rebuilding the buttons every second
    // would swallow a tap that lands mid-redraw.
    const key = JSON.stringify([mode, pendingBehavior, payload?.call?.receivedAt || "", payload?.call?.phone || "",
      payload?.customer?.customerId || "", payload?.customer?.name || "", payload?.customer?.matchedAddressId || ""]);
    if (key === shownKey && !bar.hidden) return;
    shownKey = key;
    if (mode === "manual") {
      bar.dataset.tone = "new";
      bar.innerHTML = `<span class="gcb-icon" aria-hidden="true">☎</span>
        <div class="gcb-who"><span class="gcb-name">Caller number</span>
        <input type="tel" inputmode="tel" data-vk="tel" maxlength="30" placeholder="33450414" aria-label="Caller number" />
        <span class="gcb-err" hidden></span></div>
        <button type="button" class="gcb-primary" data-act="lookup">Look up</button>
        <button type="button" class="gcb-x" data-act="close" aria-label="Close">✕</button>`;
      bar.hidden = false;
      $("input")?.focus();
      return;
    }
    const call = payload?.call;
    if (!call?.phone) {
      bar.hidden = true;
      return;
    }
    const c = payload.customer;
    const phone = call.international && call.e164 ? call.e164 : call.phone;
    bar.dataset.tone = c ? "known" : "new";
    const who = `<span class="gcb-icon" aria-hidden="true">☎</span>
      <div class="gcb-who">
        ${c && c.customerCode ? `<span class="gcb-tag">${esc(c.customerCode)}</span>` : ""}
        <span class="gcb-name">${esc(c ? c.name || "Saved customer" : "New caller")}</span>
        <span class="gcb-phone">${esc(phone)}</span>
        ${call.international ? '<span class="gcb-tag">International</span>' : ""}
        ${callerAddressHtml(c)}
      </div>`;
    if (mode === "prompt") {
      const label = pendingBehavior === "DELIVERY" ? "Delivery" : "Takeaway";
      bar.innerHTML = `${who}
        <span class="gcb-meta">The cart has items. ${esc(label)} for this caller:</span>
        <button type="button" data-act="current">Add to this cart</button>
        <button type="button" class="gcb-primary" data-act="new">Hold cart, new order</button>
        <button type="button" class="gcb-x" data-act="back" aria-label="Back">↩</button>`;
    } else {
      bar.innerHTML = `${who}
        <button type="button" class="gcb-primary" data-act="DELIVERY">Delivery</button>
        <button type="button" data-act="TAKEAWAY">Takeaway</button>
        <button type="button" class="gcb-x" data-act="dismiss" aria-label="Dismiss caller">✕</button>`;
    }
    bar.hidden = false;
  }

  function currentCall() {
    const call = payload?.call;
    if (!call?.receivedAt) return null;
    if (hiddenFor && hiddenFor === call.receivedAt) return null;
    return call;
  }

  async function poll() {
    if (busy && Date.now() - busySince > 30000) busy = false; // never stay stuck
    if (stopped || busy || document.hidden) return;
    const res = await api("/v1/caller-id/latest");
    if (res.status === 401 || res.status === 403) {
      payload = null;
      if (bar) bar.hidden = true;
      return;
    }
    if (!res.ok) return;
    const next = { call: res.json?.call || null, customer: res.json?.customer || null };
    const changed = next.call?.receivedAt !== payload?.call?.receivedAt;
    // Manual lookup box open: leave it alone unless a new call comes in.
    if (mode === "manual" && !(changed && next.call?.receivedAt)) return;
    payload = next;
    if (changed) {
      mode = "call";
      pendingBehavior = "";
    }
    if (mode === "prompt") return; // keep the prompt the cashier is answering
    if (currentCall()) render();
    else if (bar) bar.hidden = true;
  }

  async function clearServer() {
    await api("/v1/caller-id/clear", {});
  }

  async function choose(behavior) {
    const h = host();
    if (!h) {
      // Not on Sales: open Sales and fill the order there.
      window.location.href = `/?callerApply=${encodeURIComponent(behavior)}`;
      return;
    }
    if (h.hasCartItems?.()) {
      pendingBehavior = behavior;
      mode = "prompt";
      render();
      return;
    }
    await apply(behavior, "current");
  }

  async function apply(behavior, cartMode) {
    const h = host();
    if (!h || !payload?.call?.phone) return;
    busy = true;
    busySince = Date.now();
    try {
      const ok = await h.apply(behavior, payload, cartMode);
      if (ok === false) return;
      hiddenFor = payload.call.receivedAt;
      mode = "call";
      pendingBehavior = "";
      if (bar) bar.hidden = true;
      await clearServer();
    } finally {
      busy = false;
    }
  }

  async function manualLookup() {
    const input = $("input");
    const err = $(".gcb-err");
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
    payload = { call: res.json?.call || null, customer: res.json?.customer || null };
    hiddenFor = "";
    mode = "call";
    render();
  }

  function onClick(event) {
    const btn = event.target?.closest?.("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "DELIVERY" || act === "TAKEAWAY") void choose(act);
    else if (act === "current" || act === "new") void apply(pendingBehavior, act);
    else if (act === "back") { mode = "call"; pendingBehavior = ""; render(); }
    else if (act === "lookup") void manualLookup();
    else if (act === "close") { mode = "call"; render(); if (!currentCall()) bar.hidden = true; }
    else if (act === "dismiss") {
      if (payload?.call?.receivedAt) hiddenFor = payload.call.receivedAt;
      bar.hidden = true;
      void clearServer();
    }
  }

  /** Sales opened from another screen with ?callerApply=DELIVERY|TAKEAWAY. */
  async function consumeApplyParam() {
    const url = new URL(window.location.href);
    const behavior = String(url.searchParams.get("callerApply") || "").toUpperCase();
    if (!["DELIVERY", "TAKEAWAY"].includes(behavior)) return;
    url.searchParams.delete("callerApply");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    for (let i = 0; i < 40 && !host()?.ready?.(); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const res = await api("/v1/caller-id/latest");
    if (!res.ok || !res.json?.call?.phone) return;
    payload = { call: res.json.call, customer: res.json.customer || null };
    await choose(behavior);
  }

  window.GTCTCallerBar = {
    openManual() {
      mount();
      mode = "manual";
      render();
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
