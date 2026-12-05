/**
 * Whole-bill discount window: % or fixed amount, any value, reason required.
 *
 * openDiscount({
 *   itemsCents,            goods before discount (delivery not included)
 *   current,               { type, value, reason, note } or null
 *   money: { label, decimals },
 *   title, sub,
 *   onApply: async (discount|null) => ({ ok, error })   null = remove
 * })
 */

const REASONS = ["Regular customer", "Staff", "Complaint", "Owner/Manager", "Other"];

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureDialog() {
  // Pages that do not already load the payment-window styles get them here.
  if (![...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => /paymentEdit\.css/.test(l.href))) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/paymentEdit.css?v=8";
    document.head.append(link);
  }
  let dlg = document.getElementById("discount-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog");
  dlg.id = "discount-dialog";
  dlg.setAttribute("aria-labelledby", "dc-title");
  document.body.append(dlg);
  return dlg;
}

/** Same rounding as the server: % of the items, never more than the items. */
export function discountCentsFor(discount, itemsCents) {
  if (!discount?.type) return 0;
  const goods = Math.max(0, Number(itemsCents) || 0);
  const v = Number(discount.value) || 0;
  if (v <= 0) return 0;
  if (discount.type === "PERCENT") return Math.min(goods, Math.floor((goods * Math.min(v, 10000) + 5000) / 10000));
  return Math.min(goods, v);
}

export function discountLabel(discount) {
  if (!discount?.type) return "";
  return discount.type === "PERCENT" ? `${trimPct(discount.value)}%` : "";
}

function trimPct(bps) {
  return (Number(bps || 0) / 100).toFixed(2).replace(/\.?0+$/, "");
}

export function openDiscount(opts) {
  const dlg = ensureDialog();
  const decimals = Number(opts.money?.decimals ?? 3);
  const factor = 10 ** decimals;
  const label = String(opts.money?.label || "BD").replace(/:$/, "");
  const fmt = (c) => `${label} ${(Number(c || 0) / factor).toFixed(decimals)}`;
  const items = Math.max(0, Number(opts.itemsCents) || 0);
  const cur = opts.current?.type ? opts.current : null;

  let type = cur?.type || "PERCENT";
  let reason = cur?.reason || "";
  let busy = false;

  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);

  const head = el("header", "pe-head");
  const hm = el("div", "");
  const t = el("h2", "pe-title", opts.title || "🏷 Discount");
  t.id = "dc-title";
  hm.append(t);
  if (opts.sub) hm.append(el("p", "pe-sub", opts.sub));
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  head.append(hm, x);
  panel.append(head);

  // % or fixed amount
  const modes = el("div", "pc-methods dc-modes");
  const radios = {};
  for (const [value, text] of [["PERCENT", "%  Percent"], ["AMOUNT", `Fixed amount`]]) {
    const lab = el("label", "");
    const r = el("input", "");
    r.type = "radio";
    r.name = "dc-type";
    r.value = value;
    r.checked = type === value;
    r.addEventListener("change", () => {
      if (!r.checked) return;
      type = value;
      input.value = "";
      paintMode();
      update();
      input.focus();
    });
    radios[value] = r;
    lab.append(r, el("span", "", text));
    modes.append(lab);
  }
  panel.append(modes);

  const row = el("div", "pe-row");
  const rowName = el("span", "pe-row-name", "");
  const input = el("input", "pe-amount");
  input.inputMode = "decimal";
  input.autocomplete = "off";
  const unit = el("span", "dc-unit", "");
  row.append(rowName, input, unit);
  panel.append(row);
  if (cur) input.value = cur.type === "PERCENT" ? trimPct(cur.value) : (Number(cur.value) / factor).toFixed(decimals);

  // Reason (required) + note
  const reasonBox = el("div", "pe-reason");
  reasonBox.append(el("p", "pe-label", "Reason (required)"));
  const chips = el("div", "pe-chips");
  const chipBtns = [];
  for (const r of REASONS) {
    const b = el("button", "pe-chip", r);
    b.type = "button";
    b.addEventListener("click", () => {
      reason = r;
      paintChips();
      update();
    });
    chipBtns.push(b);
    chips.append(b);
  }
  const note = el("input", "pe-reason-input");
  note.placeholder = "Note (optional — required for Other)";
  note.maxLength = 200;
  note.value = cur?.note || "";
  note.addEventListener("input", update);
  reasonBox.append(chips, note);
  panel.append(reasonBox);
  if (reason && !REASONS.includes(reason)) {
    // A reason typed before (e.g. from another screen) shows as the note.
    note.value = note.value || reason;
    reason = "Other";
  }

  // Preview
  const preview = el("div", "pe-now dc-preview");
  panel.append(preview);
  const err = el("p", "pe-error");
  err.hidden = true;
  panel.append(err);

  const actions = el("div", "pe-actions");
  const removeBtn = el("button", "btn ghost", "Remove discount");
  removeBtn.type = "button";
  removeBtn.hidden = !cur;
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const apply = el("button", "btn primary", "Apply discount");
  apply.type = "button";
  actions.append(cur ? removeBtn : cancel, apply);
  panel.append(actions);

  function readValue() {
    const raw = String(input.value || "").replace(/[^0-9.]/g, "");
    if (!raw) return 0;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return type === "PERCENT" ? Math.round(n * 100) : Math.round(n * factor);
  }
  function paintMode() {
    rowName.textContent = type === "PERCENT" ? "Discount %" : "Discount";
    unit.textContent = type === "PERCENT" ? "%" : label;
    input.placeholder = type === "PERCENT" ? "e.g. 10" : `e.g. ${(0.5).toFixed(decimals)}`;
  }
  function paintChips() {
    chipBtns.forEach((b) => b.classList.toggle("is-on", b.textContent === reason));
  }
  function current() {
    const value = readValue();
    const finalReason = reason === "Other" ? note.value.trim().slice(0, 60) || "" : reason;
    return { type, value, reason: finalReason, note: reason === "Other" ? "" : note.value.trim() };
  }
  function problem(d) {
    if (!d.value) return "Enter the discount.";
    if (d.type === "PERCENT" && d.value > 10000) return "Discount cannot be more than 100%.";
    if (!reason) return "Choose a reason.";
    if (reason === "Other" && !d.reason) return "Type the reason in the note box.";
    return "";
  }
  function update() {
    const d = current();
    const off = discountCentsFor(d, items);
    preview.replaceChildren();
    const line = (k, v, cls = "") => {
      const r = el("div", `dc-line ${cls}`);
      r.append(el("span", "", k), el("strong", "", v));
      preview.append(r);
    };
    line("Items", fmt(items));
    line(`Discount${d.type === "PERCENT" && d.value ? ` ${trimPct(d.value)}%` : ""}`, `− ${fmt(off)}`, "dc-off");
    line("Items after discount", fmt(items - off), "dc-new");
    if (d.type === "AMOUNT" && d.value > items) preview.append(el("p", "pe-hint", "More than the items — the discount is the full items amount."));
    preview.append(el("p", "pe-hint", "VAT is worked out again on the new amount. Delivery charge is not discounted."));
    const p = problem(d);
    apply.disabled = busy || Boolean(p);
    apply.textContent = off > 0 ? `Apply − ${fmt(off)}` : "Apply discount";
  }

  async function send(discount) {
    busy = true;
    apply.disabled = true;
    removeBtn.disabled = true;
    err.hidden = true;
    let res;
    try {
      res = await opts.onApply(discount);
    } catch (e) {
      res = { ok: false, error: e?.message || "Could not save the discount." };
    }
    busy = false;
    removeBtn.disabled = false;
    if (res?.ok) {
      dlg.close();
      return;
    }
    err.hidden = false;
    err.textContent = res?.error || "Could not save the discount.";
    update();
  }

  input.addEventListener("input", update);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !apply.disabled) {
      e.preventDefault();
      apply.click();
    }
  });
  apply.addEventListener("click", () => {
    const d = current();
    if (problem(d)) return;
    void send(d);
  });
  removeBtn.addEventListener("click", () => void send(null));

  paintMode();
  paintChips();
  update();
  if (!dlg.open) dlg.showModal();
  setTimeout(() => input.focus(), 30);
}
