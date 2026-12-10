/**
 * 📤 Send to Analytics (Shift menu, Admin): pick a business day, send its day
 * summary + day file to GTCT Analytics again, and see what was sent.
 * Closing a shift already sends the day by itself; this is for re-sending.
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

const CSS = `
.as-dlg{border:0;border-radius:16px;padding:0;max-width:520px;width:calc(100vw - 32px);box-shadow:0 18px 50px rgba(0,0,0,.25);font:inherit}
.as-dlg::backdrop{background:rgba(15,23,42,.45)}
.as-body{padding:1.1rem 1.2rem 1rem}
.as-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
.as-head h3{margin:0;font-size:1.15rem}
.as-link{margin:.5rem 0 .8rem;padding:.55rem .8rem;border-radius:10px;font-size:.92rem}
.as-link.ok{background:#eaf3de;color:#27500a}
.as-link.off{background:#fcebeb;color:#791f1f}
.as-row{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
.as-row select,.as-row input{min-height:44px;border-radius:10px;border:1px solid #cbd5e1;padding:0 .6rem;font:inherit;flex:1 1 180px}
.as-row button{min-height:44px}
.as-note{margin:.5rem 0 0;font-size:.88rem;color:#854f0b}
.as-msg{margin:.5rem 0 0;font-size:.92rem}
.as-list{list-style:none;margin:.8rem 0 0;padding:0;max-height:260px;overflow:auto;border-top:1px solid #e2e8f0}
.as-list li{display:flex;justify-content:space-between;gap:10px;padding:.5rem .1rem;border-bottom:1px solid #f1f5f9;font-size:.92rem}
.as-tag{font-size:.78rem;font-weight:700;padding:2px 8px;border-radius:99px;white-space:nowrap}
.as-tag.done{background:#eaf3de;color:#27500a}
.as-tag.wait{background:#faeeda;color:#633806}
.as-err{display:block;color:#a32d2d;font-size:.8rem}`;

export async function openAnalyticsSend({ api, activeBusinessDate = "" }) {
  if (!document.getElementById("as-css")) {
    const s = document.createElement("style");
    s.id = "as-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  let dlg = document.getElementById("as-dlg");
  if (!dlg) {
    dlg = el("dialog", "as-dlg");
    dlg.id = "as-dlg";
    document.body.append(dlg);
  }
  const body = el("div", "as-body");
  dlg.replaceChildren(body);
  body.append(el("p", "muted", "Loading…"));
  if (!dlg.open) dlg.showModal();

  let timer = 0;
  dlg.addEventListener("close", () => clearTimeout(timer), { once: true });

  async function paint(message = "", picked = "") {
    const res = await api("/v1/cloud-sync/status");
    const st = res.ok ? res.json || {} : {};
    body.replaceChildren();
    const head = el("div", "as-head");
    head.append(el("h3", "", "📤 Send to Analytics"));
    const x = el("button", "btn ghost small", "✕");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", () => dlg.close());
    head.append(x);
    body.append(head);
    if (!res.ok) {
      body.append(el("p", "as-link off", res.json?.error || "Could not read the Analytics link."));
      return;
    }
    body.append(el("p", `as-link ${st.linked ? "ok" : "off"}`, st.linked
      ? `Linked to GTCT Analytics (shop ${st.clientId}). Closing a shift sends that day by itself.`
      : "This POS is not linked to GTCT Analytics (cloud link off or not activated). Days wait here and go when it is linked."));

    const row = el("div", "as-row");
    const sel = el("select", "");
    sel.setAttribute("aria-label", "Business day");
    const days = st.days || [];
    const sentState = new Map((st.items || []).filter((i) => i.kind === "DAY").map((i) => [i.ref, i]));
    for (const d of days) {
      const s = sentState.get(d.businessDate);
      const tag = s ? (s.status === "DONE" ? " · sent ✓" : " · waiting") : "";
      sel.append(new Option(`${d.businessDate} · ${d.bills} bill${d.bills === 1 ? "" : "s"}${d.businessDate === activeBusinessDate ? " · open shift" : ""}${tag}`, d.businessDate));
    }
    if (!days.length) sel.append(new Option("No business days with bills yet", ""));
    const firstClosed = days.find((d) => d.businessDate !== activeBusinessDate);
    sel.value = picked || firstClosed?.businessDate || days[0]?.businessDate || "";
    const go = el("button", "btn primary", "📤 Send this day");
    go.type = "button";
    go.disabled = !sel.value;
    row.append(sel, go);
    body.append(row);
    const warn = el("p", "as-note", "");
    const syncWarn = () => {
      warn.textContent = sel.value && sel.value === activeBusinessDate
        ? "This day's shift is still open, so figures can still change. It is sent again by itself when you close the shift."
        : "";
      warn.hidden = !warn.textContent;
    };
    sel.addEventListener("change", syncWarn);
    syncWarn();
    body.append(warn);
    const msg = el("p", "as-msg", message);
    msg.hidden = !message;
    body.append(msg);

    go.addEventListener("click", async () => {
      go.disabled = true;
      go.textContent = "Sending…";
      const r = await api("/v1/cloud-sync/send-day", { method: "POST", body: JSON.stringify({ businessDate: sel.value }) });
      const day = sel.value;
      if (!r.ok) {
        await paint(r.json?.error || "Could not queue the day.", day);
        return;
      }
      await paint(`${day} is being sent…`, day);
      // Look again in a few seconds to show the result.
      clearTimeout(timer);
      timer = setTimeout(() => { if (dlg.open) void paint("", day); }, 5000);
    });

    const items = (st.items || []).filter((i) => i.kind === "DAY" || i.kind === "BACKUP");
    if (items.length) {
      body.append(el("p", "muted", "Recently sent"));
      const ul = el("ul", "as-list");
      for (const i of items) {
        const li = el("li", "");
        const left = el("span", "", i.kind === "DAY" ? `Day ${i.ref}` : `Weekly backup ${i.ref}`);
        if (i.status !== "DONE" && i.last_error) left.append(el("span", "as-err", i.last_error));
        const when = i.done_at || i.updated_at;
        const right = el("span", `as-tag ${i.status === "DONE" ? "done" : "wait"}`,
          i.status === "DONE"
            ? `Sent ✓ ${when ? new Date(when).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}`
            : `Waiting · tried ${i.attempts}×`);
        li.append(left, right);
        ul.append(li);
      }
      body.append(ul);
    }
    if (st.backupKeySet === false) body.append(el("p", "muted", "Weekly backup is off until the backup key is set."));
  }

  await paint();
}
