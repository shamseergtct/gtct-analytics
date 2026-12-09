import { askPrint } from "./printAsk.js?v=2";
/**
 * 💰 Receive payment — a credit customer pays (part of) their credit.
 * Oldest bills first, or only the bills you tick. Cash / Bank / Split.
 */

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function newSubmissionId() {
  if (globalThis.crypto?.randomUUID) return `rc_${crypto.randomUUID()}`;
  return `rc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function ensureDialog() {
  let dlg = document.getElementById("credit-receipt-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog cr-dialog");
  dlg.id = "credit-receipt-dialog";
  dlg.setAttribute("aria-labelledby", "cr-title");
  document.body.append(dlg);
  return dlg;
}

/**
 * @param {object} opts
 * @param {string} opts.customerId
 * @param {string[]} [opts.orderIds] bills to tick at start
 * @param {Function} opts.api (path, method, body) => {ok,status,json}
 * @param {boolean} [opts.isAdmin] can cancel receipts
 * @param {Function} [opts.onDone]
 */
function shortDate(d) {
  const t = new Date(`${d}T12:00:00`);
  return Number.isFinite(t.getTime()) ? t.toLocaleDateString([], { day: "numeric", month: "short" }) : d || "";
}

export async function openCreditReceipt(opts) {
  const { customerId, api } = opts;
  const dlg = ensureDialog();
  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  panel.append(el("p", "pe-loading", "Loading…"));
  if (!dlg.open) dlg.showModal();

  const [infoRes, bankRes] = await Promise.all([
    api(`/v1/customers/${encodeURIComponent(customerId)}/credit`, "GET"),
    api("/v1/bank-accounts", "GET"),
  ]);
  if (!infoRes.ok) {
    const msg =
      infoRes.status === 404 && !infoRes.json?.code
        ? "The POS server is running an older version. Restart the POS server, then try again."
        : infoRes.json?.error || "Could not load the customer's credit.";
    panel.replaceChildren(el("p", "pe-error", msg));
    const c = el("button", "btn ghost pe-full", "Close");
    c.type = "button";
    c.addEventListener("click", () => dlg.close());
    panel.append(c);
    return;
  }
  const info = infoRes.json;
  const accounts = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
  const decimals = Number(info.currencyDecimals ?? 3);
  const factor = 10 ** decimals;
  const label = String(info.currencyLabel || info.currencyCode || "BD").replace(/:$/, "");
  const fmt = (c) => `${label} ${(Number(c || 0) / factor).toFixed(decimals)}`;
  const toCents = (t) => {
    const v = String(t || "").replace(/[^0-9.]/g, "");
    if (!v) return 0;
    const n = Math.round(Number(v) * factor);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  };
  const tokenText = (b) => (b.tokenNumber != null ? `#${String(b.tokenNumber).padStart(3, "0")} · ` : "");

  panel.replaceChildren();
  const head = el("header", "pe-head");
  const hm = el("div", "");
  const t = el("h2", "pe-title", "Receive payment");
  t.id = "cr-title";
  hm.append(t, el("p", "pe-sub", [info.customer.customerCode, info.customer.name, info.customer.phone].filter(Boolean).join(" · ")));
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  head.append(hm, x);
  panel.append(head);

  const due = el("div", "pc-due");
  due.append(el("span", "", `Credit due · ${info.openBills.length} bill${info.openBills.length === 1 ? "" : "s"}`), el("strong", "", fmt(info.totalOpenCents)));
  panel.append(due);

  let busy = false;
  if (!info.openBills.length) {
    panel.append(el("p", "pe-hint", "This customer has no open credit."));
  }

  // Bills (tick to pay only these; none ticked = oldest first)
  const ticked = new Set((opts.orderIds || []).filter((id) => info.openBills.some((b) => b.orderId === id)));
  const billsBox = el("div", "cr-bills");
  billsBox.hidden = !ticked.size;
  for (const b of info.openBills) {
    const wrap = el("div", "cr-bill-wrap");
    const row = el("div", "cr-bill");
    const cbLabel = el("label", "cr-bill-tick");
    const cb = el("input", "");
    cb.type = "checkbox";
    cb.checked = ticked.has(b.orderId);
    cb.setAttribute("aria-label", `Pay ${b.orderNumber}`);
    cb.addEventListener("change", () => {
      if (cb.checked) ticked.add(b.orderId);
      else ticked.delete(b.orderId);
      syncAmount();
    });
    cbLabel.append(cb);
    const open = el("button", "cr-bill-open");
    open.type = "button";
    open.append(el("span", "cr-bill-name", `${tokenText(b)}${shortDate(b.businessDate)} · ${b.orderNumber}`), el("strong", "cr-bill-amt", fmt(b.openCents)), el("span", "cr-bill-caret", "▸"));
    const detail = el("div", "cr-bill-detail");
    detail.hidden = true;
    open.addEventListener("click", async () => {
      detail.hidden = !detail.hidden;
      open.querySelector(".cr-bill-caret").textContent = detail.hidden ? "▸" : "▾";
      if (detail.hidden || detail.dataset.loaded) return;
      detail.dataset.loaded = "1";
      detail.replaceChildren(el("p", "pe-loading", "Loading bill…"));
      const res = await api(`/v1/order-monitor/${encodeURIComponent(b.orderId)}`, "GET");
      const o = res.ok ? res.json?.order : null;
      if (!o) {
        detail.replaceChildren(el("p", "pe-error", res.json?.error || "Could not load the bill."));
        return;
      }
      const items = el("ul", "cr-bill-items");
      for (const l of o.lines || []) {
        const li = el("li", "");
        const name = [l.itemName, l.variantName].filter(Boolean).join(" · ");
        li.append(el("span", "", `${l.quantity} × ${name}`), el("span", "", fmt(l.lineTotalCents)));
        items.append(li);
      }
      const sums = el("ul", "cr-bill-items cr-bill-sums");
      for (const [k, v] of [
        ["Bill total", b.totalCents],
        ["On credit", b.creditCents],
        ["Already collected", b.receivedCents],
        ["Still due", b.openCents],
      ]) {
        const li = el("li", k === "Still due" ? "is-due" : "");
        li.append(el("span", "", k), el("span", "", fmt(v)));
        sums.append(li);
      }
      detail.replaceChildren(
        el("p", "pe-sub", [o.orderTypeName, o.createdAt ? new Date(o.createdAt).toLocaleString([], { hour12: false }) : ""].filter(Boolean).join(" · ")),
        items,
        sums
      );
    });
    row.append(cbLabel, open);
    wrap.append(row, detail);
    billsBox.append(wrap);
  }
  if (info.openBills.length) {
    const toggle = el("button", "cr-bills-toggle");
    toggle.type = "button";
    const paintToggle = () => {
      toggle.textContent = `📄 Credit bills (${info.openBills.length}) ${billsBox.hidden ? "▸" : "▾"}${ticked.size ? ` · ${ticked.size} ticked` : ""}`;
    };
    toggle.addEventListener("click", () => {
      billsBox.hidden = !billsBox.hidden;
      paintToggle();
    });
    paintToggle();
    billsBox.addEventListener("change", paintToggle);
    panel.append(toggle, billsBox);
  }

  const methods = el("div", "pc-methods");
  for (const [value, text] of [["CASH", "Cash"], ["BANK", "Bank"], ["SPLIT", "Split"]]) {
    const lab = el("label", "");
    const r = el("input", "");
    r.type = "radio";
    r.name = "cr-method";
    r.value = value;
    if (value === "CASH") r.checked = true;
    r.addEventListener("change", () => paint());
    lab.append(r, el("span", "", text));
    methods.append(lab);
  }
  const amountRow = el("label", "pe-row");
  amountRow.append(el("span", "pe-row-name", "Amount"));
  const amount = el("input", "pe-amount");
  amount.inputMode = "decimal";
  amount.autocomplete = "off";
  amountRow.append(amount);
  const cashRow = el("label", "pe-row");
  cashRow.append(el("span", "pe-row-name", "Cash"));
  const cashIn = el("input", "pe-amount");
  cashIn.inputMode = "decimal";
  cashRow.append(cashIn);
  const bankAmtRow = el("label", "pe-row");
  bankAmtRow.append(el("span", "pe-row-name", "Bank"));
  const bankIn = el("input", "pe-amount");
  bankIn.inputMode = "decimal";
  bankAmtRow.append(bankIn);
  const bankRow = el("label", "pe-bank");
  bankRow.append(el("span", "", "Bank account"));
  const bankSel = el("select", "");
  bankSel.append(new Option("Select account", ""));
  for (const a of accounts) bankSel.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
  if (accounts.length === 1) bankSel.value = accounts[0].accountId;
  bankRow.append(bankSel);
  // Customer advance: take (part of) the payment from it.
  const advAvail = Math.max(0, Number(info.advanceCents || 0));
  const advRow = el("label", "pe-print cr-adv");
  advRow.append(el("span", "", `💰 Use advance · available ${fmt(advAvail)}`));
  const advSw = el("input", "");
  advSw.type = "checkbox";
  advSw.setAttribute("role", "switch");
  advRow.append(advSw);
  advRow.hidden = !(advAvail > 0);
  const advAmtRow = el("label", "pe-row");
  advAmtRow.append(el("span", "pe-row-name", "From advance"));
  const advIn = el("input", "pe-amount");
  advIn.inputMode = "decimal";
  advIn.autocomplete = "off";
  advAmtRow.append(advIn);
  advAmtRow.hidden = true;
  const noteIn = el("input", "pe-reason-input");
  noteIn.placeholder = "Note (optional)";
  noteIn.maxLength = 200;
  const error = el("p", "pe-error", "");
  error.hidden = true;
  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const go = el("button", "btn primary", "");
  go.type = "button";
  actions.append(cancel, go);
  if (info.openBills.length) panel.append(advRow, advAmtRow, methods, amountRow, cashRow, bankAmtRow, bankRow, noteIn, error, actions);
  else panel.append(actions);

  // Admin: give the customer's advance back (cash or bank).
  if (opts.isAdmin && advAvail > 0) {
    const box = el("details", "pe-history cr-adv-return");
    box.append(el("summary", "", `💵 Give advance back · available ${fmt(advAvail)}`));
    const how = el("div", "pc-methods");
    for (const [value, text] of [["CASH", "Cash"], ["BANK", "Bank"]]) {
      const lab = el("label", "");
      const r = el("input", "");
      r.type = "radio";
      r.name = "cr-adv-how";
      r.value = value;
      if (value === "CASH") r.checked = true;
      if (value === "BANK" && !accounts.length) r.disabled = true;
      lab.append(r, el("span", "", text));
      how.append(lab);
    }
    const rBankRow = el("label", "pe-bank");
    rBankRow.append(el("span", "", "Bank account"));
    const rBank = el("select", "");
    rBank.append(new Option("Select account", ""));
    for (const a of accounts) rBank.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
    if (accounts.length === 1) rBank.value = accounts[0].accountId;
    rBankRow.append(rBank);
    rBankRow.hidden = true;
    const rAmtRow = el("label", "pe-row");
    rAmtRow.append(el("span", "pe-row-name", "Amount"));
    const rAmt = el("input", "pe-amount");
    rAmt.inputMode = "decimal";
    rAmt.autocomplete = "off";
    rAmt.value = (advAvail / factor).toFixed(decimals);
    rAmtRow.append(rAmt);
    const rNote = el("input", "pe-reason-input");
    rNote.placeholder = "Note (optional)";
    rNote.maxLength = 200;
    const rErr = el("p", "pe-error", "");
    rErr.hidden = true;
    const rGo = el("button", "btn primary pe-full", "Give back");
    rGo.type = "button";
    const rHow = () => box.querySelector('input[name="cr-adv-how"]:checked')?.value || "CASH";
    how.addEventListener("change", () => { rBankRow.hidden = rHow() !== "BANK"; });
    let rSub = `advret_${newSubmissionId()}`;
    rGo.addEventListener("click", async () => {
      const cents = toCents(rAmt.value);
      const byBank = rHow() === "BANK";
      rErr.hidden = false;
      if (Number.isNaN(cents) || cents <= 0) { rErr.textContent = "Enter the amount to give back."; return; }
      if (cents > advAvail) { rErr.textContent = `More than the advance (${fmt(advAvail)}).`; return; }
      if (byBank && !rBank.value) { rErr.textContent = "Select the bank account."; return; }
      rErr.hidden = true;
      rGo.disabled = true;
      const res = await api(`/v1/customers/${encodeURIComponent(customerId)}/advance/return`, "POST", {
        submissionId: rSub,
        cashCents: byBank ? 0 : cents,
        bankCents: byBank ? cents : 0,
        bankAccountId: byBank ? rBank.value : undefined,
        note: rNote.value.trim(),
      });
      rGo.disabled = false;
      if (!res.ok) {
        if (res.status > 0) rSub = `advret_${newSubmissionId()}`;
        rErr.hidden = false;
        rErr.textContent = res.json?.error || "Could not save.";
        return;
      }
      const pay = res.json?.payment;
      if (pay?.paymentId) {
        const answer = await askPrint({ title: `Payment ${pay.paymentNo} saved`, question: "Print the voucher?" });
        if (answer) await api(`/v1/advance-payments/${encodeURIComponent(pay.paymentId)}/print`, "POST", {});
      }
      if (typeof opts.onDone === "function") await opts.onDone();
      void openCreditReceipt(opts);
    });
    box.append(how, rBankRow, rAmtRow, rNote, rErr, rGo);
    panel.append(box);
  }

  // Recent receipts (admin can cancel)
  if (info.receipts?.length) {
    const hist = el("details", "pe-history");
    hist.append(el("summary", "", `Receipts (${info.receipts.length})`));
    const ul = el("ul", "");
    for (const r of info.receipts) {
      const li = el("li", r.status === "ACTIVE" ? "" : "cr-cancelled");
      const when = new Date(r.createdAt);
      li.append(
        el("strong", "", `${r.receiptNo} · ${fmt(r.totalCents)}${r.status === "ACTIVE" ? "" : " · CANCELLED"}`),
        el("span", "", [
          Number.isFinite(when.getTime()) ? when.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : r.businessDate,
          r.cashCents ? `Cash ${fmt(r.cashCents)}` : "",
          r.bankCents ? `Bank ${fmt(r.bankCents)}${r.bankShort ? ` (${r.bankShort})` : ""}` : "",
          r.advanceCents ? `Advance ${fmt(r.advanceCents)}` : "",
          r.createdBy,
          r.cancelReason ? `Cancelled: ${r.cancelReason}` : "",
        ].filter(Boolean).join(" · "))
      );
      if (opts.isAdmin && r.status === "ACTIVE") {
        const cx = el("button", "pe-chip", "Cancel receipt");
        cx.type = "button";
        cx.addEventListener("click", async () => {
          const reason = window.prompt(`Cancel ${r.receiptNo}? Write the reason:`);
          if (!reason || reason.trim().length < 3) return;
          const res = await api(`/v1/credit-receipts/${encodeURIComponent(r.receiptId)}/cancel`, "POST", { reason: reason.trim() });
          if (!res.ok) {
            window.alert(res.json?.error || "Could not cancel the receipt.");
            return;
          }
          if (typeof opts.onDone === "function") await opts.onDone();
          void openCreditReceipt(opts);
        });
        li.append(cx);
      }
      ul.append(li);
    }
    hist.append(ul);
    panel.append(hist);
  }

  const method = () => panel.querySelector('input[name="cr-method"]:checked')?.value || "CASH";
  const tickedDue = () =>
    ticked.size ? info.openBills.filter((b) => ticked.has(b.orderId)).reduce((n, b) => n + b.openCents, 0) : info.totalOpenCents;
  function syncAmount() {
    const adv = advSw.checked ? Math.min(advAvail, tickedDue()) : 0;
    advIn.value = (adv / factor).toFixed(decimals);
    amount.value = (Math.max(0, tickedDue() - adv) / factor).toFixed(decimals);
    paint();
  }
  function advCents() {
    return advSw.checked ? toCents(advIn.value) : 0;
  }
  function parts() {
    const m = method();
    const adv = advCents();
    if (m === "SPLIT") return { cash: toCents(cashIn.value), bank: toCents(bankIn.value), adv };
    const a = toCents(amount.value);
    return m === "CASH" ? { cash: a, bank: 0, adv } : { cash: 0, bank: a, adv };
  }
  advSw.addEventListener("change", () => {
    advAmtRow.hidden = !advSw.checked;
    syncAmount();
  });
  advIn.addEventListener("input", () => {
    // Cash / bank gets the rest of the due.
    const adv = advCents();
    if (!Number.isNaN(adv) && method() !== "SPLIT") amount.value = (Math.max(0, tickedDue() - adv) / factor).toFixed(decimals);
    paint();
  });
  function paint() {
    const m = method();
    amountRow.hidden = m === "SPLIT";
    cashRow.hidden = m !== "SPLIT";
    bankAmtRow.hidden = m !== "SPLIT";
    const p = parts();
    bankRow.hidden = !(p.bank > 0 || m === "BANK");
    const total = (Number.isNaN(p.cash) ? 0 : p.cash) + (Number.isNaN(p.bank) ? 0 : p.bank) + (Number.isNaN(p.adv) ? 0 : p.adv);
    let problem = "";
    if (Number.isNaN(p.cash) || Number.isNaN(p.bank) || Number.isNaN(p.adv)) problem = "Check the amounts.";
    else if (total <= 0) problem = "Enter the amount received.";
    else if (p.adv > advAvail) problem = `More than the advance (${fmt(advAvail)}).`;
    else if (total > tickedDue()) problem = `More than the credit due (${fmt(tickedDue())}).`;
    else if (p.bank > 0 && !bankSel.value) problem = "Select a bank account.";
    go.disabled = busy || Boolean(problem);
    error.hidden = !problem || total <= 0;
    error.textContent = problem;
    go.textContent = busy ? "Saving…" : `Receive ${fmt(total)}`;
  }
  for (const i of [amount, cashIn, bankIn]) i.addEventListener("input", paint);
  bankSel.addEventListener("change", paint);
  if (info.openBills.length) syncAmount();
  else go.hidden = true;

  // One id for this dialog so a lost-response retry does not collect twice.
  let submissionId = newSubmissionId();
  go.addEventListener("click", async () => {
    if (busy) return;
    const p = parts();
    busy = true;
    paint();
    const res = await api(`/v1/customers/${encodeURIComponent(customerId)}/credit-receipts`, "POST", {
      submissionId,
      cashCents: p.cash,
      bankCents: p.bank,
      advanceCents: p.adv || undefined,
      bankAccountId: p.bank ? bankSel.value : undefined,
      orderIds: ticked.size ? info.openBills.filter((b) => ticked.has(b.orderId)).map((b) => b.orderId) : undefined,
      note: noteIn.value.trim(),
      print: false, // asked after saving
    });
    busy = false;
    if (!res.ok) {
      // Definitive rejection: allow a new attempt. Ambiguous network failure keeps the same id.
      if (res.status > 0) submissionId = newSubmissionId();
      paint();
      error.hidden = false;
      error.textContent = res.json?.error || "Payment was not recorded.";
      return;
    }
    const r = res.json;
    const rc = r.receipt;
    const paid = el("ul", "cr-bill-items cr-bill-sums");
    for (const [k, v] of [
      ["Credit due before", info.totalOpenCents],
      ...(rc.cashCents ? [["Cash", rc.cashCents]] : []),
      ...(rc.bankCents ? [[`Bank${rc.bankShort ? ` (${rc.bankShort})` : ""}`, rc.bankCents]] : []),
      ...(rc.advanceCents ? [["From advance", rc.advanceCents]] : []),
      ["Total received", rc.totalCents],
      ["Balance still due", r.balance],
      ...(advAvail ? [["Advance left", Math.max(0, advAvail - (rc.advanceCents || 0))]] : []),
    ]) {
      const li = el("li", k === "Balance still due" ? (r.balance > 0 ? "is-due" : "is-clear") : k === "Total received" ? "is-total" : "");
      li.append(el("span", "", k), el("span", "", fmt(v)));
      paid.append(li);
    }
    const billsPaid = el("ul", "cr-bill-items");
    for (const l of rc.lines || []) {
      const li = el("li", "");
      li.append(el("span", "", `${l.tokenNumber != null ? `#${String(l.tokenNumber).padStart(3, "0")} · ` : ""}${l.orderNumber} · ${l.businessDate}`), el("span", "", fmt(l.amountCents)));
      billsPaid.append(li);
    }
    panel.replaceChildren(
      el("h2", "pe-title", `Receipt ${rc.receiptNo}`),
      el("p", "pe-sub", [info.customer.customerCode, info.customer.name, info.customer.phone].filter(Boolean).join(" · ")),
      paid,
      el("p", "pe-label", "Bills paid"),
      billsPaid,
      ...(r.print && r.print.ok === false ? [el("p", "pe-error", `Receipt not printed: ${r.print.error}`)] : [])
    );
    const printBtn = el("button", "btn ghost pe-full", "🖨 Print receipt");
    printBtn.type = "button";
    printBtn.addEventListener("click", async () => {
      printBtn.disabled = true;
      const pr = await api(`/v1/credit-receipts/${encodeURIComponent(rc.receiptId)}/print`, "POST", {});
      printBtn.disabled = false;
      printBtn.textContent = pr.ok ? "✓ Sent to printer · Print again" : pr.json?.error || "Could not print";
    });
    panel.append(printBtn);
    const ok = el("button", "btn primary pe-full", "Done");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    panel.append(ok);
    const answer = await askPrint({ title: `Receipt ${rc.receiptNo} saved`, question: "Print the receipt?" });
    if (answer) {
      const pr = await api(`/v1/credit-receipts/${encodeURIComponent(rc.receiptId)}/print`, "POST", {});
      printBtn.textContent = pr.ok ? "✓ Sent to printer · Print again" : pr.json?.error || "Could not print";
    }
    if (typeof opts.onDone === "function") await opts.onDone();
  });
}
