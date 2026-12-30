/**
 * Transactions (Admin, was "Money"): Quick payout — money paid now from one or more accounts,
 * with a bill photo; the office completes the details. Today's list with cancel.
 * Pay out — a supplier's due, staff salary / advance, fixed bills (rent, electricity…):
 * the same payment form, with who it is paid to already chosen.
 * Server: GET/POST /v1/payouts, POST /v1/payouts/:id/cancel, GET /v1/pay-out,
 *         POST /v1/fixed-bills, POST /v1/fixed-bills/:id/remove
 */
import { photoPicker, kb } from "./photoPages.js?v=2";

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}
const KINDS = [["PURCHASE", "Purchase"], ["EXPENSE", "Expense"], ["SALARY", "Salary"], ["OTHER", "Other"]];
const KIND_LABEL = Object.fromEntries(KINDS);
const CSS = `
.mo-dlg{border:0;outline:none;border-radius:18px;padding:0;width:min(480px,96vw);max-height:94dvh;box-shadow:0 18px 50px rgba(15,27,45,.25)}
.mo-dlg::backdrop{background:rgba(15,27,45,.45)}
.mo-panel{display:flex;flex-direction:column;max-height:94dvh}
.mo-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:18px 20px 12px;border-bottom:1px solid #e3e8ef}
.mo-head h2{margin:0;font-size:1.3rem}
.mo-sub{margin:.2rem 0 0;font-size:.82rem;color:#4f5d70}
.mo-x{width:44px;height:44px;border-radius:12px;border:1px solid #d7dee8;background:#fff;color:#1d4580;font-weight:700;font-size:1rem;cursor:pointer}
.mo-body{padding:14px 20px 18px;overflow:auto;display:flex;flex-direction:column;gap:12px}
.mo-alert{border:2px solid #c77700;background:#fff8ec;border-radius:14px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.mo-alert h3{margin:0;font-size:1rem;color:#8a4b00}
.mo-alert ul{margin:0;padding-left:1.1rem;font-size:.88rem}
.mo-alert-acts{display:flex;flex-wrap:wrap;gap:6px}
.mo-alert-acts button{min-height:40px;padding:6px 12px;border-radius:10px;border:1.5px solid #1d4580;background:#fff;color:#1d4580;font:inherit;font-weight:700;font-size:.85rem;cursor:pointer}
.mo-late{margin:0;padding:10px 12px;border-radius:12px;background:#fff8ec;border:1.5px dashed #c77700;color:#8a4b00;font-size:.88rem;font-weight:600}
.mo-msg.pending small::after{content:" · waiting for internet";color:#b45309}
.mo-acc{display:grid;grid-template-columns:1fr 130px;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid #e6ebf2}
.mo-acc .mo-acc-l strong{display:block}.mo-acc .mo-acc-l small{color:#6b7686}
.mo-acc.warn .mo-acc-l strong::before{content:"⚠ ";color:#c77700}
.mo-acc input{min-height:42px;padding:6px 10px;border-radius:10px;border:1px solid #b8c4d6;font:inherit;text-align:right;width:100%;box-sizing:border-box}
.mo-diff{border:1.5px solid #e6ebf2;border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
.mo-diff.on{border-color:#1d4580;background:#f5f8fd}
.mo-diff-top{display:flex;align-items:center;gap:8px;font-weight:700}
.mo-diff-top input{width:20px;height:20px}
.mo-diff .neg{color:#b42318}.mo-diff .pos{color:#166534}
.mo-done{font-size:.82rem;color:#475569;margin:0}
.mo-msg{font-size:.88rem;border-radius:10px;padding:8px 10px;background:#fff}
.mo-msg.shop{background:#e9f2ff;margin-left:2rem}
.mo-msg small{display:block;color:#4f5d70;font-size:.74rem}
.mo-reply{display:flex;gap:8px}
.mo-reply input{flex:1;min-width:0;height:44px;border-radius:10px;border:1px solid #c9d3df;padding:0 10px;font:inherit}
.mo-reply button{height:44px;padding:0 14px;border-radius:10px;border:0;background:#1d4580;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.mo-quick{display:flex;flex-wrap:wrap;gap:8px}
.mo-quick button{height:40px;padding:0 12px;border-radius:999px;border:1px solid #d7dee8;background:#fff;color:#0f1b2d;font:inherit;font-size:.85rem;font-weight:600;cursor:pointer}
.mo-quick button.on{border-color:#1d4580;background:#eef3fb;color:#1d4580;font-weight:700}
.mo-sel{height:52px;border-radius:12px;border:1px solid #c9d3df;padding:0 10px;font:inherit;font-size:1rem;font-weight:700;background:#fff;color:#0f1b2d}
.mo-swap{align-self:center;width:40px;height:40px;border-radius:999px;border:1px solid #d7dee8;background:#fff;color:#1d4580;font-weight:700;cursor:pointer;margin:-6px 0}
.mo-tile{display:flex;flex-direction:column;gap:2px;text-align:left;padding:14px 16px;border-radius:14px;border:2px solid #1d4580;background:#eef3fb;color:#0f1b2d;cursor:pointer;font:inherit}
.mo-tile strong{font-size:1rem}.mo-tile span{font-size:.82rem;color:#4f5d70}
.mo-label{margin:0;font-size:.78rem;font-weight:700;letter-spacing:.05em;color:#4f5d70;text-transform:uppercase}
.mo-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;border-radius:12px;background:#f5f7fa;font-size:.9rem}
.mo-row small{display:block;color:#4f5d70;font-size:.78rem}
.mo-chip{font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:#fff4e5;color:#8a4b00;white-space:nowrap}
.mo-chip.ok{background:#e9f7ef;color:#1f6b3a}.mo-chip.off{background:#fef3f2;color:#b42318}
.mo-link{border:0;background:none;color:#1d4580;font:inherit;font-weight:700;cursor:pointer;padding:6px}
.mo-field{display:flex;flex-direction:column;gap:6px}
.mo-field label,.mo-field>span{font-size:.82rem;font-weight:700;color:#4f5d70}
.mo-input{height:48px;border-radius:12px;border:1px solid #c9d3df;padding:0 12px;font:inherit;font-size:1rem;color:#0f1b2d;box-sizing:border-box}
.mo-amount{height:52px;font-size:1.5rem;font-weight:800;text-align:right}
.mo-scan{display:flex;gap:10px}
.mo-scan button{flex:1;min-height:72px;border-radius:14px;border:2px dashed #9fb3cf;background:#f3f7fc;color:#1d4580;font:inherit;font-weight:700;cursor:pointer}
.mo-pages{width:96px;border-radius:14px;background:#f5f7fa;border:1px solid #d7dee8;display:flex;align-items:center;justify-content:center;font-size:.78rem;color:#4f5d70;text-align:center}
.mo-part{display:flex;gap:8px;align-items:center}
.mo-part select{flex:1;min-width:0;height:48px;border-radius:12px;border:1px solid #c9d3df;padding:0 10px;font:inherit;font-weight:700;background:#fff}
.mo-part input{width:110px;height:48px;box-sizing:border-box;border-radius:12px;border:1px solid #c9d3df;padding:0 10px;font:inherit;font-weight:700;text-align:right}
.mo-part button{width:44px;height:44px;border-radius:12px;border:1px solid #d7dee8;background:#fff;color:#4f5d70;cursor:pointer}
.mo-match{font-size:.88rem;font-weight:700;color:#1f6b3a}.mo-match.bad{color:#b42318}
.mo-kinds{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.mo-kinds button{height:44px;border-radius:12px;border:1px solid #d7dee8;background:#fff;color:#0f1b2d;font:inherit;font-weight:600;cursor:pointer}
.mo-kinds button.on{border:2px solid #1d4580;background:#eef3fb;color:#1d4580;font-weight:700}
.mo-hint{margin:0;font-size:.82rem;color:#4f5d70;background:#f5f7fa;border-radius:10px;padding:8px 10px}
.mo-err{margin:0;color:#b42318;font-weight:600;font-size:.88rem}
.mo-actions{display:flex;gap:10px}
.mo-actions button{height:52px;border-radius:12px;font:inherit;font-size:1rem;font-weight:700;cursor:pointer}
.mo-cancel{flex:1;border:1px solid #d7dee8;background:#fff;color:#1d4580}
.mo-save{flex:2;border:0;background:#1d4580;color:#fff}.mo-save:disabled{opacity:.5;cursor:default}
/* Save / Cancel always in reach (long forms, phone keyboard open). */
.mo-body>.mo-actions{position:sticky;bottom:-18px;margin:0 -20px -18px;padding:10px 20px 14px;background:#fff;border-top:1px solid #e3e8ef;z-index:2}
.mo-kinds button{padding:0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* Phones: the window fills the screen; big touch targets; "What for" in 2 columns. */
@media (max-width:600px){
  .mo-dlg{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;margin:0;border-radius:0}
  .mo-panel{height:100dvh;max-height:100dvh}
  .mo-head{padding:12px 14px 10px}
  .mo-body{padding:12px 14px 18px}
  .mo-body>.mo-actions{margin:0 -14px -18px;padding:10px 14px calc(14px + env(safe-area-inset-bottom))}
  .mo-kinds{grid-template-columns:repeat(2,minmax(0,1fr))}
  .mo-scan button{min-height:64px}
  .mo-part input{width:96px}
}
.mo-pick{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;padding:10px 12px;border-radius:12px;border:1px solid #e3e8ef;background:#fff;color:#0f1b2d;font:inherit;text-align:left;cursor:pointer}
.mo-pick small{display:block;color:#4f5d70;font-size:.78rem}
.mo-pick strong.due{color:#8a4b00}.mo-pick strong.adv{color:#1d4580}
.mo-to{border-radius:12px;background:#eef3fb;border:1px solid #c9d8ee;padding:10px 12px;font-size:.9rem}
.mo-to small{display:block;color:#4f5d70;font-size:.78rem}
.mo-alert-top{display:flex;justify-content:space-between;align-items:center;gap:8px}
.mo-hide{border:1px solid #c77700;background:#fff;color:#8a4b00;border-radius:10px;padding:4px 10px;font:inherit;font-size:.82rem;font-weight:700;cursor:pointer}
.mo-fold{display:flex;justify-content:space-between;align-items:center;width:100%;padding:12px 14px;border-radius:14px;border:1px solid #d5deea;background:#f6f8fb;color:#0f1b2d;font:inherit;cursor:pointer;text-align:left}
.mo-fold small{color:#4f5d70;font-size:.8rem}
.mo-dates{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mo-dates button{border:1px solid #d5deea;background:#fff;border-radius:999px;padding:5px 12px;font:inherit;font-size:.85rem;cursor:pointer;color:#1d4580}
.mo-dates button.on{background:#1d4580;color:#fff;border-color:#1d4580}
.mo-dates input{border:1px solid #d5deea;border-radius:10px;padding:5px 8px;font:inherit;font-size:.85rem}
.mo-due{border:2px solid #c77700;background:#fff8ec;border-radius:14px;padding:10px 12px;font-size:.88rem;color:#8a4b00}`;
const PAY_LABEL = { SUPPLIER: "Supplier payment", SALARY: "Salary", ADVANCE: "Staff advance", BILL: "Bill" };
const BILL_STATUS = { PAID: ["Paid", "ok"], OVERDUE: ["Overdue", "off"], DUE_SOON: ["Due soon", ""], NOT_DUE: ["Not due", "ok"] };
const monthName = (m) => { const [y, mm] = String(m || "").split("-").map(Number); return y ? new Date(y, mm - 1, 1).toLocaleString([], { month: "short", year: "numeric" }) : ""; };
function dueText(b) {
  if (b.status === "PAID") return `Paid ${monthName(b.month)}${b.paid ? ` · #${b.paid.payoutNo}` : ""}`;
  if (b.status === "OVERDUE") return `Overdue since ${b.dueDate}`;
  if (b.daysLeft === 0) return "Due today";
  return `Due ${b.dueDate}${b.daysLeft <= 3 ? ` · in ${b.daysLeft} day${b.daysLeft === 1 ? "" : "s"}` : ""}`;
}

const newSubmission = () => `qpo${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function dialog() {
  if (!document.getElementById("mo-css")) {
    const s = document.createElement("style");
    s.id = "mo-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  let d = document.getElementById("mo-dialog");
  if (!d) {
    d = el("dialog", "mo-dlg");
    d.id = "mo-dialog";
    d.setAttribute("aria-labelledby", "mo-title");
    document.body.append(d);
  }
  return d;
}

function header(panel, title, sub, onClose) {
  const head = el("div", "mo-head");
  const left = el("div", "");
  const h = el("h2", "", title);
  h.id = "mo-title";
  left.append(h, el("p", "mo-sub", sub));
  const x = el("button", "mo-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", onClose);
  head.append(left, x);
  panel.append(head);
}

/** Money menu (Admin). opts: { api, money } — money = the sales screen's formatter (decimals, label, format, parse). */
export async function openMoney(opts) {
  const { api, money } = opts;
  const dlg = dialog();
  const fmt = (c) => money.format(c);
  let showHidden = false;
  // Payouts list in the Money window: closed until tapped; dates Today / Yesterday / from–to.
  const listState = { open: false, mode: "today", from: "", to: "" };
  // Adding a missing pay out / transfer into a shift the office asked about: { shiftId, businessDate }.
  let late = null;
  const lateBanner = (body) => {
    if (late) body.append(el("p", "mo-late", `➕ Adding to the shift of ${late.businessDate} — marked "added later". The office is told.`));
  };
  async function showMenu() {
    late = null;
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, "Transactions", "Pay outs · transfers · counts — works offline", () => dlg.close());
    const body = el("div", "mo-body");
    panel.append(body);
    // Questions from the office about a money count (answer here).
    const alertsRes = await api("/v1/count-alerts").catch(() => null);
    const allAlerts = alertsRes?.ok ? alertsRes.json?.alerts || [] : [];
    const hiddenAlerts = allAlerts.filter((a) => a.hidden);
    for (const a of allAlerts) {
      if (a.hidden && !showHidden) continue;
      const box = el("section", "mo-alert");
      box.setAttribute("aria-label", `Office question about shift ${a.businessDate}`);
      const top = el("div", "mo-alert-top");
      top.append(el("h3", "", `⚠ Office · money count ${a.businessDate}`));
      if (!a.hidden) {
        const hide = el("button", "mo-hide", "Hide");
        hide.type = "button";
        hide.title = "Hide on this POS. It shows again when the office writes.";
        hide.addEventListener("click", async () => {
          hide.disabled = true;
          const r = await api(`/v1/count-alerts/${encodeURIComponent(a.shiftId)}/hide`, { method: "POST", body: "{}" });
          if (!r.ok) { hide.disabled = false; window.alert(r.json?.error || "Not hidden."); return; }
          opts.onAlertsChanged?.();
          await showMenu();
        });
        top.append(hide);
      }
      box.append(top);
      if (a.lines.length) {
        const ul = el("ul", "");
        for (const l of a.lines) ul.append(el("li", "", l));
        box.append(ul);
      }
      for (const t of a.thread) {
        const msgBox = el("div", `mo-msg${t.from === "SHOP" ? " shop" : ""}${t.pending ? " pending" : ""}`);
        msgBox.append(el("small", "", `${t.from === "SHOP" ? t.byName || "Shop" : `Office${t.byName && t.byName !== "Office" ? ` · ${t.byName}` : ""}`}${t.at ? ` · ${new Date(t.at).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`),
          el("span", "", t.text));
        box.append(msgBox);
      }
      // Fix it here: correct the count, add a missing entry, or accept the difference with a reason.
      const acts = el("div", "mo-alert-acts");
      const act = (label, fn) => { const b = el("button", "", label); b.type = "button"; b.addEventListener("click", fn); acts.append(b); };
      act("✏ Correct the count", () => void showCorrect(a));
      act("➕ Missing pay out / transfer", () => void showLateMenu(a));
      act("✔ Accept difference", () => void showAccept(a));
      box.append(acts);
      const reply = el("div", "mo-reply");
      const inp = el("input");
      inp.placeholder = "Answer the office…";
      inp.maxLength = 500;
      inp.setAttribute("aria-label", `Answer about shift ${a.businessDate}`);
      const send = el("button", "", "Send");
      send.type = "button";
      const err = el("p", "mo-err", "");
      err.hidden = true;
      send.addEventListener("click", async () => {
        if (!inp.value.trim()) return;
        send.disabled = true;
        const r = await api(`/v1/count-alerts/${encodeURIComponent(a.shiftId)}/reply`, { method: "POST", body: JSON.stringify({ text: inp.value }) });
        if (!r.ok) { err.textContent = r.json?.error || "Not sent. Try again."; err.hidden = false; send.disabled = false; return; }
        opts.onAlertsChanged?.();
        await showMenu();
      });
      reply.append(inp, send);
      box.append(reply, err);
      body.append(box);
    }
    if (hiddenAlerts.length && !showHidden) {
      const again = el("button", "mo-link", `${hiddenAlerts.length} office alert${hiddenAlerts.length === 1 ? "" : "s"} hidden · show`);
      again.type = "button";
      again.style.alignSelf = "flex-start";
      again.addEventListener("click", () => { showHidden = true; void showMenu(); });
      body.append(again);
    }
    // Fixed bills due within 3 days or overdue (not paid this month).
    const dueRes = await api("/v1/fixed-bills/due").catch(() => null);
    const dueBills = dueRes?.ok ? dueRes.json?.bills || [] : [];
    if (dueBills.length) {
      const box = el("div", "mo-due");
      box.append(el("strong", "", `⏰ ${dueBills.length === 1 ? "A bill is" : `${dueBills.length} bills are`} due`));
      for (const b of dueBills) box.append(el("div", "", `${b.name} · ${fmt(b.amountCents)} · ${dueText(b)}`));
      body.append(box);
    }
    // Most used first: Quick payout (cash for a delivery), then dues / salaries / fixed bills.
    const tile = el("button", "mo-tile");
    tile.type = "button";
    tile.append(el("strong", "", "⚡ Quick payout"), el("span", "", "Paid now: bill photo + amount. The office completes the details."));
    tile.addEventListener("click", () => void showQuick());
    body.append(tile);
    const payTile = el("button", "mo-tile");
    payTile.type = "button";
    payTile.append(el("strong", "", "🧾 Pay out"), el("span", "", "Supplier dues, staff salary or advance, fixed bills (rent, electricity)."));
    payTile.addEventListener("click", () => void showPayOut());
    body.append(payTile);
    const trTile = el("button", "mo-tile");
    trTile.type = "button";
    trTile.append(el("strong", "", "🔁 Transfer"), el("span", "", "Move money: drawer, locker, petty cash, bank."));
    trTile.addEventListener("click", () => void showTransfer());
    body.append(trTile);
    if (opts.countMoney) {
      const count = el("button", "mo-tile");
      count.type = "button";
      count.append(el("strong", "", "🔢 Closing count"), el("span", "", "Count each account now (it is also asked when the shift closes)."));
      count.addEventListener("click", async () => {
        dlg.close();
        const saved = await opts.countMoney("CLOSE", "Save count");
        if (saved) window.alert("Closing count saved.");
      });
      body.append(count);
      // Opening amounts of the open shift: check / correct them any time (Admin).
      const opening = el("button", "mo-tile");
      opening.type = "button";
      const openSub = el("span", "", "Check the amounts the shift started with.");
      opening.append(el("strong", "", "🌅 Opening amounts"), openSub);
      opening.addEventListener("click", async () => {
        dlg.close();
        const saved = await opts.countMoney("OPEN", "Confirm opening");
        if (saved) window.alert("Opening amounts saved.");
      });
      body.append(opening);
      void api("/v1/shift-counts/form?kind=OPEN").then((r) => {
        if (!r?.ok) { openSub.textContent = r?.json?.error || "Open a shift first."; return; }
        const sv = r.json?.saved;
        openSub.textContent = sv && sv.source === "ADMIN"
          ? `Checked${sv.countedBy ? ` by ${sv.countedBy}` : ""}. Tap to change.`
          : `⚠ Not checked yet — ${r.json?.lastCloseDate ? `filled from the close of ${r.json.lastCloseDate}` : "no earlier close"}.`;
        if (!(sv && sv.source === "ADMIN")) openSub.style.color = "#8a4b00";
      }).catch(() => {});
    }
    const fold = el("button", "mo-fold");
    fold.type = "button";
    fold.setAttribute("aria-expanded", String(listState.open));
    const foldText = el("span", "");
    foldText.append(el("strong", "", "Payouts"), el("small", "", " · loading…"));
    fold.append(foldText, el("span", "", listState.open ? "▲" : "▼"));
    body.append(fold);
    const panelBox = el("div", "");
    // Closed until tapped (style, not the hidden attribute: display:flex would show it anyway).
    panelBox.style.cssText = `display:${listState.open ? "flex" : "none"};flex-direction:column;gap:8px`;
    body.append(panelBox);
    fold.addEventListener("click", () => { listState.open = !listState.open; void showMenu(); });
    if (!dlg.open) dlg.showModal();
    // Business date of the open shift = "today".
    const shiftRes = await api("/v1/business-shift").catch(() => null);
    const today = shiftRes?.json?.active?.businessDate || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
    const shiftDay = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const yesterday = shiftDay(today, -1);
    if (!listState.from) { listState.from = shiftDay(today, -6); listState.to = today; }
    const range = listState.mode === "today" ? [today, today] : listState.mode === "yesterday" ? [yesterday, yesterday]
      : [listState.from <= listState.to ? listState.from : listState.to, listState.from <= listState.to ? listState.to : listState.from];
    const dates = el("div", "mo-dates");
    for (const [m, label] of [["today", "Today"], ["yesterday", "Yesterday"], ["range", "Pick dates"]]) {
      const b = el("button", listState.mode === m ? "on" : "", label);
      b.type = "button";
      b.addEventListener("click", () => { listState.mode = m; void showMenu(); });
      dates.append(b);
    }
    if (listState.mode === "range") {
      const f = el("input");
      f.type = "date";
      f.value = listState.from;
      f.max = today;
      f.setAttribute("aria-label", "From date");
      const t = el("input");
      t.type = "date";
      t.value = listState.to;
      t.max = today;
      t.setAttribute("aria-label", "To date");
      f.addEventListener("change", () => { listState.from = f.value || listState.from; void showMenu(); });
      t.addEventListener("change", () => { listState.to = t.value || listState.to; void showMenu(); });
      dates.append(f, el("span", "", "–"), t);
    }
    panelBox.append(dates);
    const list = el("div", "");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    list.append(el("p", "mo-sub", "Loading…"));
    panelBox.append(list);
    const res = await api(`/v1/payouts?from=${range[0]}&to=${range[1]}`);
    list.replaceChildren();
    const rows = res.ok ? res.json?.payouts || [] : [];
    const active = rows.filter((p) => p.status === "ACTIVE");
    const label = listState.mode === "today" ? "today" : listState.mode === "yesterday" ? "yesterday" : range[0] === range[1] ? range[0] : `${range[0]} – ${range[1]}`;
    foldText.replaceChildren(el("strong", "", "Payouts"), el("small", "", ` · ${active.length} ${label} · ${fmt(active.reduce((n, p) => n + p.totalCents, 0))}`));
    if (!res.ok) list.append(el("p", "mo-err", res.json?.error || "Could not load payouts."));
    else if (!rows.length) list.append(el("p", "mo-sub", "No payouts on these dates."));
    for (const p of rows.slice(0, 200)) {
      const row = el("div", "mo-row");
      const left = el("div", "");
      const where = p.parts.map((x) => (x.account === "CASH" ? "Drawer cash" : x.account === "PETTY" ? "Petty cash" : x.bankName || "Bank")).join(" + ");
      const who = p.partyName || p.payTo?.name || "";
      left.append(el("strong", "", `#${p.payoutNo} · ${p.payType ? PAY_LABEL[p.payType] : KIND_LABEL[p.kind] || p.kind}${who ? ` · ${who}` : ""}${p.payMonth ? ` · ${monthName(p.payMonth)}` : ""}`));
      left.append(el("small", "", `${p.businessDate} · ${where}${p.note ? ` · ${p.note}` : ""}`));
      const right = el("div", "");
      right.style.cssText = "display:flex;flex-direction:column;align-items:flex-end;gap:4px";
      const amt = el("strong", "", fmt(p.totalCents));
      if (p.status === "CANCELLED") amt.style.textDecoration = "line-through";
      const chip = p.status === "CANCELLED"
        ? el("span", "mo-chip off", "Cancelled")
        : p.detailsStatus === "COMPLETE" ? el("span", "mo-chip ok", "Complete") : el("span", "mo-chip", "Needs details");
      right.append(amt, chip);
      if (p.editable) {
        const edit = el("button", "mo-link", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => void showQuick(null, p));
        right.append(edit);
      }
      if (p.status === "ACTIVE") {
        const cancel = el("button", "mo-link", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", async () => {
          const reason = window.prompt(`Cancel payout #${p.payoutNo} (${fmt(p.totalCents)})? Write the reason:`);
          if (reason == null) return;
          const r = await api(`/v1/payouts/${encodeURIComponent(p.payoutId)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
          if (!r.ok) { window.alert(r.json?.error || "Not cancelled."); return; }
          await showMenu();
        });
        right.append(cancel);
      }
      row.append(left, right);
      list.append(row);
    }
  }

  // ---- Transfer between the shop's own accounts ----
  // Any account to any other (Locker ↔ Bank / Petty go to the office as two steps through the drawer).
  async function showTransfer() {
    // All active banks, operational and reserve (from and to). The plain list has only operational banks.
    let bankRes = await api("/v1/bank-accounts?manage=1");
    if (!bankRes.ok) bankRes = await api("/v1/bank-accounts");
    const banks = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.isActive);
    const accounts = [["DRAWER|", "Drawer cash", "Cash"], ["LOCKER|", "Locker", "Cash"], ["PETTY|", "Petty cash", "Cash"],
      ...banks.map((b) => [`BANK|${b.accountId}`, b.displayName, b.accountType === "RESERVE" ? "Bank · Reserve" : "Bank · Operational"])];
    const labelOf = (v) => accounts.find((a) => a[0] === v)?.[1] || "";
    const opBank = banks.find((b) => b.accountType === "OPERATIONAL");
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, "Transfer", "Move money between the shop's own accounts", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    lateBanner(body);
    const submissionId = newSubmission();
    const mkSelect = (id, label, value) => {
      const f = el("div", "mo-field");
      const lab = el("label", "", label);
      lab.htmlFor = id;
      const sel = el("select", "mo-sel");
      sel.id = id;
      const groups = new Map();
      for (const [v, text, g] of accounts) {
        if (!groups.has(g)) { const og = el("optgroup"); og.label = g; groups.set(g, og); sel.append(og); }
        groups.get(g).append(new Option(text, v));
      }
      sel.value = value;
      f.append(lab, sel);
      return { f, sel };
    };
    const from = mkSelect("tr-from", "From", "DRAWER|");
    const to = mkSelect("tr-to", "To", opBank ? `BANK|${opBank.accountId}` : "LOCKER|");
    const swap = el("button", "mo-swap", "⇅");
    swap.type = "button";
    swap.setAttribute("aria-label", "Swap from and to");
    swap.addEventListener("click", () => { const v = from.sel.value; from.sel.value = to.sel.value; to.sel.value = v; paint(); });
    const amtField = el("div", "mo-field");
    const amtLab = el("label", "", "Amount");
    amtLab.htmlFor = "tr-amount";
    const amount = el("input", "mo-input mo-amount");
    amount.id = "tr-amount";
    amount.inputMode = "decimal";
    amount.autocomplete = "off";
    amount.placeholder = (0).toFixed(money.decimals);
    amtField.append(amtLab, amount);
    const scan = el("div", "mo-scan");
    const scanBtn = el("button", "", "📷 Deposit slip (optional)");
    scanBtn.type = "button";
    const pagesBox = el("div", "mo-pages", "No photo");
    const file = el("input");
    file.type = "file";
    file.accept = "image/*,application/pdf";
    file.setAttribute("capture", "environment");
    file.hidden = true;
    scanBtn.addEventListener("click", () => file.click());
    scan.append(scanBtn, pagesBox, file);
    // Thumbnails · tap to crop / rotate / retake / filter · compressed (shared photoPages.js).
    const thumbs = el("div", "");
    const picker = photoPicker({ inputs: [file], box: thumbs, onChange: (pg) => {
      pagesBox.textContent = pg.length ? `${pg.length} page${pg.length === 1 ? "" : "s"} · ${kb(pg.reduce((a, x) => a + x.out.size, 0))}` : "No photo";
    } });
    const noteField = el("div", "mo-field");
    const noteLab = el("label", "", "Note (optional)");
    noteLab.htmlFor = "tr-note";
    const note = el("input", "mo-input");
    note.id = "tr-note";
    note.maxLength = 200;
    noteField.append(noteLab, note);
    const hint = el("p", "mo-hint", "");
    const err = el("p", "mo-err", "");
    err.hidden = true;
    const actions = el("div", "mo-actions");
    const cancel = el("button", "mo-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => void showMenu());
    const save = el("button", "mo-save", "Save");
    save.type = "button";
    actions.append(cancel, save);
    body.append(from.f, swap, to.f, amtField, scan, thumbs, noteField, hint, err, actions);
    const listLabel = el("p", "mo-label", "Recent transfers");
    const list = el("div", "");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    body.append(listLabel, list);

    const cents = () => { const t = String(amount.value || "").trim(); if (!t) return NaN; try { return money.parse(t); } catch { return NaN; } };
    function paint() {
      const same = from.sel.value === to.sel.value;
      const allowed = !same;
      const c = cents();
      if (same) hint.textContent = "From and To must be different.";
      else hint.textContent = Number.isFinite(c) && c > 0
        ? `${labelOf(from.sel.value)} − ${fmt(c)} → ${labelOf(to.sel.value)} + ${fmt(c)}`
        : `${labelOf(from.sel.value)} → ${labelOf(to.sel.value)}`;
      const ok = allowed && Number.isFinite(c) && c > 0;
      save.disabled = !ok;
      save.textContent = ok ? `Save · ${fmt(c)}` : "Save";
    }
    from.sel.addEventListener("change", paint);
    to.sel.addEventListener("change", paint);
    amount.addEventListener("input", paint);
    paint();
    save.addEventListener("click", async () => {
      save.disabled = true;
      err.hidden = true;
      const side = (v) => { const [account, bankAccountId] = v.split("|"); return { account, ...(bankAccountId ? { bankAccountId } : {}) }; };
      let pages;
      try { pages = await picker.upload(); } catch (e) { err.textContent = e?.message || "Could not read the photo."; err.hidden = false; paint(); return; }
      const r = await api("/v1/transfers", { method: "POST", body: JSON.stringify({ submissionId, from: side(from.sel.value), to: side(to.sel.value), amountCents: cents(), note: note.value, pages,
        ...(late ? { forShiftId: late.shiftId } : {}) }) });
      if (!r.ok) { err.textContent = r.json?.error || "Not saved. Try again."; err.hidden = false; paint(); return; }
      await showMenu();
    });

    const lr = await api("/v1/transfers");
    const rows = lr.ok ? lr.json?.transfers || [] : [];
    if (!rows.length) list.append(el("p", "mo-sub", "No transfers yet."));
    for (const t of rows.slice(0, 20)) {
      const row = el("div", "mo-row");
      const left = el("div", "");
      left.append(el("strong", "", `#${t.transferNo} · ${t.from.label} → ${t.to.label}`),
        el("small", "", `${t.businessDate}${t.createdByName ? ` · ${t.createdByName}` : ""}${t.note ? ` · ${t.note}` : ""}`));
      const right = el("div", "");
      right.style.cssText = "display:flex;flex-direction:column;align-items:flex-end;gap:4px";
      const amt = el("strong", "", fmt(t.amountCents));
      if (t.status === "CANCELLED") amt.style.textDecoration = "line-through";
      right.append(amt, t.status === "CANCELLED" ? el("span", "mo-chip off", "Cancelled")
        : t.officePosted ? el("span", "mo-chip ok", "Posted") : el("span", "mo-chip", "Waiting for office"));
      if (t.status === "ACTIVE" && !t.officePosted) {
        const c = el("button", "mo-link", "Cancel");
        c.type = "button";
        c.addEventListener("click", async () => {
          const reason = window.prompt(`Cancel transfer #${t.transferNo} (${fmt(t.amountCents)})? Write the reason:`);
          if (reason == null) return;
          const rr = await api(`/v1/transfers/${encodeURIComponent(t.transferId)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
          if (!rr.ok) { window.alert(rr.json?.error || "Not cancelled."); return; }
          await showTransfer();
        });
        right.append(c);
      }
      row.append(left, right);
      list.append(row);
    }
    amount.focus();
  }

  // ---- Office question about a money count: fix it at the shop ----
  const officeLines = (body, a) => {
    if (!a.lines?.length) return;
    const box = el("div", "mo-alert");
    box.append(el("h3", "", `⚠ Office · money count ${a.businessDate}`));
    const ul = el("ul", "");
    for (const l of a.lines) ul.append(el("li", "", l));
    box.append(ul);
    body.append(box);
  };
  const loadReview = async (body, a) => {
    body.append(el("p", "mo-sub", "Loading…"));
    const r = await api(`/v1/count-alerts/${encodeURIComponent(a.shiftId)}/review`);
    body.lastChild.remove();
    if (!r.ok) { body.append(el("p", "mo-err", r.json?.error || "Could not open this count.")); return null; }
    return r.json;
  };
  const signed = (c) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${fmt(Math.abs(c))}`;

  /** Missing pay out / transfer: the normal windows, saved into that shift. */
  function showLateMenu(a) {
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, `Missing entry · ${a.businessDate}`, "Something paid or moved that day but not entered", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    officeLines(body, a);
    late = { shiftId: a.shiftId, businessDate: a.businessDate };
    lateBanner(body);
    const tile = (icon, title, sub, fn) => {
      const t = el("button", "mo-tile");
      t.type = "button";
      t.append(el("strong", "", `${icon} ${title}`), el("span", "", sub));
      t.addEventListener("click", fn);
      body.append(t);
    };
    tile("⚡", "Quick payout", "Cash paid for a purchase or delivery that day.", () => void showQuick());
    tile("🧾", "Pay out", "Supplier due, salary or advance, fixed bill paid that day.", () => void showPayOut());
    tile("🔁", "Transfer", "Money moved that day: drawer, locker, petty cash, bank.", () => void showTransfer());
  }

  /** Correct the closing count of that shift (old amounts kept, reason needed). */
  async function showCorrect(a) {
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, `Correct the count · ${a.businessDate}`, "The old amounts are kept in history.", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    officeLines(body, a);
    const f = await loadReview(body, a);
    if (!f) return;
    if (!f.hasCount) { body.append(el("p", "mo-err", "This shift has no closing count.")); return; }
    const toMoney = (c) => (Number(c) / 10 ** money.decimals).toFixed(money.decimals);
    const inputs = [];
    for (const acc of f.accounts) {
      const row = el("div", `mo-acc${acc.diffCents ? " warn" : ""}`);
      const left = el("div", "mo-acc-l");
      left.append(el("strong", "", acc.label),
        el("small", "", `Counted ${fmt(acc.countedCents)}${acc.worked ? " · worked out, not counted" : ""}${acc.diffCents ? ` · office difference ${signed(acc.diffCents)}` : ""}`));
      const inp = el("input");
      inp.inputMode = "decimal";
      inp.value = toMoney(acc.countedCents);
      inp.setAttribute("aria-label", `${acc.label} amount`);
      row.append(left, inp);
      body.append(row);
      inputs.push({ acc, inp });
    }
    const rf = el("div", "mo-field");
    const lab = el("label", "", "Reason for the change");
    lab.htmlFor = "mo-cr-reason";
    const reason = el("input", "mo-input");
    reason.id = "mo-cr-reason";
    reason.maxLength = 300;
    reason.placeholder = "e.g. Counted again, money was in the locker bag";
    rf.append(lab, reason);
    body.append(rf);
    if (f.corrections.length) {
      body.append(el("p", "mo-done", `Changed before: ${f.corrections.map((c) => `${c.by || "Admin"} · ${c.reason}`).join(" · ")}`));
    }
    const err = el("p", "mo-err", "");
    err.hidden = true;
    const actions = el("div", "mo-actions");
    const cancel = el("button", "mo-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => void showMenu());
    const save = el("button", "mo-save", "Save correction");
    save.type = "button";
    actions.append(cancel, save);
    body.append(err, actions);
    save.addEventListener("click", async () => {
      err.hidden = true;
      const lines = [];
      for (const { acc, inp } of inputs) {
        let c;
        try { c = money.parse(String(inp.value || "").trim() || "0"); } catch { c = NaN; }
        if (!Number.isInteger(c) || c < 0) { err.textContent = `Check the amount of ${acc.label}.`; err.hidden = false; inp.focus(); return; }
        lines.push({ key: acc.key, cents: c });
      }
      if (!lines.some((l, i) => l.cents !== inputs[i].acc.countedCents)) { err.textContent = "Nothing changed."; err.hidden = false; return; }
      if (reason.value.trim().length < 3) { err.textContent = "Write the reason for the change."; err.hidden = false; reason.focus(); return; }
      save.disabled = true;
      save.textContent = "Saving…";
      const r = await api(`/v1/count-alerts/${encodeURIComponent(a.shiftId)}/correct`, { method: "POST", body: JSON.stringify({ lines, reason: reason.value }) });
      if (!r.ok) { err.textContent = r.json?.error || "Not saved. Try again."; err.hidden = false; save.disabled = false; save.textContent = "Save correction"; return; }
      opts.onAlertsChanged?.();
      await showMenu();
    });
  }

  /** Accept the difference of an account: type + reason; then counted = expected for that account. */
  async function showAccept(a) {
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, `Accept difference · ${a.businessDate}`, "The office is told the type and reason.", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    officeLines(body, a);
    const f = await loadReview(body, a);
    if (!f) return;
    for (const d of f.accepted) body.append(el("p", "mo-done", `✓ Accepted: ${d.label} ${signed(d.cents)} · ${d.typeLabel} · ${d.reason}`));
    const open = f.accounts.filter((x) => x.diffCents);
    if (!open.length) {
      body.append(el("p", "mo-sub", "No difference left on this count."));
      return;
    }
    body.append(el("p", "mo-hint", "First add any missing pay out or transfer, or correct the count. Accept only what is really missing, lost or extra."));
    const picks = [];
    for (const acc of open) {
      const box = el("div", "mo-diff");
      const top = el("label", "mo-diff-top");
      const cb = el("input");
      cb.type = "checkbox";
      const amt = el("span", acc.diffCents < 0 ? "neg" : "pos", `${signed(acc.diffCents)} ${acc.diffCents < 0 ? "short" : "extra"}`);
      top.append(cb, el("span", "", acc.label), amt);
      const type = el("select", "mo-sel");
      type.setAttribute("aria-label", `Type for ${acc.label}`);
      type.append(new Option("Choose type…", ""));
      for (const t of f.types) type.append(new Option(t.label, t.key));
      if (acc.diffCents > 0) type.value = "EXTRA";
      const reason = el("input", "mo-input");
      reason.maxLength = 300;
      reason.placeholder = "Reason (what happened)";
      reason.setAttribute("aria-label", `Reason for ${acc.label}`);
      const sync = () => { box.classList.toggle("on", cb.checked); type.hidden = reason.hidden = !cb.checked; };
      cb.addEventListener("change", sync);
      sync();
      box.append(top, type, reason);
      body.append(box);
      picks.push({ acc, cb, type, reason });
    }
    if (open.length === 1) { picks[0].cb.checked = true; picks[0].cb.dispatchEvent(new Event("change")); }
    const err = el("p", "mo-err", "");
    err.hidden = true;
    const actions = el("div", "mo-actions");
    const cancel = el("button", "mo-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => void showMenu());
    const save = el("button", "mo-save", "Accept difference");
    save.type = "button";
    actions.append(cancel, save);
    body.append(err, actions);
    save.addEventListener("click", async () => {
      err.hidden = true;
      const chosen = picks.filter((p) => p.cb.checked);
      if (!chosen.length) { err.textContent = "Tick the account to accept."; err.hidden = false; return; }
      for (const p of chosen) {
        if (!p.type.value) { err.textContent = `Choose the type for ${p.acc.label}.`; err.hidden = false; p.type.focus(); return; }
        if (p.reason.value.trim().length < 3) { err.textContent = `Write the reason for ${p.acc.label}.`; err.hidden = false; p.reason.focus(); return; }
      }
      const total = chosen.reduce((n, p) => n + p.acc.diffCents, 0);
      if (!window.confirm(`Accept ${signed(total)} as ${chosen.map((p) => p.acc.label).join(", ")}? The office is told.`)) return;
      save.disabled = true;
      save.textContent = "Saving…";
      const r = await api(`/v1/count-alerts/${encodeURIComponent(a.shiftId)}/accept`, { method: "POST",
        body: JSON.stringify({ items: chosen.map((p) => ({ key: p.acc.key, type: p.type.value, reason: p.reason.value })) }) });
      if (!r.ok) { err.textContent = r.json?.error || "Not saved. Try again."; err.hidden = false; save.disabled = false; save.textContent = "Accept difference"; return; }
      opts.onAlertsChanged?.();
      await showMenu();
    });
  }

  /**
   * Payment form. preset (Pay out): { payType, party: {id, code, name, balanceCents}, bill, back }
   * — who it is paid to is fixed; without preset it is a Quick payout.
   */
  async function showQuick(preset = null, editing = null) {
    const bankRes = await api("/v1/bank-accounts");
    const banks = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
    const options = [["CASH|", "Drawer cash", "Cash"], ["PETTY|", "Petty cash", "Cash"],
      ...banks.map((b) => [`BANK|${b.accountId}`, b.displayName, "Bank · Operational"])];
    const back = () => void (preset ? showPayOut(preset.tab) : showMenu());
    // Quick payout: suppliers / staff from the office's list (Purchase needs a supplier, Salary needs staff).
    const quickMode = !preset && !editing;
    const duesRes = quickMode ? await api("/v1/pay-out").catch(() => null) : null;
    const dues = duesRes?.ok ? duesRes.json?.dues || { suppliers: [], staff: [] } : { suppliers: [], staff: [] };
    const toMoney = (c) => (Number(c) / 10 ** money.decimals).toFixed(money.decimals);
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    let payType = preset?.payType || "";
    const title = editing ? `Edit payout #${editing.payoutNo}` : !preset ? "Quick payout"
      : preset.payType === "BILL" ? `Pay bill · ${preset.bill.name}`
        : preset.payType === "SUPPLIER" ? "Pay supplier" : "Pay staff";
    header(panel, title, preset ? "Money paid now, from one or more accounts." : "Money paid now, from one or more accounts.", back);
    const body = el("div", "mo-body");
    panel.append(body);
    if (!editing) lateBanner(body);
    const submissionId = newSubmission();
    let kind = "PURCHASE";
    let payMonth = "";
    let newName = null;
    // Editing: who it was paid to stays; what for, amount, accounts, note, bill no., month can change.
    if (editing) {
      kind = editing.kind;
      payType = editing.payType || "";
      payMonth = editing.payMonth || "";
      if (editing.payTo) {
        const to = el("div", "mo-to");
        to.append(el("strong", "", `${PAY_LABEL[payType] || ""} · ${editing.payTo.name}${editing.payTo.code ? ` · ${editing.payTo.code}` : ""}`),
          el("small", "", "To change who it was paid to, cancel this payout and pay again."));
        body.append(to);
      }
      if (payType === "SALARY" || (!payType && editing.kind === "SALARY")) {
        const f = el("div", "mo-field");
        const lab = el("label", "", "Salary for");
        lab.htmlFor = "mo-month";
        const sel = el("select", "mo-sel");
        sel.id = "mo-month";
        const now = new Date();
        const months = [];
        for (let i = 0; i < 3; i += 1) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
        }
        if (payMonth && !months.includes(payMonth)) months.push(payMonth);
        for (const v of months) sel.append(new Option(monthName(v), v));
        sel.value = payMonth || months[1];
        payMonth = sel.value;
        sel.addEventListener("change", () => { payMonth = sel.value; });
        f.append(lab, sel);
        body.append(f);
      }
    }

    // Pay out: who it is paid to (and salary / advance, month).
    if (preset) {
      const to = el("div", "mo-to");
      if (preset.payType === "BILL") {
        const b = preset.bill;
        to.append(el("strong", "", b.name), el("small", "", `Usual ${fmt(b.amountCents)} · ${dueText(b)}${b.partyName ? ` · to ${b.partyName}` : ""}`));
        payMonth = b.month;
      } else if (preset.newSupplier) {
        const lab = el("label", "", "Supplier name (not on the office's list)");
        lab.htmlFor = "mo-newsup";
        lab.style.cssText = "display:block;font-weight:700;margin-bottom:6px";
        newName = el("input", "mo-input");
        newName.id = "mo-newsup";
        newName.maxLength = 120;
        newName.placeholder = "Name only";
        newName.style.width = "100%";
        newName.addEventListener("input", () => paint());
        to.append(lab, newName, el("small", "", "The office adds this supplier to Parties when it posts the payment."));
      } else {
        const p = preset.party;
        to.append(el("strong", "", `${p.name}${p.code ? ` · ${p.code}` : ""}`));
        const bal = Number(p.balanceCents || 0);
        to.append(el("small", "", preset.payType === "SUPPLIER"
          ? `Due ${fmt(Math.max(0, bal))} as of the office's last check${preset.asOf ? ` (${preset.asOf})` : ""}`
          : bal < 0 ? `Advance taken ${fmt(-bal)} (as of ${preset.asOf || "the office's last check"})`
            : bal > 0 ? `Salary due ${fmt(bal)} (as of ${preset.asOf || "the office's last check"})` : "No advance or salary due on the office's list"));
      }
      body.append(to);
      if (preset.payType !== "SUPPLIER" && preset.payType !== "BILL") {
        const typeField = el("div", "mo-field");
        typeField.append(el("span", "", "Paying"));
        const types = el("div", "mo-kinds");
        types.style.gridTemplateColumns = "repeat(2,minmax(0,1fr))";
        const monthBox = el("div", "mo-field");
        const monthLab = el("label", "", "Salary for");
        monthLab.htmlFor = "mo-month";
        const monthSel = el("select", "mo-sel");
        monthSel.id = "mo-month";
        const now = new Date();
        for (let i = 0; i < 3; i += 1) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
          monthSel.append(new Option(monthName(v), v));
        }
        monthSel.value = (() => { const d = new Date(now.getFullYear(), now.getMonth() - 1, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; })();
        monthSel.addEventListener("change", () => { payMonth = monthSel.value; });
        monthBox.append(monthLab, monthSel);
        for (const [t, label] of [["SALARY", "Salary"], ["ADVANCE", "Advance"]]) {
          const b = el("button", t === payType ? "on" : "", label);
          b.type = "button";
          b.addEventListener("click", () => {
            payType = t;
            types.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
            monthBox.hidden = t !== "SALARY";
            payMonth = t === "SALARY" ? monthSel.value : "";
          });
          types.append(b);
        }
        typeField.append(types);
        body.append(typeField, monthBox);
        monthBox.hidden = payType !== "SALARY";
        payMonth = payType === "SALARY" ? monthSel.value : "";
      }
    }

    // Photo
    const scan = el("div", "mo-scan");
    const scanBtn = el("button", "", preset ? "📷 Bill or slip (optional)" : "📷 Scan bill");
    const scanLabel = () => { if (quickMode) scanBtn.textContent = kind === "PURCHASE" ? "📷 Bill photo or PDF (needed)" : "📷 Bill (optional)"; };
    scanBtn.type = "button";
    const pagesBox = el("div", "mo-pages", "No photo");
    const file = el("input");
    file.type = "file";
    file.accept = "image/*,application/pdf";
    file.setAttribute("capture", "environment");
    file.hidden = true;
    scanBtn.addEventListener("click", () => file.click());
    scan.append(scanBtn, pagesBox, file);
    // Thumbnails · tap to crop / rotate / retake / filter · compressed (shared photoPages.js).
    const thumbs = el("div", "");
    let pickerReady = false;
    const picker = photoPicker({ inputs: [file], box: thumbs, onChange: (pg) => {
      pagesBox.textContent = pg.length ? `${pg.length} page${pg.length === 1 ? "" : "s"} · ${kb(pg.reduce((a, x) => a + x.out.size, 0))}` : "No photo";
      if (pickerReady) paint();
    } });
    pickerReady = true;
    if (editing?.docId) body.append(el("p", "mo-hint", "📷 The bill photo was already sent to the office."));
    else body.append(scan, thumbs);

    // Amount
    const amtField = el("div", "mo-field");
    const amtLabel = el("label", "", "Amount");
    amtLabel.htmlFor = "mo-amount";
    const amount = el("input", "mo-input mo-amount");
    amount.id = "mo-amount";
    amount.inputMode = "decimal";
    amount.autocomplete = "off";
    amount.placeholder = (0).toFixed(money.decimals);
    amtField.append(amtLabel, amount);
    body.append(amtField);
    if (preset?.payType === "SUPPLIER" && Number(preset.party?.balanceCents) > 0) {
      const full = el("button", "mo-link", `Pay the full due · ${fmt(preset.party.balanceCents)}`);
      full.type = "button";
      full.style.alignSelf = "flex-start";
      full.addEventListener("click", () => { amount.value = (preset.party.balanceCents / 10 ** money.decimals).toFixed(money.decimals); paint(); });
      amtField.append(full);
    }
    if (preset?.payType === "BILL") amount.value = (preset.bill.amountCents / 10 ** money.decimals).toFixed(money.decimals);

    // Paid from (one or more accounts)
    const fromField = el("div", "mo-field");
    fromField.append(el("span", "", "Paid from"));
    const partsBox = el("div", "");
    partsBox.style.cssText = "display:flex;flex-direction:column;gap:8px";
    const foot = el("div", "");
    foot.style.cssText = "display:flex;justify-content:space-between;align-items:center";
    const add = el("button", "mo-link", "+ Add account");
    add.type = "button";
    const match = el("span", "mo-match", "");
    foot.append(add, match);
    fromField.append(partsBox, foot);
    body.append(fromField);
    const parts = [];
    function addPart(value = "") {
      const row = el("div", "mo-part");
      const sel = el("select");
      sel.setAttribute("aria-label", "Account");
      const groups = new Map();
      for (const [v, label, group] of options) {
        if (!groups.has(group)) { const g = el("optgroup"); g.label = group; groups.set(group, g); sel.append(g); }
        groups.get(group).append(new Option(label, v));
      }
      const used = parts.map((p) => p.sel.value);
      sel.value = value || options.map((o) => o[0]).find((v) => !used.includes(v)) || "CASH|";
      const inp = el("input");
      inp.inputMode = "decimal";
      inp.autocomplete = "off";
      inp.setAttribute("aria-label", "Amount from this account");
      inp.placeholder = (0).toFixed(money.decimals);
      const x = el("button", "", "✕");
      x.type = "button";
      x.setAttribute("aria-label", "Remove account");
      const part = { row, sel, inp };
      x.addEventListener("click", () => {
        if (parts.length === 1) return;
        parts.splice(parts.indexOf(part), 1);
        row.remove();
        paint();
      });
      sel.addEventListener("change", paint);
      inp.addEventListener("input", () => { part.touched = true; paint(); });
      row.append(sel, inp, x);
      partsBox.append(row);
      parts.push(part);
      paint();
    }
    add.addEventListener("click", () => {
      // The new account takes what is still not placed.
      // The one before stops taking the rest; the new account takes it now.
      parts[parts.length - 1].touched = true;
      addPart();
    });

    // What for
    const kindField = el("div", "mo-field");
    kindField.append(el("span", "", "What for"));
    const kinds = el("div", "mo-kinds");
    for (const [k, label] of KINDS) {
      const b = el("button", k === kind ? "on" : "", label);
      b.type = "button";
      b.addEventListener("click", () => {
        kind = k;
        kinds.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        paintTo();
        scanLabel();
        paint();
      });
      kinds.append(b);
    }
    kindField.append(kinds);
    if (!preset && !editing?.payType) body.append(kindField);
    // Paid to (Quick payout): Purchase → supplier (needed), Salary → staff + month (needed), others optional.
    const toField = el("div", "mo-field");
    const toLab = el("label", "", "");
    toLab.htmlFor = "mo-to";
    const toSel = el("select", "mo-sel");
    toSel.id = "mo-to";
    const qNew = el("input", "mo-input");
    qNew.placeholder = "New supplier name";
    qNew.maxLength = 120;
    qNew.setAttribute("aria-label", "New supplier name");
    const qMonth = el("select", "mo-sel");
    qMonth.setAttribute("aria-label", "Salary for");
    {
      const now = new Date();
      for (let i = 0; i < 3; i += 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        qMonth.append(new Option(`Salary for ${monthName(v)}`, v));
      }
      qMonth.selectedIndex = 1;
    }
    toField.append(toLab, toSel, qNew, qMonth);
    if (quickMode) body.append(toField);
    function paintTo() {
      if (!quickMode) return;
      const staff = kind === "SALARY";
      const list = staff ? dues.staff : dues.suppliers;
      const keep = toSel.value;
      toLab.textContent = staff ? "Staff (needed)" : kind === "PURCHASE" ? "Supplier (needed)" : "Paid to (optional)";
      toSel.replaceChildren(new Option(staff ? "Choose staff…" : kind === "PURCHASE" ? "Choose supplier…" : "—", ""));
      for (const x of list) toSel.append(new Option(`${x.name}${x.code ? ` · ${x.code}` : ""}`, x.id));
      if (!staff) toSel.append(new Option("+ New supplier (not on the list)", "__new__"));
      toSel.value = [...toSel.options].some((o) => o.value === keep) ? keep : "";
      qNew.hidden = staff || toSel.value !== "__new__";
      qMonth.hidden = !staff;
      if (staff && !list.length) toLab.textContent = "Staff (needed) — the office has not sent the staff list yet";
    }
    toSel.addEventListener("change", () => { qNew.hidden = toSel.value !== "__new__"; if (!qNew.hidden) qNew.focus(); paint(); });
    qNew.addEventListener("input", () => paint());
    paintTo();
    scanLabel();
    // Supplier: bill number (optional) so the office matches the payment to the bill.
    let billNo = null;
    if (preset?.payType === "SUPPLIER" || editing?.payType === "SUPPLIER") {
      const f = el("div", "mo-field");
      const lab = el("label", "", "Bill no. (optional)");
      lab.htmlFor = "mo-billno";
      billNo = el("input", "mo-input");
      billNo.id = "mo-billno";
      billNo.maxLength = 60;
      f.append(lab, billNo);
      body.append(f);
    }

    // Note
    const noteField = el("div", "mo-field");
    const noteLabel = el("label", "", "Note (optional)");
    noteLabel.htmlFor = "mo-note";
    const note = el("input", "mo-input");
    note.id = "mo-note";
    note.maxLength = 200;
    note.placeholder = "e.g. Vegetables — Al Noor";
    noteField.append(noteLabel, note);
    body.append(noteField);
    body.append(el("p", "mo-hint", preset || quickMode ? "The office sees who it was paid to and enters the bill from the photo." : "The office adds supplier and category from the photo."));
    const err = el("p", "mo-err", "");
    err.hidden = true;
    body.append(err);

    const actions = el("div", "mo-actions");
    const cancel = el("button", "mo-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", back);
    const save = el("button", "mo-save", "Save");
    save.type = "button";
    actions.append(cancel, save);
    body.append(actions);

    const cents = (text) => {
      const t = String(text || "").trim();
      if (!t) return 0;
      try { return money.parse(t); } catch { return NaN; }
    };
    function total() { const n = cents(amount.value); return Number.isFinite(n) ? n : 0; }
    function placed() { return parts.reduce((n, p) => n + (Number.isFinite(cents(p.inp.value)) ? cents(p.inp.value) : 0), 0); }
    function paint() {
      // One account: it takes the whole amount until the person types its own.
      if (parts.length === 1 && !parts[0].touched) parts[0].inp.value = amount.value;
      // Several accounts: the last one (until typed) takes what the others leave.
      const last = parts[parts.length - 1];
      if (parts.length > 1 && !last.touched) {
        const others = parts.slice(0, -1).reduce((n, p) => n + (Number.isFinite(cents(p.inp.value)) ? cents(p.inp.value) : 0), 0);
        const left = (Number.isFinite(cents(amount.value)) ? cents(amount.value) : 0) - others;
        last.inp.value = left > 0 ? (left / 10 ** money.decimals).toFixed(money.decimals) : "";
      }
      const t = cents(amount.value);
      const bad = parts.some((p) => !Number.isFinite(cents(p.inp.value)) || cents(p.inp.value) <= 0);
      const keys = parts.map((p) => p.sel.value);
      const dup = new Set(keys).size !== keys.length;
      const sum = placed();
      // Quick payout: what is still missing (purchase bill / supplier, salary staff).
      let need = "";
      if (quickMode) {
        const newOk = toSel.value === "__new__" ? qNew.value.trim().length >= 2 : true;
        if (kind === "PURCHASE" && !picker.pages.length) need = "Add the bill photo or PDF";
        else if (kind === "PURCHASE" && (!toSel.value || !newOk)) need = "Choose the supplier";
        else if (kind === "SALARY" && !toSel.value) need = "Choose the staff member";
        else if (toSel.value === "__new__" && !newOk) need = "Type the supplier's name";
      }
      const ok = Number.isFinite(t) && t > 0 && !bad && !dup && sum === t && (!newName || newName.value.trim().length >= 2) && !need;
      match.className = ok ? "mo-match" : "mo-match bad";
      match.textContent = need && Number.isFinite(t) && t > 0 && !dup && !bad && sum === t ? need : !Number.isFinite(t) || t <= 0 ? "" : dup ? "Same account twice"
        : bad ? "Check the amounts" : sum === t ? `✓ ${fmt(sum)} matches` : `${fmt(Math.abs(t - sum))} ${sum < t ? "still to place" : "too much"}`;
      save.disabled = !ok;
      save.textContent = ok ? `Save · ${fmt(t)}` : "Save";
      add.hidden = parts.length >= Math.min(6, options.length);
    }
    amount.addEventListener("input", paint);
    if (editing) {
      amount.value = toMoney(editing.totalCents);
      note.value = editing.note || "";
      if (billNo) billNo.value = editing.billNoGiven || "";
      editing.parts.forEach((x, i) => {
        addPart(`${x.account}|${x.bankAccountId || ""}`);
        parts[i].inp.value = toMoney(x.amountCents);
        // Like a new payout: the last account follows the amount (takes what the others leave).
        parts[i].touched = i < editing.parts.length - 1;
      });
      paint();
    } else addPart("CASH|");

    save.addEventListener("click", async () => {
      save.disabled = true;
      err.hidden = true;
      save.textContent = "Saving…";
      let pages;
      try { pages = await picker.upload(); } catch (e) { err.textContent = e?.message || "Could not read the photo."; err.hidden = false; paint(); return; }
      const res = await api(editing ? `/v1/payouts/${encodeURIComponent(editing.payoutId)}/edit` : "/v1/payouts", {
        method: "POST",
        body: JSON.stringify({
          submissionId, kind, totalCents: cents(amount.value), note: note.value,
          ...(late && !editing ? { forShiftId: late.shiftId } : {}),
          ...(editing ? { billNo: billNo?.value ?? "", payMonth } : {}),
          ...(quickMode ? (kind === "SALARY" ? { partyId: toSel.value, payMonth: qMonth.value }
            : toSel.value === "__new__" ? { newSupplierName: qNew.value } : toSel.value ? { partyId: toSel.value } : {}) : {}),
          ...(preset ? { payType, partyId: preset.party?.id || "", billId: preset.bill?.billId || "", payMonth, billNo: billNo?.value || "",
            ...(newName ? { newSupplierName: newName.value } : {}) } : {}),
          parts: parts.map((p) => {
            const [account, bankAccountId] = p.sel.value.split("|");
            return { account, bankAccountId: bankAccountId || undefined, amountCents: cents(p.inp.value) };
          }),
          pages,
        }),
      });
      if (!res.ok) {
        err.textContent = res.json?.error || "Not saved. Try again.";
        err.hidden = false;
        paint();
        return;
      }
      if (late && !editing) await showMenu();
      else if (preset) await showPayOut(preset.tab);
      else await showMenu();
    });
    if (preset?.payType === "BILL" && preset.bill.account) {
      parts[0].sel.value = `${preset.bill.account}|${preset.bill.bankAccountId || ""}`;
      if (!parts[0].sel.value) parts[0].sel.value = "CASH|";
      paint();
    }
    if (newName) newName.focus();
    else amount.focus();
  }

  // ---- Pay out: suppliers, staff, fixed bills ----
  async function showPayOut(tab = "SUPPLIER") {
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, "Pay out", "Supplier dues, staff, fixed bills", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    body.append(el("p", "mo-sub", "Loading…"));
    if (!dlg.open) dlg.showModal();
    const r = await api("/v1/pay-out");
    body.replaceChildren();
    lateBanner(body);
    if (!r.ok) { body.append(el("p", "mo-err", r.json?.error || "Could not load.")); return; }
    const { dues, bills } = r.json;
    const tabs = el("div", "mo-kinds");
    tabs.style.gridTemplateColumns = "repeat(3,minmax(0,1fr))";
    const list = el("div", "");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    const asOf = dues.asOf;
    const stale = !asOf ? "The office has not sent the list yet. It comes with the next “Day checked”."
      : `Balances as of the office's check on ${asOf}. Payments made since then are not in them yet.`;
    function people(kind) {
      const rows = kind === "SUPPLIER" ? dues.suppliers : dues.staff;
      list.replaceChildren(el("p", "mo-hint", stale));
      const search = el("input", "mo-input");
      search.placeholder = kind === "SUPPLIER" ? "Search supplier" : "Search staff";
      search.setAttribute("aria-label", search.placeholder);
      const box = el("div", "");
      box.style.cssText = "display:flex;flex-direction:column;gap:8px";
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        box.replaceChildren();
        const shown = rows.filter((p) => !q || `${p.name} ${p.code}`.toLowerCase().includes(q))
          .sort((a, b) => (kind === "SUPPLIER" ? b.balanceCents - a.balanceCents : 0) || a.name.localeCompare(b.name));
        if (!shown.length) box.append(el("p", "mo-sub", rows.length ? "No match." : kind === "SUPPLIER" ? "No suppliers on the office's list." : "No staff on the office's list."));
        for (const p of shown.slice(0, 200)) {
          const b = el("button", "mo-pick");
          b.type = "button";
          const left = el("span", "");
          left.append(el("strong", "", p.name), el("small", "", p.code || ""));
          const bal = Number(p.balanceCents || 0);
          const right = kind === "SUPPLIER"
            ? el("strong", bal > 0 ? "due" : "", bal > 0 ? `Due ${fmt(bal)}` : "Nothing due")
            : el("strong", bal < 0 ? "adv" : bal > 0 ? "due" : "", bal < 0 ? `Advance ${fmt(-bal)}` : bal > 0 ? `Salary due ${fmt(bal)}` : "—");
          b.append(left, right);
          b.addEventListener("click", () => void showQuick({ payType: kind === "SUPPLIER" ? "SUPPLIER" : "SALARY", party: p, asOf, tab: kind }));
          box.append(b);
        }
      };
      search.addEventListener("input", draw);
      list.append(search, box);
      if (kind === "SUPPLIER") {
        const add = el("button", "mo-link", "+ Supplier not on the list");
        add.type = "button";
        add.style.alignSelf = "flex-start";
        add.addEventListener("click", () => void showQuick({ payType: "SUPPLIER", newSupplier: true, tab: "SUPPLIER" }));
        list.append(add);
      }
      draw();
    }
    function billList() {
      list.replaceChildren();
      if (!bills.length) list.append(el("p", "mo-hint", "Add the bills the shop pays every month (rent, electricity, internet…). The Admin gets a reminder when one is due."));
      for (const b of bills) {
        const row = el("div", "mo-pick");
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", b.name);
        const left = el("span", "");
        left.append(el("strong", "", b.name), el("small", "", `${fmt(b.amountCents)} · day ${b.dayOfMonth} · ${b.account === "CASH" ? "Drawer cash" : b.account === "PETTY" ? "Petty cash" : b.bankName || "Bank"}`));
        const right = el("span", "");
        right.style.cssText = "display:flex;flex-direction:column;align-items:flex-end;gap:4px";
        const [label, cls] = BILL_STATUS[b.status] || ["", ""];
        const chip = el("span", `mo-chip ${cls}`, b.status === "NOT_DUE" ? dueText(b) : label);
        right.append(chip);
        const acts = el("span", "");
        if (b.status !== "PAID") {
          const pay = el("button", "mo-link", "Pay");
          pay.type = "button";
          pay.addEventListener("click", () => void showQuick({ payType: "BILL", bill: b, tab: "BILL" }));
          acts.append(pay);
        }
        const edit = el("button", "mo-link", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => void showBillForm(b, dues));
        acts.append(edit);
        right.append(acts);
        if (b.status !== "NOT_DUE") right.prepend(el("small", "", dueText(b)));
        row.append(left, right);
        list.append(row);
      }
      const add = el("button", "mo-tile");
      add.type = "button";
      add.append(el("strong", "", "+ Add fixed bill"), el("span", "", "Name, day of the month, usual amount."));
      add.addEventListener("click", () => void showBillForm(null, dues));
      list.append(add);
    }
    const views = { SUPPLIER: () => people("SUPPLIER"), STAFF: () => people("STAFF"), BILL: billList };
    for (const [k, label] of [["SUPPLIER", "Suppliers"], ["STAFF", "Staff"], ["BILL", "Fixed bills"]]) {
      const b = el("button", k === tab ? "on" : "", label);
      b.type = "button";
      b.addEventListener("click", () => {
        tabs.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        views[k]();
      });
      tabs.append(b);
    }
    body.append(tabs, list);
    (views[tab] || views.SUPPLIER)();
  }

  async function showBillForm(bill, dues) {
    const bankRes = await api("/v1/bank-accounts");
    const banks = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, bill ? `Edit · ${bill.name}` : "Add fixed bill", "Paid once a month. Reminder 3 days before.", () => void showPayOut("BILL"));
    const body = el("div", "mo-body");
    panel.append(body);
    const field = (label, input) => {
      const f = el("div", "mo-field");
      const lab = el("label", "", label);
      input.id = `fb-${Math.random().toString(36).slice(2, 8)}`;
      lab.htmlFor = input.id;
      f.append(lab, input);
      body.append(f);
      return input;
    };
    const name = field("Name", el("input", "mo-input"));
    name.maxLength = 60;
    name.placeholder = "Rent";
    const day = field("Due on day of the month", el("select", "mo-sel"));
    for (let i = 1; i <= 31; i += 1) day.append(new Option(String(i), String(i)));
    const amount = field("Usual amount", el("input", "mo-input mo-amount"));
    amount.inputMode = "decimal";
    amount.placeholder = (0).toFixed(money.decimals);
    const from = field("Usually paid from", el("select", "mo-sel"));
    from.append(new Option("Drawer cash", "CASH|"), new Option("Petty cash", "PETTY|"));
    for (const b of banks) from.append(new Option(b.displayName, `BANK|${b.accountId}`));
    const cat = field("Office category", el("select", "mo-sel"));
    for (const c of ["RENT", "UTILITY BILL", "MAINTENANCE", "WAGE", "OTHER"]) cat.append(new Option(c[0] + c.slice(1).toLowerCase(), c));
    const to = field("Paid to (optional)", el("select", "mo-sel"));
    to.append(new Option("—", ""));
    for (const p of dues?.suppliers || []) to.append(new Option(`${p.name}${p.code ? ` · ${p.code}` : ""}`, p.id));
    if (bill) {
      name.value = bill.name;
      day.value = String(bill.dayOfMonth);
      amount.value = (bill.amountCents / 10 ** money.decimals).toFixed(money.decimals);
      from.value = `${bill.account}|${bill.bankAccountId || ""}`;
      if (!from.value) from.value = "CASH|";
      cat.value = bill.category;
      to.value = bill.partyId || "";
    } else day.value = "1";
    const err = el("p", "mo-err", "");
    err.hidden = true;
    body.append(err);
    const actions = el("div", "mo-actions");
    if (bill) {
      const rm = el("button", "mo-cancel", "Remove");
      rm.type = "button";
      rm.addEventListener("click", async () => {
        if (!window.confirm(`Remove the fixed bill “${bill.name}”? Payments already made stay.`)) return;
        const r = await api(`/v1/fixed-bills/${encodeURIComponent(bill.billId)}/remove`, { method: "POST", body: "{}" });
        if (!r.ok) { err.textContent = r.json?.error || "Not removed."; err.hidden = false; return; }
        await showPayOut("BILL");
      });
      actions.append(rm);
    }
    const save = el("button", "mo-save", "Save");
    save.type = "button";
    actions.append(save);
    body.append(actions);
    save.addEventListener("click", async () => {
      err.hidden = true;
      let c = NaN;
      try { c = money.parse(String(amount.value || "").trim()); } catch { c = NaN; }
      const [account, bankAccountId] = from.value.split("|");
      save.disabled = true;
      const r = await api("/v1/fixed-bills", { method: "POST", body: JSON.stringify({
        billId: bill?.billId || "", name: name.value, dayOfMonth: Number(day.value), amountCents: c,
        account, bankAccountId: bankAccountId || "", category: cat.value, partyId: to.value,
      }) });
      save.disabled = false;
      if (!r.ok) { err.textContent = r.json?.error || "Not saved."; err.hidden = false; return; }
      await showPayOut("BILL");
    });
    name.focus();
  }

  await showMenu();
  // Days the office has checked and sent: refresh the list if payouts were completed.
  try {
    const r = await api("/v1/office-sync", { method: "POST", body: "{}" });
    if (r.ok && Number(r.json?.days) > 0 && dlg.open && dlg.querySelector(".mo-tile")) await showMenu();
  } catch {
    /* office not reachable */
  }
}
