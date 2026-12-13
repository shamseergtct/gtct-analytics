/**
 * Customer opening balance block (Edit customer): amount, To collect / To pay,
 * date. Admin sets it; Cashier sees it. Saved on its own (Save opening balance).
 */
const CSS = `
.ob-box{margin:.8rem 0;padding:.7rem .8rem;border:1px solid #dbe5f0;border-radius:12px;background:#f8fbff}
.ob-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:.4rem}
.ob-head strong{font-size:.95rem}
.ob-sub{font-size:.8rem;color:#64748b}
.ob-row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.ob-row input[type=text],.ob-row input[type=date]{min-height:42px;border-radius:10px;border:1px solid #cbd5e1;padding:0 .6rem;font:inherit}
.ob-amt{width:9rem;text-align:right}
.ob-side{display:flex;gap:.35rem;flex-wrap:wrap}
.ob-side label{display:flex;align-items:center;gap:.35rem;min-height:40px;padding:0 .7rem;border:1px solid #cbd5e1;border-radius:10px;cursor:pointer;font-size:.9rem}
.ob-side label:has(input:checked){border:2px solid #0c447c;background:#e6f1fb;color:#0c447c;font-weight:700}
.ob-msg{margin:.4rem 0 0;font-size:.85rem}
.ob-msg.ok{color:#27500a}.ob-msg.err{color:#a32d2d}
.ob-view{font-size:.95rem}`;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export async function mountOpeningBalance(host, { api, customerId, isAdmin }) {
  if (!host) return;
  if (!document.getElementById("ob-css")) {
    const s = document.createElement("style");
    s.id = "ob-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  host.replaceChildren();
  if (!customerId) {
    host.append(el("p", "ob-sub", "Save the customer first, then add an opening balance."));
    return;
  }
  const res = await api(`/v1/customers/${encodeURIComponent(customerId)}/opening-balance`);
  if (!res.ok) {
    host.append(el("p", "ob-sub", res.json?.error || "Opening balance not available."));
    return;
  }
  const ob = res.json || {};
  const dec = Number(ob.currencyDecimals ?? 3);
  const fmt = (c) => (Number(c || 0) / 10 ** dec).toFixed(dec);
  const box = el("div", "ob-box");
  const head = el("div", "ob-head");
  head.append(el("strong", "", "Opening balance"));
  head.append(el("span", "ob-sub", "Before the POS · not a sale, not cash"));
  box.append(head);

  if (!isAdmin) {
    box.append(el("p", "ob-view", ob.amountCents
      ? `${fmt(ob.amountCents)} ${ob.side === "PAY" ? "to pay (we owe the customer)" : "to collect (customer owes us)"} · as of ${ob.asOfDate}`
      : "None"));
    if (ob.collectedCents) box.append(el("p", "ob-sub", `Collected so far ${fmt(ob.collectedCents)}`));
    host.append(box);
    return;
  }

  const row = el("div", "ob-row");
  const amt = el("input", "ob-amt");
  amt.type = "text";
  amt.inputMode = "decimal";
  amt.autocomplete = "off";
  amt.value = ob.amountCents ? fmt(ob.amountCents) : "";
  amt.placeholder = (0).toFixed(dec);
  amt.setAttribute("aria-label", "Opening balance amount");
  const sides = el("div", "ob-side");
  const name = `ob-side-${customerId}`;
  for (const [v, label] of [["COLLECT", "To collect · customer owes us"], ["PAY", "To pay · we owe customer"]]) {
    const lab = el("label");
    const r = el("input");
    r.type = "radio";
    r.name = name;
    r.value = v;
    r.checked = (ob.side || "COLLECT") === v;
    lab.append(r, el("span", "", label));
    sides.append(lab);
  }
  const date = el("input");
  date.type = "date";
  date.value = ob.asOfDate || today();
  date.setAttribute("aria-label", "Opening balance date");
  row.append(amt, sides);
  const row2 = el("div", "ob-row");
  row2.style.marginTop = ".45rem";
  const save = el("button", "btn primary small", "Save opening balance");
  save.type = "button";
  row2.append(el("span", "ob-sub", "As of"), date, save);
  const msg = el("p", "ob-msg", "");
  box.append(row, row2);
  if (ob.collectedCents) box.append(el("p", "ob-sub", `Collected so far ${fmt(ob.collectedCents)} — it cannot go below that.`));
  box.append(msg);

  save.addEventListener("click", async () => {
    const txt = String(amt.value || "").replace(/[^0-9.]/g, "");
    const cents = txt ? Math.round(Number(txt) * 10 ** dec) : 0;
    if (!Number.isFinite(cents) || cents < 0) {
      msg.className = "ob-msg err";
      msg.textContent = "Check the amount.";
      return;
    }
    const side = box.querySelector(`input[name="${name}"]:checked`)?.value || "COLLECT";
    save.disabled = true;
    const r = await api(`/v1/customers/${encodeURIComponent(customerId)}/opening-balance`, {
      method: "PUT", body: JSON.stringify({ side, amountCents: cents, asOfDate: date.value }),
    });
    save.disabled = false;
    if (r.ok) {
      msg.className = "ob-msg ok";
      msg.textContent = cents ? `Saved: ${fmt(cents)} ${side === "PAY" ? "to pay" : "to collect"}.` : "Saved: no opening balance.";
    } else {
      msg.className = "ob-msg err";
      msg.textContent = r.json?.error || "Could not save.";
    }
  });
  host.append(box);
}
