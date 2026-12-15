/**
 * Money (Admin): Quick payout — money paid now from one or more accounts,
 * with a bill photo; the office completes the details. Today's list with cancel.
 * Server: GET/POST /v1/payouts, POST /v1/payouts/:id/cancel
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}
const KINDS = [["PURCHASE", "Purchase"], ["EXPENSE", "Expense"], ["SALARY", "Salary"], ["OTHER", "Other"]];
const KIND_LABEL = Object.fromEntries(KINDS);
const CSS = `
.mo-dlg{border:0;border-radius:18px;padding:0;width:min(480px,96vw);max-height:94dvh;box-shadow:0 18px 50px rgba(15,27,45,.25)}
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
.mo-save{flex:2;border:0;background:#1d4580;color:#fff}.mo-save:disabled{opacity:.5;cursor:default}`;

async function shrink(file) {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.75));
    return blob ? new File([blob], "bill.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}
const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] || "");
  r.onerror = () => reject(new Error("Could not read the photo."));
  r.readAsDataURL(file);
});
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
  async function showMenu() {
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, "Money", "Admin · works offline", () => dlg.close());
    const body = el("div", "mo-body");
    panel.append(body);
    // Questions from the office about a money count (answer here).
    const alertsRes = await api("/v1/count-alerts").catch(() => null);
    for (const a of alertsRes?.ok ? alertsRes.json?.alerts || [] : []) {
      const box = el("section", "mo-alert");
      box.setAttribute("aria-label", `Office question about shift ${a.businessDate}`);
      box.append(el("h3", "", `⚠ Office · money count ${a.businessDate}`));
      if (a.lines.length) {
        const ul = el("ul", "");
        for (const l of a.lines) ul.append(el("li", "", l));
        box.append(ul);
      }
      for (const t of a.thread) {
        const msgBox = el("div", `mo-msg${t.from === "SHOP" ? " shop" : ""}`);
        msgBox.append(el("small", "", `${t.from === "SHOP" ? t.byName || "Shop" : `Office${t.byName && t.byName !== "Office" ? ` · ${t.byName}` : ""}`}${t.at ? ` · ${new Date(t.at).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`),
          el("span", "", t.text));
        box.append(msgBox);
      }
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
    const tile = el("button", "mo-tile");
    tile.type = "button";
    tile.append(el("strong", "", "Quick payout"), el("span", "", "Photo + amount. The office completes the details."));
    tile.addEventListener("click", () => void showQuick());
    body.append(tile);
    const trTile = el("button", "mo-tile");
    trTile.type = "button";
    trTile.append(el("strong", "", "Transfer"), el("span", "", "Move money: drawer, locker, petty cash, bank."));
    trTile.addEventListener("click", () => void showTransfer());
    body.append(trTile);
    if (opts.countMoney) {
      const count = el("button", "mo-tile");
      count.type = "button";
      count.append(el("strong", "", "Closing count"), el("span", "", "Count each account now (it is also asked when the shift closes)."));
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
      opening.append(el("strong", "", "Opening amounts"), openSub);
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
    body.append(el("p", "mo-label", "Recent payouts"));
    const list = el("div", "");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    list.append(el("p", "mo-sub", "Loading…"));
    body.append(list);
    if (!dlg.open) dlg.showModal();
    const res = await api("/v1/payouts");
    list.replaceChildren();
    const rows = res.ok ? res.json?.payouts || [] : [];
    if (!res.ok) list.append(el("p", "mo-err", res.json?.error || "Could not load payouts."));
    else if (!rows.length) list.append(el("p", "mo-sub", "No payouts yet."));
    for (const p of rows.slice(0, 30)) {
      const row = el("div", "mo-row");
      const left = el("div", "");
      const where = p.parts.map((x) => (x.account === "CASH" ? "Drawer cash" : x.account === "PETTY" ? "Petty cash" : x.bankName || "Bank")).join(" + ");
      left.append(el("strong", "", `#${p.payoutNo} · ${KIND_LABEL[p.kind] || p.kind}${p.partyName ? ` · ${p.partyName}` : ""}`));
      left.append(el("small", "", `${p.businessDate} · ${where}${p.note ? ` · ${p.note}` : ""}`));
      const right = el("div", "");
      right.style.cssText = "display:flex;flex-direction:column;align-items:flex-end;gap:4px";
      const amt = el("strong", "", fmt(p.totalCents));
      if (p.status === "CANCELLED") amt.style.textDecoration = "line-through";
      const chip = p.status === "CANCELLED"
        ? el("span", "mo-chip off", "Cancelled")
        : p.detailsStatus === "COMPLETE" ? el("span", "mo-chip ok", "Complete") : el("span", "mo-chip", "Needs details");
      right.append(amt, chip);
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
  const ALLOWED = new Set(["DRAWER>BANK", "BANK>DRAWER", "BANK>BANK", "DRAWER>PETTY", "PETTY>DRAWER", "BANK>PETTY", "PETTY>BANK", "DRAWER>LOCKER", "LOCKER>DRAWER"]);
  async function showTransfer() {
    const bankRes = await api("/v1/bank-accounts");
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
    const submissionId = newSubmission();
    const pages = [];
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
    const quick = el("div", "mo-quick");
    const presets = [["Drawer → Locker", "DRAWER|", "LOCKER|"], ...(opBank ? [["Drawer → Bank deposit", "DRAWER|", `BANK|${opBank.accountId}`], ["Bank → Petty", `BANK|${opBank.accountId}`, "PETTY|"]] : []), ["Locker → Drawer", "LOCKER|", "DRAWER|"]];
    const from = mkSelect("tr-from", "From", "DRAWER|");
    const to = mkSelect("tr-to", "To", "LOCKER|");
    for (const [label, a, b] of presets) {
      const q = el("button", "", label);
      q.type = "button";
      q.addEventListener("click", () => { from.sel.value = a; to.sel.value = b; paint(); amount.focus(); });
      quick.append(q);
    }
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
    file.addEventListener("change", async () => {
      for (const f of [...(file.files || [])]) {
        const sh = await shrink(f);
        pages.push({ contentType: sh.type === "application/pdf" ? "application/pdf" : "image/jpeg", name: f.name, data: await toBase64(sh) });
      }
      file.value = "";
      pagesBox.textContent = `${pages.length} page${pages.length === 1 ? "" : "s"} added`;
    });
    scan.append(scanBtn, pagesBox, file);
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
    body.append(quick, from.f, swap, to.f, amtField, scan, noteField, hint, err, actions);
    const listLabel = el("p", "mo-label", "Recent transfers");
    const list = el("div", "");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    body.append(listLabel, list);

    const cents = () => { const t = String(amount.value || "").trim(); if (!t) return NaN; try { return money.parse(t); } catch { return NaN; } };
    function paint() {
      const [fa] = from.sel.value.split("|");
      const [ta] = to.sel.value.split("|");
      const same = from.sel.value === to.sel.value;
      const allowed = ALLOWED.has(`${fa}>${ta}`) && !same;
      const c = cents();
      quick.querySelectorAll("button").forEach((b, i) => b.classList.toggle("on", presets[i][1] === from.sel.value && presets[i][2] === to.sel.value));
      if (same) hint.textContent = "From and To must be different.";
      else if (!allowed) hint.textContent = fa === "LOCKER" || ta === "LOCKER" ? "Locker money moves only to or from the drawer." : "Not possible directly — use the drawer in between.";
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
      const r = await api("/v1/transfers", { method: "POST", body: JSON.stringify({ submissionId, from: side(from.sel.value), to: side(to.sel.value), amountCents: cents(), note: note.value, pages }) });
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

  async function showQuick() {
    const bankRes = await api("/v1/bank-accounts");
    const banks = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
    const options = [["CASH|", "Drawer cash", "Cash"], ["PETTY|", "Petty cash", "Cash"],
      ...banks.map((b) => [`BANK|${b.accountId}`, b.displayName, "Bank · Operational"])];
    const panel = el("div", "mo-panel");
    dlg.replaceChildren(panel);
    header(panel, "Quick payout", "Money paid now, from one or more accounts.", () => void showMenu());
    const body = el("div", "mo-body");
    panel.append(body);
    const submissionId = newSubmission();
    let kind = "PURCHASE";
    const pages = [];

    // Photo
    const scan = el("div", "mo-scan");
    const scanBtn = el("button", "", "📷 Scan bill");
    scanBtn.type = "button";
    const pagesBox = el("div", "mo-pages", "No photo");
    const file = el("input");
    file.type = "file";
    file.accept = "image/*,application/pdf";
    file.setAttribute("capture", "environment");
    file.hidden = true;
    scanBtn.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      for (const f of [...(file.files || [])]) {
        const s = await shrink(f);
        pages.push({ contentType: s.type === "application/pdf" ? "application/pdf" : "image/jpeg", name: f.name, data: await toBase64(s) });
      }
      file.value = "";
      pagesBox.textContent = `${pages.length} page${pages.length === 1 ? "" : "s"} added`;
    });
    scan.append(scanBtn, pagesBox, file);
    body.append(scan);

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
      });
      kinds.append(b);
    }
    kindField.append(kinds);
    body.append(kindField);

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
    body.append(el("p", "mo-hint", "The office adds supplier and category from the photo."));
    const err = el("p", "mo-err", "");
    err.hidden = true;
    body.append(err);

    const actions = el("div", "mo-actions");
    const cancel = el("button", "mo-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => void showMenu());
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
      const ok = Number.isFinite(t) && t > 0 && !bad && !dup && sum === t;
      match.className = ok ? "mo-match" : "mo-match bad";
      match.textContent = !Number.isFinite(t) || t <= 0 ? "" : dup ? "Same account twice"
        : bad ? "Check the amounts" : sum === t ? `✓ ${fmt(sum)} matches` : `${fmt(Math.abs(t - sum))} ${sum < t ? "still to place" : "too much"}`;
      save.disabled = !ok;
      save.textContent = ok ? `Save · ${fmt(t)}` : "Save";
      add.hidden = parts.length >= Math.min(6, options.length);
    }
    amount.addEventListener("input", paint);
    addPart("CASH|");

    save.addEventListener("click", async () => {
      save.disabled = true;
      err.hidden = true;
      save.textContent = "Saving…";
      const res = await api("/v1/payouts", {
        method: "POST",
        body: JSON.stringify({
          submissionId, kind, totalCents: cents(amount.value), note: note.value,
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
      await showMenu();
    });
    amount.focus();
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
