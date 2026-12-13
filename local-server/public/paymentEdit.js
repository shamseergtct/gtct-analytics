import { askPrint } from "./printAsk.js?v=2";
import { createCreditPicker } from "./creditPick.js?v=1";
/**
 * Edit payment dialog (Orders → Details → "✏️ Edit payment").
 * Change how a paid order was paid: Cash / Bank / Credit or a split.
 * The amount stays the same; a reason is required; history is shown.
 */

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

const METHOD_LABEL = { CASH: "Cash", BANK: "Bank", CREDIT: "Credit", ADVANCE: "Advance" };
const REASONS = ["Wrong method", "Customer paid by card", "Moved to credit", "Paid cash, not credit"];

function newSubmissionId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function ensureDialog() {
  let dlg = document.getElementById("payment-edit-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog");
  dlg.id = "payment-edit-dialog";
  dlg.setAttribute("aria-labelledby", "pe-title");
  document.body.append(dlg);
  return dlg;
}

/**
 * @param {object} opts
 * @param {string} opts.orderId
 * @param {Function} opts.api (path, method, body) => {ok, status, json}
 * @param {Function} [opts.onDone] called after a successful change
 */
export async function openPaymentEdit(opts) {
  const { orderId, api } = opts;
  const dlg = ensureDialog();
  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  panel.append(el("p", "pe-loading", "Loading payment…"));
  if (!dlg.open) dlg.showModal();

  const [infoRes, bankRes] = await Promise.all([
    api(`/v1/orders/${encodeURIComponent(orderId)}/payment-edit`, "GET"),
    api("/v1/bank-accounts", "GET"),
  ]);
  if (!infoRes.ok) {
    const oldServer = infoRes.status === 404 && infoRes.json?.code !== "ORDER_NOT_FOUND";
    panel.replaceChildren(
      el(
        "p",
        "pe-error",
        oldServer
          ? "The POS server is running an older version. Restart the POS server, then try Edit payment again."
          : infoRes.json?.error || "Could not load the payment."
      )
    );
    const close = el("button", "btn ghost", "Close");
    close.type = "button";
    close.addEventListener("click", () => dlg.close());
    panel.append(close);
    return;
  }
  const info = infoRes.json;
  const accounts = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter(
    (a) => a.accountType === "OPERATIONAL" && a.isActive
  );
  const decimals = Number(info.currencyDecimals ?? 3);
  const factor = 10 ** decimals;
  const label = String(info.currencyLabel || "BD").replace(/:$/, "");
  const fmt = (cents) => `${label} ${(Number(cents || 0) / factor).toFixed(decimals)}`;
  const toCents = (text) => {
    const t = String(text || "").replace(/[^0-9.]/g, "");
    if (!t) return 0;
    const n = Math.round(Number(t) * factor);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  };
  const partText = (p) =>
    `${METHOD_LABEL[p.method] || p.method} ${fmt(p.cents)}${p.bank ? ` (${p.bank})` : ""}${p.customer ? ` (${p.customer})` : ""}`;
  const partsText = (parts) => (parts || []).map(partText).join(" + ") || "—";

  panel.replaceChildren();
  const head = el("header", "pe-head");
  const headMain = el("div", "");
  const tok = info.tokenNumber != null ? `Token ${String(info.tokenNumber).padStart(3, "0")} · ` : "";
  const title = el("h2", "pe-title", "Edit payment");
  title.id = "pe-title";
  headMain.append(title, el("p", "pe-sub", `${tok}${info.orderNumber} · ${fmt(info.recordedCents)}`));
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => dlg.close());
  head.append(headMain, x);
  panel.append(head);

  const now = el("div", "pe-now");
  now.append(el("span", "pe-now-label", "Now"), el("strong", "", partsText(info.current)));
  const when = info.currentAt ? new Date(info.currentAt) : null;
  const meta = [
    info.currentBy && `by ${info.currentBy}`,
    when && Number.isFinite(when.getTime()) && when.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }),
  ]
    .filter(Boolean)
    .join(" · ");
  if (meta) now.append(el("span", "pe-now-meta", meta));
  panel.append(now);

  if (!info.editable) {
    panel.append(el("p", "pe-blocked", info.blockReason || "This payment cannot be changed here."));
    appendHistory();
    const close = el("button", "btn ghost pe-full", "Close");
    close.type = "button";
    close.addEventListener("click", () => dlg.close());
    panel.append(close);
    return;
  }

  // ---- new payment ----
  // Credit goes to the order's customer; a walk-in bill picks one (or keeps its current one).
  let creditCustomer = info.customerId
    ? { customerId: info.customerId, name: info.customerName || "" }
    : info.creditCustomer || null;
  const form = el("div", "pe-form");
  form.append(el("p", "pe-label", "New payment"));
  const quick = el("div", "pe-quick");
  const rows = {};
  // Advance: only for the order's own customer, when he has advance (or this bill already uses it).
  const advanceMax = Number(info.advanceAvailableCents || 0);
  const methods = info.customerId && advanceMax > 0 ? ["CASH", "BANK", "CREDIT", "ADVANCE"] : ["CASH", "BANK", "CREDIT"];
  for (const m of methods) {
    if (m === "ADVANCE" && advanceMax < info.recordedCents) continue; // no "All advance" when it is not enough
    const b = el("button", "pe-quick-btn", `All ${METHOD_LABEL[m].toLowerCase()}`);
    b.type = "button";
    b.addEventListener("click", () => {
      for (const k of methods) rows[k].input.value = k === m ? (info.recordedCents / factor).toFixed(decimals) : "";
      paint();
    });
    quick.append(b);
  }
  form.append(quick);
  for (const m of methods) {
    const row = el("label", "pe-row");
    row.append(el("span", "pe-row-name", METHOD_LABEL[m]));
    const input = el("input", "pe-amount");
    input.type = "text";
    input.inputMode = "decimal";
    input.autocomplete = "off";
    input.placeholder = (0).toFixed(decimals);
    input.setAttribute("aria-label", `${METHOD_LABEL[m]} amount`);
    input.addEventListener("input", () => paint());
    row.append(input);
    rows[m] = { row, input };
    form.append(row);
    if (m === "BANK") {
      const bankRow = el("label", "pe-bank");
      bankRow.append(el("span", "", "Bank account"));
      const select = el("select", "");
      select.append(new Option("Select account", ""));
      for (const a of accounts) select.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
      if (accounts.length === 1) select.value = accounts[0].accountId;
      select.addEventListener("change", () => paint());
      bankRow.append(select);
      rows.BANK.select = select;
      rows.BANK.bankRow = bankRow;
      form.append(bankRow);
    }
    if (m === "ADVANCE") form.append(el("p", "pe-hint", `Advance available: ${fmt(advanceMax)}`));
  }
  const creditHint = el("p", "pe-hint", "");
  form.append(creditHint);
  const picker = info.customerId
    ? null
    : createCreditPicker({
        api,
        initial: creditCustomer,
        onChange: (c) => {
          creditCustomer = c;
          paint();
        },
      });
  if (picker) form.append(picker.node);
  const left = el("p", "pe-left", "");
  form.append(left);
  panel.append(form);

  // ---- reason ----
  const reasonBox = el("div", "pe-reason");
  reasonBox.append(el("p", "pe-label", "Reason"));
  const chips = el("div", "pe-chips");
  const reasonInput = el("input", "pe-reason-input");
  reasonInput.type = "text";
  reasonInput.maxLength = 200;
  reasonInput.placeholder = "Why is this payment changed?";
  reasonInput.addEventListener("input", () => paint());
  for (const r of REASONS) {
    const c = el("button", "pe-chip", r);
    c.type = "button";
    c.addEventListener("click", () => {
      reasonInput.value = r;
      paint();
    });
    chips.append(c);
  }
  reasonBox.append(chips, reasonInput);
  panel.append(reasonBox);


  const error = el("p", "pe-error", "");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const confirmLine = el("p", "pe-confirm", "");
  confirmLine.hidden = true;
  panel.append(error, confirmLine);

  // Admin: take every payment off the bill (back to Unpaid). Uses the reason above; tap twice.
  let unpaidArmed = false;
  const unpaidBtn = info.canMarkUnpaid ? el("button", "pe-unpaid", "Mark as unpaid") : null;
  if (unpaidBtn) {
    unpaidBtn.type = "button";
    unpaidBtn.addEventListener("click", async () => {
      if (busy) return;
      if (reasonInput.value.trim().length < 3) {
        error.hidden = false;
        error.textContent = "Write or pick a reason, then Mark as unpaid.";
        reasonInput.focus();
        return;
      }
      if (!unpaidArmed) {
        unpaidArmed = true;
        unpaidBtn.textContent = `Tap again: remove all payments (${partsText(info.current)})`;
        unpaidBtn.classList.add("is-armed");
        setTimeout(() => {
          if (!unpaidArmed || busy) return;
          unpaidArmed = false;
          unpaidBtn.textContent = "Mark as unpaid";
          unpaidBtn.classList.remove("is-armed");
        }, 5000);
        return;
      }
      busy = true;
      unpaidBtn.textContent = "Saving…";
      paint();
      const res = await api(`/v1/orders/${encodeURIComponent(orderId)}/mark-unpaid`, "POST", {
        version: info.version, reason: reasonInput.value.trim(),
      });
      busy = false;
      if (!res.ok) {
        unpaidArmed = false;
        unpaidBtn.textContent = "Mark as unpaid";
        unpaidBtn.classList.remove("is-armed");
        paint();
        error.hidden = false;
        error.textContent = res.json?.error || "The bill was not changed.";
        return;
      }
      panel.replaceChildren(
        el("h2", "pe-title", "Bill is unpaid now"),
        el("p", "pe-done", `${partsText(res.json.oldParts)} → Unpaid. It is back in Pending payments.`)
      );
      const ok = el("button", "btn primary pe-full", "Done");
      ok.type = "button";
      ok.addEventListener("click", () => dlg.close());
      panel.append(ok);
      if (typeof opts.onDone === "function") await opts.onDone();
    });
    panel.append(unpaidBtn);
  }

  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (confirming) {
      confirming = false;
      paint();
    } else dlg.close();
  });
  const go = el("button", "btn primary", "Review change");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(actions);
  appendHistory();

  let confirming = false;
  let busy = false;

  function amounts() {
    return {
      CASH: toCents(rows.CASH.input.value),
      BANK: toCents(rows.BANK.input.value),
      CREDIT: toCents(rows.CREDIT.input.value),
      ADVANCE: rows.ADVANCE ? toCents(rows.ADVANCE.input.value) : 0,
    };
  }
  function newParts(a) {
    const out = [];
    if (a.CASH) out.push({ method: "CASH", cents: a.CASH });
    if (a.BANK) {
      const opt = rows.BANK.select.selectedOptions[0];
      out.push({ method: "BANK", cents: a.BANK, bank: opt && opt.value ? opt.textContent.split(" · ")[0] : "" });
    }
    if (a.CREDIT) out.push({ method: "CREDIT", cents: a.CREDIT, customer: creditCustomer?.name || "" });
    if (a.ADVANCE) out.push({ method: "ADVANCE", cents: a.ADVANCE });
    return out;
  }
  function problem() {
    const a = amounts();
    if ([a.CASH, a.BANK, a.CREDIT, a.ADVANCE].some((n) => Number.isNaN(n))) return "Check the amounts.";
    const total = a.CASH + a.BANK + a.CREDIT + a.ADVANCE;
    if (total !== info.recordedCents) return "";
    if (a.ADVANCE > advanceMax) return `Only ${fmt(advanceMax)} advance is available.`;
    if (a.BANK && !rows.BANK.select.value) return "Select a bank account.";
    if (a.CREDIT && !creditCustomer) return "Select a customer for the credit.";
    const same = JSON.stringify(newParts(a).map((p) => [p.method, p.cents])) ===
      JSON.stringify((info.current || []).map((p) => [p.method, p.cents]));
    const newCreditOwner =
      a.CREDIT && !info.customerId && creditCustomer?.customerId !== (info.creditCustomer?.customerId || "");
    if (same && !newCreditOwner && !(a.BANK && (info.current || []).some((p) => p.method === "BANK"))) return "This is the same as the current payment.";
    if (reasonInput.value.trim().length < 3) return "Write or pick a reason.";
    return "";
  }
  function paint() {
    const a = amounts();
    const total = [a.CASH, a.BANK, a.CREDIT, a.ADVANCE].reduce((n, v) => n + (Number.isNaN(v) ? 0 : v), 0);
    const diff = info.recordedCents - total;
    rows.BANK.bankRow.hidden = !a.BANK;
    const wantsCredit = Boolean(a.CREDIT) && !Number.isNaN(a.CREDIT);
    if (picker) picker.node.hidden = !wantsCredit;
    creditHint.hidden = !wantsCredit || !creditCustomer;
    creditHint.textContent = creditCustomer ? `Credit goes to ${creditCustomer.name || "this customer"}.` : "";
    left.textContent = diff === 0 ? `✓ ${fmt(total)} — matches` : diff > 0 ? `Still to place: ${fmt(diff)}` : `Too much by ${fmt(-diff)}`;
    left.classList.toggle("is-ok", diff === 0);
    const p = diff === 0 ? problem() : "";
    go.disabled = busy || diff !== 0 || Boolean(p);
    // "Same as now" only greys out Review change; no red message (it confused Mark as unpaid).
    const quiet = p === "This is the same as the current payment.";
    error.hidden = !(diff === 0 && p) || quiet;
    error.textContent = diff === 0 && !quiet ? p : "";
    if (confirming && !go.disabled) {
      confirmLine.hidden = false;
      confirmLine.textContent = `Change ${partsText(info.current)} → ${partsText(newParts(a))}?`;
      go.textContent = "Yes, change payment";
      cancel.textContent = "Back";
    } else {
      confirming = false;
      confirmLine.hidden = true;
      go.textContent = "Review change";
      cancel.textContent = "Cancel";
    }
    for (const el2 of [...form.querySelectorAll("input, select, button"), reasonInput, ...chips.querySelectorAll("button")]) {
      el2.disabled = busy || confirming;
    }
  }

  go.addEventListener("click", async () => {
    if (!confirming) {
      confirming = true;
      paint();
      return;
    }
    if (busy) return;
    busy = true;
    go.textContent = "Saving…";
    paint();
    go.textContent = "Saving…";
    const a = amounts();
    const res = await api(`/v1/orders/${encodeURIComponent(orderId)}/payment-edit`, "POST", {
      version: info.version,
      reason: reasonInput.value.trim(),
      cashCents: a.CASH,
      bankCents: a.BANK,
      creditCents: a.CREDIT,
      bankAccountId: a.BANK ? rows.BANK.select.value : undefined,
      creditCustomerId: a.CREDIT ? creditCustomer?.customerId : undefined,
      advanceCents: a.ADVANCE || 0,
      advanceCustomerId: a.ADVANCE ? info.customerId : undefined,
      currencyCode: info.currencyCode,
      printCashier: false, // asked after saving
      submissionId: newSubmissionId(),
    });
    busy = false;
    if (!res.ok) {
      confirming = false;
      paint();
      error.hidden = false;
      error.textContent = res.json?.error || "Payment was not changed.";
      return;
    }
    const printNote = res.json?.cashierPrint && res.json.cashierPrint.ok === false
      ? ` Receipt not printed: ${res.json.cashierPrint.error || "printer problem"}.`
      : "";
    panel.replaceChildren(
      el("h2", "pe-title", "Payment changed"),
      el("p", "pe-done", `${partsText(res.json.oldParts)} → ${partsText(res.json.newParts)}`),
      ...(printNote ? [el("p", "pe-error", printNote.trim())] : [])
    );
    const ok = el("button", "btn primary pe-full", "Done");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    panel.append(ok);
    const answer = await askPrint({ title: "Payment changed", question: "Print the corrected bill?" });
    if (answer) {
      const pr = await api(`/v1/orders/${encodeURIComponent(orderId)}/print-now`, "POST", { bill: true });
      if (!pr.ok) panel.insertBefore(el("p", "pe-error", `Bill not printed: ${pr.json?.error || "printer problem"}`), ok);
    }
    if (typeof opts.onDone === "function") await opts.onDone();
  });

  // start with the current split filled in
  for (const p of info.current || []) {
    if (rows[p.method]) rows[p.method].input.value = (p.cents / factor).toFixed(decimals);
  }
  paint();

  function appendHistory() {
    if (!info.history?.length) return;
    const box = el("details", "pe-history");
    box.append(el("summary", "", `Changes (${info.history.length})`));
    const list = el("ul", "");
    for (const h of info.history) {
      const at = new Date(h.at);
      const time = Number.isFinite(at.getTime())
        ? at.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
        : "";
      const li = el("li", "");
      li.append(
        el("strong", "", `${partsText(h.oldParts)} → ${h.newParts?.length ? partsText(h.newParts) : "Unpaid"}`),
        el("span", "", [h.by, time, h.reason].filter(Boolean).join(" · "))
      );
      list.append(li);
    }
    box.append(list);
    panel.append(box);
  }
}
