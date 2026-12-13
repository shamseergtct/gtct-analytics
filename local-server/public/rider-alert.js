/*
 * 🔔 Rider requests (every staff page, cashier + admin).
 * A bell on the top bar with the number of open rider requests: give back,
 * undo delivered, cancel, credit, payment check. A new request beeps once and pops up at the
 * top-right until someone opens it or it is answered. The bell's panel lists
 * every open request with the answer buttons; answering on any screen removes
 * it everywhere (the list comes from the server every 10 s).
 * Requests only — no notices for accepted / delivered orders.
 */
(() => {
  "use strict";
  if (window.GTCTRiderAlert) return;
  window.GTCTRiderAlert = true;
  const SKIP = ["/setup.html", "/recovery.html", "/monitor.html", "/pair.html", "/delivery-pool.html", "/prep.html"];
  if (SKIP.includes(location.pathname)) return;

  const POLL_MS = 10000;
  const SEEN_KEY = "gtct.riderAlerts.seen";
  const MUTE_KEY = "gtct.riderAlerts.mute";
  let bell = null;
  let panel = null;
  let toasts = null;
  let requests = [];
  let busyKey = "";
  let started = false;

  const css = `
.gra-bell{position:relative;display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 12px;border-radius:999px;
  border:1px solid #d7e0ea;background:#fff;color:#0c447c;font:inherit;font-weight:700;cursor:pointer;white-space:nowrap}
.gra-bell svg{flex:0 0 auto}
.gra-bell .gra-count{min-width:22px;height:22px;padding:0 6px;border-radius:999px;background:#b42318;color:#fff;font-size:.8rem;
  display:inline-flex;align-items:center;justify-content:center}
.gra-bell .gra-count[hidden]{display:none}
.gra-bell.is-on{border-color:#f3b4ae;background:#fdecea;color:#7a1d16;animation:gra-pulse 1.6s ease-in-out 3}
.gra-bell .gra-label{display:inline}
@media (max-width:1100px){.gra-bell .gra-label{display:none}}
@keyframes gra-pulse{0%,100%{box-shadow:0 0 0 0 rgba(180,35,24,.0)}50%{box-shadow:0 0 0 6px rgba(180,35,24,.18)}}
.gra-panel{position:fixed;z-index:80;top:64px;right:12px;width:min(460px,96vw);max-height:min(72vh,640px);overflow:auto;
  background:#fff;color:#142033;border:1px solid #d7e0ea;border-radius:16px;box-shadow:0 18px 48px rgba(15,22,33,.22);padding:12px 14px}
.gra-panel[hidden]{display:none}
.gra-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.gra-head h2{margin:0;font-size:1.1rem;font-weight:800}
.gra-mute{display:inline-flex;align-items:center;gap:6px;font-size:.84rem;font-weight:600;color:#5b6b7c;cursor:pointer}
.gra-empty{margin:10px 0;color:#5b6b7c}
.gra-item{border-top:1px solid #e3e9f0;padding:10px 0;display:grid;gap:4px}
.gra-item:first-of-type{border-top:0}
.gra-title{font-weight:800}
.gra-title .gra-kind{display:inline-block;margin-right:6px;padding:1px 8px;border-radius:999px;font-size:.78rem;font-weight:800}
.gra-kind.k-RELEASE{background:#e6f1fb;color:#0c447c}.gra-kind.k-UNDO{background:#eeedfe;color:#3c3489}.gra-kind.k-CANCEL{background:#fdecea;color:#7a1d16}
.gra-kind.k-CREDIT{background:#f6eedf;color:#633806}.gra-kind.k-PAYMENT{background:#eaf3de;color:#27500a}
.gra-sub{color:#5b6b7c;font-size:.86rem}
.gra-reason{font-size:.9rem}
.gra-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
.gra-actions button{min-height:40px;padding:0 14px;border-radius:10px;border:1px solid #d7e0ea;background:#fff;color:#0b539e;
  font:inherit;font-weight:700;cursor:pointer}
.gra-actions button.gra-primary{background:#0c447c;border-color:#0c447c;color:#fff}
.gra-actions button.is-confirm{background:#b42318;border-color:#b42318;color:#fff}
.gra-actions button[disabled]{opacity:.6;cursor:default}
.gra-err{color:#b42318;font-weight:600;font-size:.86rem}
.gra-toasts{position:fixed;z-index:81;top:70px;right:12px;display:grid;gap:8px;width:min(360px,94vw)}
.gra-toast{background:#fff;border:2px solid #f5c27a;border-radius:14px;box-shadow:0 12px 32px rgba(15,22,33,.2);padding:10px 12px;color:#142033}
.gra-toast b{display:block;font-weight:800;margin-bottom:2px}
.gra-toast .gra-actions{margin-top:8px}`;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const BELL_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.84V3a1.5 1.5 0 0 0-3 0v1.16A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2z"/></svg>';
  const KIND = {
    RELEASE: ["Give back", "🛵"],
    UNDO: ["Undo delivered", "↩"],
    CANCEL: ["Cancel", "✕"],
    CREDIT: ["Credit", "📒"],
    PAYMENT: ["Payment check", "💵"],
  };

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

  function seenSet() {
    try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || "[]")); } catch { return new Set(); }
  }
  function saveSeen(set) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-400))); } catch { /* private mode */ }
  }
  function muted() {
    try { return localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; }
  }

  function beep() {
    if (muted()) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const t = ctx.currentTime;
      for (const [at, f] of [[0, 880], [0.18, 1175]]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + at);
        g.gain.exponentialRampToValueAtTime(0.25, t + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.16);
        o.connect(g).connect(ctx.destination);
        o.start(t + at);
        o.stop(t + at + 0.17);
      }
      setTimeout(() => ctx.close?.(), 600);
    } catch { /* no audio */ }
  }

  const token = (r) => (r.tokenNumber != null ? `#${String(r.tokenNumber).padStart(3, "0")}` : "");
  const money = (r) => `BD ${(Number(r.amountMinor || 0) / 10 ** Number(r.currencyDecimals ?? 3)).toFixed(Number(r.currencyDecimals ?? 3))}`;
  function ago(iso) {
    const ms = Date.now() - Date.parse(iso || "");
    if (!Number.isFinite(ms) || ms < 0) return "";
    const m = Math.floor(ms / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    return `${h} h ago`;
  }
  function headline(r) {
    const who = r.riderName || "Rider";
    if (r.type === "RELEASE") return `${who} asks to give back ${token(r) || r.orderNumber}`;
    if (r.type === "UNDO") return `${who} asks to undo delivered ${token(r) || r.orderNumber}`;
    if (r.type === "CANCEL") return `${who} asks to cancel ${token(r) || r.orderNumber}`;
    if (r.type === "CREDIT") return `${who}: ${token(r) || r.orderNumber} on credit`;
    return `${who}: check payment of ${token(r) || r.orderNumber}`;
  }

  async function openDetails(r) {
    closePanel();
    try {
      const m = await import("/quickFind.js?v=sr1");
      await m.openOrderById(r.orderId);
    } catch {
      location.href = `/orders.html`;
    }
  }

  /** Answer buttons: [label, action, primary, needsConfirm] */
  function answers(r) {
    if (r.type === "RELEASE") return [["Refuse", "REFUSE", false, true], ["Allow", "ALLOW", true, false]];
    if (r.type === "UNDO") return [["Refuse", "REFUSE", false, true], ["Allow", "ALLOW", true, false]];
    if (r.type === "CANCEL") return [["Decline", "REJECT_CANCEL", false, false], ["Approve cancel", "APPROVE_CANCEL", true, true]];
    if (r.type === "CREDIT") return [["Reject", "CREDIT_REJECTED", false, true], ["Approve credit", "CREDIT_APPROVED", true, false]];
    // Rider says "paid at shop": already paid → Confirm; not paid → Take payment (paying confirms it).
    if (r.type === "PAYMENT" && r.alreadyPaid === true) return [["Confirm", "ACK_SHOP_PAID", true, false]];
    if (r.type === "PAYMENT" && r.alreadyPaid === false) return [["Take payment", "TAKE_PAYMENT", true, false]];
    return [];
  }

  async function answer(r, action) {
    const id = encodeURIComponent(r.orderId);
    if (r.type === "RELEASE") return api(`/v1/delivery-review/${id}/release`, { requestId: r.requestId, decision: action });
    if (r.type === "UNDO") return api(`/v1/delivery-review/${id}/undo-request`, { requestId: r.requestId, decision: action });
    if (r.type === "CANCEL") return api(`/v1/delivery-review/${id}/cancellation`, { action, expectedVersion: r.version });
    // Same as the order card: Approve puts the credit on the bill (customer's account); Reject sends it back to the rider.
    if (action === "ACK_SHOP_PAID") return api(`/v1/delivery-review/${id}/split`, { action: "ACK_SHOP_PAID", reportVersion: r.reportVersion });
    if (action === "TAKE_PAYMENT") {
      if (typeof window.gtctOpenTakePayment === "function") { void window.gtctOpenTakePayment(r.orderId); return { ok: true, status: 200, json: {} }; }
      location.href = `/?payOrder=${id}`;
      return { ok: true, status: 200, json: {} };
    }
    if (r.type === "CREDIT") {
      return action === "CREDIT_APPROVED"
        ? api(`/v1/delivery-review/${id}/split`, { action: "APPROVE_CREDIT", reportVersion: r.reportVersion,
            submissionId: `rcr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` })
        : api(`/v1/delivery-review/${id}/split`, { action: "REJECT_CREDIT", reportVersion: r.reportVersion, note: "Rejected by shop" });
    }
    return { ok: false, json: null };
  }

  function actionRow(r, { inToast = false } = {}) {
    const row = document.createElement("div");
    row.className = "gra-actions";
    const err = document.createElement("p");
    err.className = "gra-err";
    err.hidden = true;
    if (inToast) {
      const later = document.createElement("button");
      later.type = "button";
      later.textContent = "Later";
      later.addEventListener("click", () => dismissToast(r.key));
      row.append(later);
    }
    for (const [label, action, primary, confirm] of answers(r)) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (primary) b.className = "gra-primary";
      let armed = false;
      b.addEventListener("click", async () => {
        if (busyKey) return;
        if (confirm && !armed) {
          armed = true;
          b.textContent = `Tap again: ${label}`;
          b.classList.add("is-confirm");
          setTimeout(() => {
            armed = false;
            b.textContent = label;
            b.classList.remove("is-confirm");
          }, 3500);
          return;
        }
        busyKey = r.key;
        row.querySelectorAll("button").forEach((x) => (x.disabled = true));
        const res = await answer(r, action);
        busyKey = "";
        if (!res.ok) {
          err.textContent = res.json?.error || "Could not save. Open the order and try there.";
          err.hidden = false;
          row.querySelectorAll("button").forEach((x) => (x.disabled = false));
          return;
        }
        dismissToast(r.key);
        await poll(false);
      });
      row.append(b);
    }
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = r.type === "PAYMENT" ? "Open details" : "Open";
    if (r.type === "PAYMENT" && !answers(r).length) open.className = "gra-primary";
    open.addEventListener("click", () => {
      dismissToast(r.key);
      void openDetails(r);
    });
    row.append(open);
    const wrap = document.createElement("div");
    wrap.append(row, err);
    return wrap;
  }

  function renderPanel() {
    if (!panel) return;
    const list = panel.querySelector(".gra-list");
    list.replaceChildren();
    panel.querySelector(".gra-head h2").textContent = `Rider requests${requests.length ? ` · ${requests.length}` : ""}`;
    if (!requests.length) {
      const p = document.createElement("p");
      p.className = "gra-empty";
      p.textContent = "No rider requests waiting.";
      list.append(p);
      return;
    }
    for (const r of requests) {
      const item = document.createElement("div");
      item.className = "gra-item";
      const [kind, icon] = KIND[r.type] || [r.type, "•"];
      item.innerHTML = `<div class="gra-title"><span class="gra-kind k-${esc(r.type)}">${esc(icon)} ${esc(kind)}</span>${esc(r.riderName || "Rider")} · ${esc(token(r))} ${esc(r.orderNumber || "")}</div>
        <div class="gra-sub">${esc([r.customerName, r.blockNumber && `Block ${r.blockNumber}`, money(r), ago(r.at)].filter(Boolean).join(" · "))}</div>
        ${r.reason ? `<div class="gra-reason">“${esc(r.reason)}”</div>` : ""}`;
      item.append(actionRow(r));
      list.append(item);
    }
  }

  function ensureToasts() {
    if (toasts) return toasts;
    toasts = document.createElement("div");
    toasts.className = "gra-toasts";
    toasts.setAttribute("aria-live", "polite");
    document.body.append(toasts);
    return toasts;
  }
  function showToast(r) {
    const host = ensureToasts();
    if (host.querySelector(`[data-key="${CSS.escape(r.key)}"]`)) return;
    while (host.children.length >= 3) host.firstElementChild.remove();
    const t = document.createElement("div");
    t.className = "gra-toast";
    t.dataset.key = r.key;
    t.setAttribute("role", "alert");
    t.innerHTML = `<b>🔔 New rider request</b><div>${esc(headline(r))}</div><div class="gra-sub">${esc([r.customerName, r.blockNumber && `Block ${r.blockNumber}`, r.reason && `“${r.reason}”`].filter(Boolean).join(" · "))}</div>`;
    t.append(actionRow(r, { inToast: true }));
    host.append(t);
  }
  function dismissToast(key) {
    toasts?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.remove();
  }

  function paintBell() {
    if (!bell) return;
    const n = requests.length;
    const c = bell.querySelector(".gra-count");
    c.hidden = !n;
    c.textContent = n > 99 ? "99+" : String(n);
    bell.classList.toggle("is-on", n > 0);
    bell.setAttribute("aria-label", n ? `Rider requests, ${n} waiting` : "Rider requests");
  }

  function closePanel() {
    if (panel) panel.hidden = true;
    bell?.setAttribute("aria-expanded", "false");
  }
  function togglePanel() {
    if (!panel) return;
    panel.hidden = !panel.hidden;
    bell.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      // The panel lists the same requests: clear the pop-ups so they don't cover it.
      toasts?.replaceChildren();
      const r = bell.getBoundingClientRect();
      panel.style.top = `${Math.round(r.bottom + 8)}px`;
      renderPanel();
    }
  }

  async function poll(allowBeep = true) {
    const res = await api("/v1/rider-requests");
    if (!res.ok || !Array.isArray(res.json?.requests)) return;
    const before = requests.map((r) => r.key).join("|");
    requests = res.json.requests;
    const changed = before !== requests.map((r) => r.key).join("|");
    const keys = new Set(requests.map((r) => r.key));
    // Answered elsewhere: its pop-up goes away.
    toasts?.querySelectorAll(".gra-toast").forEach((t) => {
      if (!keys.has(t.dataset.key)) t.remove();
    });
    const seen = seenSet();
    const fresh = requests.filter((r) => !seen.has(r.key));
    if (fresh.length) {
      if (!panel || panel.hidden) for (const r of fresh.slice(0, 3)) showToast(r);
      for (const r of fresh) seen.add(r.key);
      saveSeen(seen);
      if (allowBeep) beep(); // once per new request (several at once = one beep)
    }
    paintBell();
    if (panel && !panel.hidden && !busyKey && changed) renderPanel();
  }

  function mountBell() {
    const actions =
      document.querySelector("#main-view header.topbar .topbar-actions") ||
      document.querySelector("header.topbar .topbar-actions");
    if (!actions) return false;
    if (actions.querySelector(".gra-bell")) return true;
    bell = document.createElement("button");
    bell.type = "button";
    bell.className = "gra-bell";
    bell.title = "Rider requests";
    bell.setAttribute("aria-haspopup", "dialog");
    bell.setAttribute("aria-expanded", "false");
    bell.innerHTML = `${BELL_SVG}<span class="gra-label">Rider requests</span><span class="gra-count" hidden>0</span>`;
    bell.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePanel();
    });
    actions.insertBefore(bell, actions.firstElementChild);

    panel = document.createElement("div");
    panel.className = "gra-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Rider requests");
    panel.innerHTML = `<div class="gra-head"><h2>Rider requests</h2>
      <label class="gra-mute"><input type="checkbox" class="gra-mute-box"> Mute sound on this screen</label></div>
      <div class="gra-list"></div>`;
    const box = panel.querySelector(".gra-mute-box");
    box.checked = muted();
    box.addEventListener("change", () => {
      try { localStorage.setItem(MUTE_KEY, box.checked ? "1" : "0"); } catch { /* private mode */ }
    });
    panel.addEventListener("click", (e) => e.stopPropagation());
    document.body.append(panel);
    document.addEventListener("click", closePanel);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closePanel();
    });
    return true;
  }

  async function start() {
    if (started) return;
    const me = await api("/v1/session/me");
    if (!me.ok || !me.json?.authenticated) {
      setTimeout(start, 5000); // sign-in screen: try again after login
      return;
    }
    const role = me.json.role;
    const perms = me.json.permissions || [];
    if (!["admin", "cashier"].includes(role) || !(role === "admin" || perms.includes("sales.orders.view"))) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    let tries = 0;
    while (!mountBell() && tries < 20) {
      tries += 1;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!bell) return;
    started = true;
    await poll(true);
    setInterval(() => void poll(true), POLL_MS);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start());
  else void start();
})();
