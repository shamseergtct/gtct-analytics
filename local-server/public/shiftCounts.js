/**
 * Closing count (blind) and opening amounts (filled from the last close) — Admin.
 * openCountDialog({ api, money, kind: "CLOSE" | "OPEN", action }) → Promise<boolean saved>
 * Server: GET /v1/shift-counts/form?kind=…, POST /v1/shift-counts
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}
const CSS = `
.sc-dlg{border:0;border-radius:18px;padding:0;width:min(500px,96vw);max-height:94dvh;box-shadow:0 18px 50px rgba(15,27,45,.25)}
.sc-dlg::backdrop{background:rgba(15,27,45,.45)}
.sc-panel{display:flex;flex-direction:column;max-height:94dvh}
.sc-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:18px 20px 12px;border-bottom:1px solid #e3e8ef}
.sc-head h2{margin:0;font-size:1.3rem}
.sc-sub{margin:.2rem 0 0;font-size:.82rem;color:#4f5d70}
.sc-x{width:44px;height:44px;border-radius:12px;border:1px solid #d7dee8;background:#fff;color:#1d4580;font-weight:700;font-size:1rem;cursor:pointer}
.sc-body{padding:14px 20px 18px;overflow:auto;display:flex;flex-direction:column;gap:10px}
.sc-group{margin:.3rem 0 0;font-size:.78rem;font-weight:700;letter-spacing:.06em;color:#4f5d70}
.sc-row{display:flex;flex-direction:column;gap:6px;border-radius:14px}
.sc-row.changed{background:#fff8ec;padding:10px 12px}
.sc-line{display:flex;align-items:center;justify-content:space-between;gap:12px}
.sc-line label{font-size:.95rem;font-weight:600}
.sc-line small{display:block;font-size:.75rem;color:#4f5d70;font-weight:500}
.sc-row.changed .sc-line small{color:#8a4b00}
.sc-amt{width:150px;height:46px;box-sizing:border-box;border-radius:12px;border:1px solid #c9d3df;padding:0 12px;font:inherit;font-size:1.1rem;font-weight:700;text-align:right;background:#fff}
.sc-row.changed .sc-amt{border:2px solid #c77700}
.sc-why{height:40px;border-radius:10px;border:1px solid #e0b26b;padding:0 12px;font:inherit;font-size:.9rem}
.sc-note{height:44px;border-radius:12px;border:1px solid #c9d3df;padding:0 12px;font:inherit}
.sc-link{align-self:flex-start;border:0;background:none;padding:2px 0;color:#1d4580;font:inherit;font-size:.85rem;text-decoration:underline;cursor:pointer}
.sc-hint{margin:0;font-size:.85rem;color:#4f5d70;background:#f5f7fa;border-radius:10px;padding:9px 12px}
.sc-err{margin:0;color:#b42318;font-weight:600;font-size:.88rem}
.sc-actions{display:flex;gap:10px}
.sc-actions button{height:52px;border-radius:12px;font:inherit;font-size:1rem;font-weight:700;cursor:pointer}
.sc-cancel{flex:1;border:1px solid #d7dee8;background:#fff;color:#1d4580}
.sc-save{flex:2;border:0;background:#1d4580;color:#fff}.sc-save:disabled{opacity:.5;cursor:default}`;

function dialog() {
  if (!document.getElementById("sc-css")) {
    const s = document.createElement("style");
    s.id = "sc-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  let d = document.getElementById("sc-dialog");
  if (!d) {
    d = el("dialog", "sc-dlg");
    d.id = "sc-dialog";
    d.setAttribute("aria-labelledby", "sc-title");
    document.body.append(d);
  }
  return d;
}

/**
 * action: label of the save button ("Save count", "Save count & close shift", "Confirm opening").
 * Resolves true when saved, false when closed without saving.
 */
export async function openCountDialog({ api, money, kind, action }) {
  const res = await api(`/v1/shift-counts/form?kind=${kind}`);
  if (!res.ok) {
    window.alert(res.json?.error || "Could not load the count.");
    return false;
  }
  const form = res.json;
  const dlg = dialog();
  const fmtPlain = (c) => (Number(c) / 10 ** money.decimals).toFixed(money.decimals);
  const cents = (text) => {
    const t = String(text || "").trim();
    if (!t) return NaN;
    try { return money.parse(t); } catch { return NaN; }
  };
  const isOpen = kind === "OPEN";
  const savedBy = new Map((form.saved?.lines || []).map((l) => [l.key, l]));
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); };
    const panel = el("div", "sc-panel");
    const head = el("div", "sc-head");
    const left = el("div", "");
    const h = el("h2", "", isOpen ? "Opening amounts" : "Closing count");
    h.id = "sc-title";
    left.append(h, el("p", "sc-sub", isOpen
      ? `Shift ${form.businessDate} · ${form.lastCloseDate ? `filled from the close of ${form.lastCloseDate} — change only if different` : "no earlier close: enter each amount"}`
      : `Shift ${form.businessDate} · count and enter each one`));
    const x = el("button", "sc-x", "✕");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", () => finish(false));
    head.append(left, x);
    const body = el("div", "sc-body");
    panel.append(head, body);
    dlg.replaceChildren(panel);
    dlg.onclose = () => finish(false);

    const rows = [];
    let group = "";
    // Locker: not counted every time (worked out from transfers). A small link opens it when it was counted.
    let lockerShown = false;
    const addLocker = () => {
      if (lockerShown || !form.locker) return;
      lockerShown = true;
      const savedL = savedBy.get("LOCKER");
      const counted = savedL && savedL.note !== "Not counted (worked out)" && (!isOpen || savedL.cents !== form.locker.lastCloseCents || savedL.note);
      const link = el("button", "sc-link", isOpen
        ? `Locker${form.locker.lastCloseCents != null ? ` ${money.format(form.locker.lastCloseCents)}` : ""} · not counted — counted it? Enter`
        : "Locker is not counted — counted it today? Enter");
      link.type = "button";
      body.append(link);
      const r = addRow(form.locker);
      r.optional = true;
      r.on = Boolean(counted);
      r.row.style.display = r.on ? "" : "none"; // .sc-row is display:flex, so "hidden" alone would not hide it
      link.hidden = r.on;
      link.addEventListener("click", () => { r.on = true; r.row.style.display = ""; link.hidden = true; r.inp.focus(); paint(); });
    };
    for (const a of form.accounts) {
      if (a.group !== group) {
        if (group === "CASH") addLocker();
        group = a.group;
        body.append(el("p", "sc-group", group === "CASH" ? "CASH" : isOpen ? "BANK" : "BANK (FROM THE BANK APP)"));
      }
      addRow(a);
    }
    addLocker();
    function addRow(a) {
      const row = el("div", "sc-row");
      const line = el("div", "sc-line");
      const lab = el("label", "", a.label);
      lab.htmlFor = `sc-${a.key}`;
      const info = el("small", "", "");
      const labBox = el("div", "");
      labBox.append(lab, info);
      const inp = el("input", "sc-amt");
      inp.id = `sc-${a.key}`;
      inp.inputMode = "decimal";
      inp.autocomplete = "off";
      inp.placeholder = (0).toFixed(money.decimals);
      const saved = savedBy.get(a.key);
      if (saved) inp.value = fmtPlain(saved.cents);
      else if (isOpen && a.lastCloseCents != null) inp.value = fmtPlain(a.lastCloseCents);
      line.append(labBox, inp);
      row.append(line);
      const why = el("input", "sc-why");
      why.placeholder = "Why is it different? (needed)";
      why.maxLength = 200;
      why.setAttribute("aria-label", `Why is ${a.label} different?`);
      if (saved?.note) why.value = saved.note;
      why.hidden = true;
      row.append(why);
      body.append(row);
      const r = { a, row, inp, why, info };
      rows.push(r);
      inp.addEventListener("input", paint);
      why.addEventListener("input", paint);
      return r;
    }
    const noteLab = el("label", "sc-group", "NOTE (OPTIONAL)");
    noteLab.htmlFor = "sc-note";
    const note = el("input", "sc-note");
    note.id = "sc-note";
    note.maxLength = 300;
    note.value = form.saved?.note || "";
    const hint = el("p", "sc-hint", isOpen ? "" : "Just count and enter. Expected amounts are not shown here.");
    const err = el("p", "sc-err", "");
    err.hidden = true;
    const actions = el("div", "sc-actions");
    const cancel = el("button", "sc-cancel", isOpen ? "Later" : "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => finish(false));
    const save = el("button", "sc-save", action || (isOpen ? "Confirm opening" : "Save count"));
    save.type = "button";
    actions.append(cancel, save);
    body.append(noteLab, note, hint, err, actions);

    function paint() {
      let changed = 0;
      let ok = true;
      for (const r of rows) {
        if (r.optional && !r.on) continue;
        const c = cents(r.inp.value);
        if (!Number.isFinite(c) || c < 0) ok = false;
        if (isOpen) {
          const base = r.a.lastCloseCents;
          const diff = base != null && Number.isFinite(c) && c !== base;
          r.row.classList.toggle("changed", diff);
          r.why.hidden = !diff;
          r.info.textContent = base == null ? "" : `${diff ? "Changed · last close " : "Last close "}${money.format(base)}`;
          if (diff) { changed += 1; if (r.why.value.trim().length < 3) ok = false; }
        }
      }
      if (isOpen) hint.textContent = changed ? `${changed} amount${changed === 1 ? "" : "s"} changed — the office checks ${changed === 1 ? "it" : "them"} in Analytics.` : "Same as the last close.";
      save.disabled = !ok;
    }
    paint();

    save.addEventListener("click", async () => {
      save.disabled = true;
      err.hidden = true;
      const r = await api("/v1/shift-counts", {
        method: "POST",
        body: JSON.stringify({ kind, note: note.value, lines: rows.filter((x) => !x.optional || x.on).map((x) => ({ key: x.a.key, cents: cents(x.inp.value), note: x.why.hidden ? "" : x.why.value })) }),
      });
      if (!r.ok) {
        err.textContent = r.json?.error || "Not saved. Try again.";
        err.hidden = false;
        paint();
        return;
      }
      finish(true);
    });
    dlg.showModal();
    rows[0]?.inp.focus();
  });
}
