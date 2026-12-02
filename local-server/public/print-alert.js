/*
 * GTCT print alert: a red bar under the top bar when a ticket did not print.
 * Shown on Sales, Orders and Prep. Stays (with a beep for each new failure)
 * until the ticket is reprinted or ignored in Print jobs.
 * Sales registers window.GTCTPrintHost to open its Print jobs panel;
 * elsewhere "Open print jobs" goes to Sales with ?printJobs=1.
 */
(() => {
  "use strict";
  const POLL_MS = 5000;
  const SEEN_KEY = "gtct.printAlert.seen";
  let bar = null;
  let role = "";
  let stopped = false;
  let busy = false;
  let shownKey = "";
  let jobs = [];

  const css = `
.gtct-print-alert{position:sticky;top:0;z-index:59;display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:8px 14px;border-bottom:1px solid #f3b4ae;background:#fdecea;color:#7a1d16;font:inherit}
.gtct-print-alert[hidden]{display:none}
.gtct-print-alert .gpa-icon{font-size:20px;line-height:1}
.gtct-print-alert .gpa-text{flex:1 1 300px;min-width:0;font-size:.98rem}
.gtct-print-alert .gpa-text b{font-weight:800}
.gtct-print-alert .gpa-err{opacity:.85;font-size:.86rem}
.gtct-print-alert button{min-height:40px;padding:6px 14px;border-radius:10px;border:1px solid rgba(0,0,0,.2);
  background:#fff;color:inherit;font:inherit;font-weight:700;cursor:pointer}
.gtct-print-alert button.gpa-primary{background:#b42318;border-color:#b42318;color:#fff}
.gtct-print-alert button[disabled]{opacity:.6;cursor:default}`;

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

  function seenSet() {
    try { return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) || "[]")); } catch { return new Set(); }
  }
  function saveSeen(set) {
    try { sessionStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-300))); } catch { /* private mode */ }
  }

  function beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const now = ctx.currentTime;
      [0, 0.28].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.25, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.22);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.24);
      });
      setTimeout(() => ctx.close?.(), 900);
    } catch { /* no sound on this device */ }
  }

  function ticketLabel(job) {
    if (job.jobType === "CASHIER") return "Bill";
    return `${job.stationName || "Kitchen"} ticket`;
  }
  function tokenLabel(job) {
    return job.tokenNumber == null ? job.orderNumber || "order" : `Token ${String(job.tokenNumber).padStart(3, "0")}`;
  }
  function shortError(text) {
    const t = String(text || "").trim();
    return t.length > 70 ? `${t.slice(0, 67)}…` : t;
  }

  function mount() {
    if (bar) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    bar = document.createElement("div");
    bar.className = "gtct-print-alert";
    bar.setAttribute("role", "alert");
    bar.hidden = true;
    const after = document.querySelector(".gtct-caller-bar") || document.querySelector("header.topbar");
    if (after?.parentNode) after.parentNode.insertBefore(bar, after.nextSibling);
    else document.body.prepend(bar);
    bar.addEventListener("click", onClick);
  }

  function render() {
    if (!bar) return;
    const key = JSON.stringify([role, jobs.map((j) => j.jobId)]);
    if (key === shownKey) return;
    shownKey = key;
    if (!jobs.length) {
      bar.hidden = true;
      bar.innerHTML = "";
      return;
    }
    const first = jobs[0];
    const isAdmin = role === "admin";
    const text = jobs.length === 1
      ? `<b>Not printed:</b> ${esc(ticketLabel(first))} · ${esc(tokenLabel(first))} · ${esc(first.printerName || "printer")}
         ${first.lastError ? `<span class="gpa-err">(${esc(shortError(first.lastError))})</span>` : ""}`
      : `<b>${jobs.length} tickets not printed</b> · latest: ${esc(ticketLabel(first))} · ${esc(tokenLabel(first))} · ${esc(first.printerName || "printer")}`;
    bar.innerHTML = `<span class="gpa-icon" aria-hidden="true">🖨</span>
      <span class="gpa-text">${text}${isAdmin ? "" : ' <span class="gpa-err">· ask an admin to reprint</span>'}</span>
      ${isAdmin ? `<button type="button" class="gpa-primary" data-act="reprint">${jobs.length === 1 ? "Reprint" : `Reprint all (${jobs.length})`}</button>` : ""}
      <button type="button" data-act="open">Open print jobs</button>`;
    bar.hidden = false;
  }

  async function onClick(event) {
    const btn = event.target.closest("button[data-act]");
    if (!btn || busy) return;
    const act = btn.getAttribute("data-act");
    if (act === "open") {
      if (window.GTCTPrintHost?.open) window.GTCTPrintHost.open();
      else window.location.href = "/?printJobs=1";
      return;
    }
    if (act === "reprint") {
      busy = true;
      btn.disabled = true;
      btn.textContent = "Reprinting…";
      const failed = [];
      for (const job of jobs.slice(0, 20)) {
        const res = await api(`/v1/print-jobs/${encodeURIComponent(job.jobId)}/reprint`, {});
        if (!res.ok) failed.push(`${tokenLabel(job)}: ${res.json?.error || "could not reprint"}`);
      }
      busy = false;
      if (failed.length) window.alert(`Not reprinted:\n${failed.join("\n")}\nUse Open print jobs → Ignore if the order is closed.`);
      shownKey = "";
      await poll();
      window.GTCTPrintHost?.refresh?.();
    }
  }

  async function poll() {
    if (stopped || document.hidden) return;
    const res = await api("/v1/print-jobs/alerts");
    if (res.status === 401 || res.status === 403) {
      stopped = true; // not signed in or no access on this screen
      if (bar) bar.hidden = true;
      return;
    }
    if (!res.ok) return;
    jobs = res.json?.recentAttention || [];
    const seen = seenSet();
    const fresh = jobs.filter((j) => !seen.has(j.jobId));
    if (fresh.length) {
      fresh.forEach((j) => seen.add(j.jobId));
      saveSeen(seen);
      beep();
    }
    mount();
    render();
  }

  async function start() {
    const me = await api("/v1/session/me");
    if (!me.ok) {
      // Sign-in screen: try again shortly (Sales signs in on the same page).
      setTimeout(start, 4000);
      return;
    }
    role = String(me.json?.role || "");
    await poll();
    setInterval(() => void poll(), POLL_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void poll(); });
  }

  window.GTCTPrintAlert = { refresh: () => { shownKey = ""; return poll(); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start());
  else void start();
})();
