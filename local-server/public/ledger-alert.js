/*
 * GTCT bill health alert: an amber bar when a bill has more payment than its
 * total (this should never happen; it once blanked the Orders board).
 * Admin gets a one-tap Fix (payment brought down to the bill total, kept in the
 * bill's payment history). Cashier is told to call the Admin.
 * Checks when the page opens and every 5 minutes.
 */
(() => {
  "use strict";
  if (window.GTCTLedgerAlert) return;
  const POLL_MS = 5 * 60 * 1000;
  let bar = null;
  let bills = [];
  let canFix = false;
  let busy = false;

  const css = `
.gtct-ledger-alert{position:sticky;top:0;z-index:58;display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:8px 14px;border-bottom:1px solid #fac775;background:#faeeda;color:#633806;font:inherit}
.gtct-ledger-alert[hidden]{display:none}
.gtct-ledger-alert .gla-text{flex:1 1 300px;min-width:0;font-size:.98rem}
.gtct-ledger-alert .gla-text b{font-weight:800}
.gtct-ledger-alert .gla-err{color:#a32d2d;font-size:.88rem}
.gtct-ledger-alert button{min-height:40px;padding:6px 14px;border-radius:10px;border:1px solid #ba7517;
  background:#ba7517;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.gtct-ledger-alert button[disabled]{opacity:.6;cursor:default}`;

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

  let money = { decimals: 3, label: "BD" };
  const fmt = (c) => `${money.label} ${(Number(c || 0) / 10 ** money.decimals).toFixed(money.decimals)}`;

  function mount() {
    if (bar) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    bar = document.createElement("div");
    bar.className = "gtct-ledger-alert";
    bar.setAttribute("role", "alert");
    bar.hidden = true;
    const after = document.querySelector(".gtct-print-alert") || document.querySelector(".gtct-caller-bar") || document.querySelector("header.topbar");
    if (after?.parentNode) after.parentNode.insertBefore(bar, after.nextSibling);
    else document.body.prepend(bar);
    bar.addEventListener("click", onClick);
  }

  function render(error = "") {
    if (!bar) return;
    if (!bills.length) { bar.hidden = true; bar.innerHTML = ""; return; }
    const b = bills[0];
    const tok = b.tokenNumber != null ? ` · Token ${String(b.tokenNumber).padStart(3, "0")}` : "";
    bar.innerHTML = `<span aria-hidden="true">⚠️</span>
      <span class="gla-text"><b>${bills.length === 1 ? "1 bill needs attention" : `${bills.length} bills need attention`}:</b>
        ${esc(b.orderNumber)}${esc(tok)} · paid ${esc(fmt(b.recordedCents))}, bill ${esc(fmt(b.totalCents))}
        ${canFix ? "" : " · <i>call the Admin to fix it</i>"}
        ${error ? `<br><span class="gla-err">${esc(error)}</span>` : ""}</span>
      ${canFix ? `<button type="button" data-fix="${esc(b.orderId)}" ${busy ? "disabled" : ""}>${busy ? "Fixing…" : "Fix"}</button>` : ""}`;
    bar.hidden = false;
  }

  async function onClick(event) {
    const btn = event.target.closest("[data-fix]");
    if (!btn || busy) return;
    const b = bills.find((x) => x.orderId === btn.dataset.fix);
    if (!b) return;
    if (!window.confirm(`Fix ${b.orderNumber}?\nThe payment (${fmt(b.recordedCents)}) will be brought down to the bill total (${fmt(b.totalCents)}).\nCredit is reduced first, then advance, bank, cash. Kept in the bill's payment history.`)) return;
    busy = true;
    render();
    const res = await api(`/v1/ledger-health/${encodeURIComponent(b.orderId)}/fix`, {});
    busy = false;
    if (!res.ok) { render(res.json?.error || "Could not fix this bill."); return; }
    await check();
  }

  async function check() {
    if (document.hidden) return;
    const res = await api("/v1/ledger-health");
    if (!res.ok) return;
    bills = res.json?.bills || [];
    canFix = Boolean(res.json?.canFix);
    if (res.json?.currencyDecimals != null) {
      money = { decimals: Number(res.json.currencyDecimals), label: String(res.json.currencyLabel || "BD").replace(/:$/, "") };
    }
    if (bills.length) mount();
    render();
  }

  async function start() {
    await check();
    setInterval(() => void check(), POLL_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
  }

  window.GTCTLedgerAlert = { check };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start());
  else void start();
})();
