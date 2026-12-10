import { createCreditPicker } from "./creditPick.js?v=1";
import { askPrint } from "./printAsk.js?v=2";
/**
 * "💰 Pay + Collected": take the full payment and mark a takeaway / counter /
 * car-hop order collected in one step. Payment first; only when it is recorded
 * is the order marked collected (a failed payment never marks it collected).
 */

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function newSubmissionId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

/** Extra cash: keep as the customer's advance? "advance" | "change" | "pick" | "cancel". */
function askExtra(extraText, customerName) {
  let d = document.getElementById("adv-ask-dialog");
  if (!d) {
    d = el("dialog", "adv-ask");
    d.id = "adv-ask-dialog";
    document.body.append(d);
  }
  const body = el("div", "adv-ask-body");
  body.append(el("h3", "", "Extra amount received"), el("div", "adv-ask-amt", extraText));
  body.append(el("p", "", customerName
    ? `Save it as advance for ${customerName}? He can use it later for a bill or a credit payment.`
    : "To keep it as advance, select a customer first."));
  const acts = el("div", "adv-ask-actions");
  const opts = customerName
    ? [["advance", "btn primary", `Yes, save as advance for ${customerName}`], ["change", "btn ghost", `No, give change ${extraText}`], ["cancel", "btn ghost", "Back"]]
    : [["pick", "btn primary", "Select customer (opens payment screen)"], ["change", "btn ghost", `No, give change ${extraText}`], ["cancel", "btn ghost", "Back"]];
  for (const [v, c, t] of opts) {
    const b = el("button", c, t);
    b.type = "button";
    b.dataset.v = v;
    acts.append(b);
  }
  body.append(acts);
  d.replaceChildren(body);
  return new Promise((resolve) => {
    const done = (v) => { if (d.open) d.close(); resolve(v); };
    acts.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => done(b.dataset.v)));
    d.addEventListener("cancel", (e) => { e.preventDefault(); done("cancel"); }, { once: true });
    d.showModal();
    acts.querySelector("button")?.focus();
  });
}

function ensureDialog() {
  let dlg = document.getElementById("pay-collect-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog pc-dialog");
  dlg.id = "pay-collect-dialog";
  dlg.setAttribute("aria-labelledby", "pc-title");
  document.body.append(dlg);
  return dlg;
}

/**
 * @param {object} opts
 * @param {object} opts.order  order (orderId, orderNumber, tokenNumber, customerId, customerName)
 * @param {Function} opts.api  (path, method, body) => {ok, status, json}
 * @param {Function} [opts.onDone]
 */
export async function openPayCollect(opts) {
  const { order, api } = opts;
  const dlg = ensureDialog();
  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  panel.append(el("p", "pe-loading", "Loading…"));
  if (!dlg.open) dlg.showModal();

  const [payRes, bankRes] = await Promise.all([
    api(`/v1/orders/${encodeURIComponent(order.orderId)}/settlements`, "GET"),
    api("/v1/bank-accounts", "GET"),
  ]);
  const closeOnly = (msg) => {
    panel.replaceChildren(el("p", "pe-error", msg));
    const c = el("button", "btn ghost pe-full", "Close");
    c.type = "button";
    c.addEventListener("click", () => dlg.close());
    panel.append(c);
  };
  if (!payRes.ok || !payRes.json) {
    closeOnly(payRes.json?.error || "Could not read the bill.");
    return;
  }
  const view = payRes.json;
  const due = Number(view.unallocatedCents ?? view.balanceCents ?? 0);
  if (!(due > 0)) {
    closeOnly("This order is already paid. Use Mark collected.");
    return;
  }
  const decimals = Number(view.currencyDecimals ?? 3);
  const factor = 10 ** decimals;
  const label = String(view.currencyLabel || view.currencyCode || "BD").replace(/:$/, "");
  const fmt = (c) => `${label} ${(Number(c || 0) / factor).toFixed(decimals)}`;
  const accounts = (bankRes.ok ? bankRes.json?.accounts || [] : []).filter(
    (a) => a.accountType === "OPERATIONAL" && a.isActive
  );
  const customerId = order.customerId || "";
  // Credit customer: the order's own, or one picked here (walk-in order on credit).
  let creditCustomer = customerId
    ? { customerId, name: order.customerName || "", phone: order.customerPhone || "", customerCode: order.customerCode || "" }
    : null;

  panel.replaceChildren();
  const head = el("header", "pe-head");
  const hm = el("div", "");
  const t = el("h2", "pe-title", "Pay + Collected");
  t.id = "pc-title";
  const tok = order.tokenNumber != null ? `Token ${String(order.tokenNumber).padStart(3, "0")} · ` : "";
  hm.append(t, el("p", "pe-sub", `${tok}${order.orderNumber || ""}${order.customerName ? ` · ${order.customerName}` : ""}`));
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  head.append(hm, x);
  panel.append(head);

  const total = el("div", "pc-due");
  total.append(el("span", "", "To pay"), el("strong", "", fmt(due)));
  panel.append(total);

  const methods = el("div", "pc-methods");
  methods.setAttribute("role", "radiogroup");
  methods.setAttribute("aria-label", "Payment method");
  for (const [value, text] of [["CASH", "Cash"], ["BANK", "Bank"], ["CREDIT", "Credit"]]) {
    const lab = el("label", "");
    const r = el("input", "");
    r.type = "radio";
    r.name = "pc-method";
    r.value = value;
    if (value === "CASH") r.checked = true;
    r.addEventListener("change", () => paint());
    lab.append(r, el("span", "", text));
    methods.append(lab);
  }
  panel.append(methods);

  const cashRow = el("label", "pe-row");
  cashRow.append(el("span", "pe-row-name", "Cash given"));
  const given = el("input", "pe-amount");
  given.type = "text";
  given.inputMode = "decimal";
  given.autocomplete = "off";
  given.placeholder = (due / factor).toFixed(decimals);
  given.addEventListener("input", () => paint());
  cashRow.append(given);
  const change = el("p", "pc-change", "");
  const bankRow = el("label", "pe-bank");
  bankRow.append(el("span", "", "Bank account"));
  const select = el("select", "");
  select.append(new Option("Select account", ""));
  for (const a of accounts) select.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
  if (accounts.length === 1) select.value = accounts[0].accountId;
  select.addEventListener("change", () => paint());
  bankRow.append(select);
  const creditNote = el("p", "pe-hint", "");
  // No customer on the order: pick or add one for the credit.
  const picker = createCreditPicker({
    api,
    onChange: (c) => {
      creditCustomer = c;
      paint();
    },
  });
  const pick = picker.node;
  panel.append(cashRow, change, bankRow, creditNote, pick);


  const error = el("p", "pe-error", "");
  error.setAttribute("role", "alert");
  error.hidden = true;
  panel.append(error);

  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (!busy) dlg.close();
  });
  const go = el("button", "btn primary", "");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(actions);

  let busy = false;
  const method = () => panel.querySelector('input[name="pc-method"]:checked')?.value || "CASH";
  function givenCents() {
    const txt = String(given.value || "").replace(/[^0-9.]/g, "");
    if (!txt) return null;
    const n = Math.round(Number(txt) * factor);
    return Number.isFinite(n) ? n : NaN;
  }
  function paint() {
    const m = method();
    cashRow.hidden = m !== "CASH";
    change.hidden = m !== "CASH";
    bankRow.hidden = m !== "BANK";
    creditNote.hidden = m !== "CREDIT" || !creditCustomer;
    creditNote.textContent = creditCustomer ? `Goes on ${creditCustomer.name || "the customer"}'s credit.` : "";
    // The order's own customer is fixed; a picked one can be changed.
    pick.hidden = m !== "CREDIT" || Boolean(customerId);
    let ok = true;
    if (m === "CASH") {
      const g = givenCents();
      if (g == null) change.textContent = "";
      else if (Number.isNaN(g)) {
        change.textContent = "Check the amount.";
        ok = false;
      } else if (g < due) {
        change.textContent = `Short by ${fmt(due - g)}`;
        ok = false;
      } else change.textContent = `Change: ${fmt(g - due)}`;
      change.classList.toggle("is-ok", ok && g != null);
    }
    if (m === "BANK" && !select.value) ok = false;
    if (m === "CREDIT" && !creditCustomer) ok = false;
    go.disabled = busy || !ok;
    go.textContent = busy ? "Saving…" : `Pay ${fmt(due)} + Collected`;
  }
  paint();
  setTimeout(() => given.focus(), 50);

  go.addEventListener("click", async () => {
    if (busy) return;
    // More cash than the bill: keep the extra as advance, or give change.
    let advanceIn = 0;
    const g0 = givenCents();
    if (method() === "CASH" && g0 != null && !Number.isNaN(g0) && g0 > due) {
      const who = customerId ? (order.customerName || "this customer") : "";
      const answer = await askExtra(fmt(g0 - due), who);
      if (answer === "cancel") return;
      if (answer === "pick") {
        dlg.close();
        if (typeof window.gtctOpenTakePayment === "function") void window.gtctOpenTakePayment(order.orderId);
        else location.assign(`/?payOrder=${encodeURIComponent(order.orderId)}`);
        return;
      }
      if (answer === "advance") advanceIn = g0 - due;
    }
    busy = true;
    error.hidden = true;
    paint();
    const m = method();
    const fresh = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/settlements`, "GET");
    const freshDue = Number(fresh.json?.unallocatedCents ?? fresh.json?.balanceCents ?? -1);
    if (!fresh.ok || freshDue !== due) {
      busy = false;
      paint();
      error.hidden = false;
      error.textContent = "The bill changed. Close and open again.";
      return;
    }
    const pay = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/payment-allocations`, "POST", {
      submissionId: newSubmissionId(),
      cashCents: m === "CASH" ? due : 0,
      bankCents: m === "BANK" ? due : 0,
      creditCents: m === "CREDIT" ? due : 0,
      bankAccountId: m === "BANK" ? select.value : undefined,
      creditCustomerId: m === "CREDIT" ? creditCustomer?.customerId : undefined,
      advanceInCashCents: advanceIn || undefined,
      advanceInCustomerId: advanceIn ? customerId : undefined,
      currencyCode: view.currencyCode,
      printCashier: false, // asked after saving
    });
    if (!pay.ok) {
      busy = false;
      paint();
      error.hidden = false;
      error.textContent = `${pay.json?.error || "Payment was not recorded."} The order was not marked collected.`;
      return;
    }
    // Paid → now mark collected (fresh revision).
    let collectedMsg = "";
    const detail = await api(`/v1/order-monitor/${encodeURIComponent(order.orderId)}`, "GET");
    const dispatch = detail.json?.order?.dispatch || {};
    if (dispatch.canMarkReady) {
      const ready = await api(`/v1/order-monitor/${encodeURIComponent(order.orderId)}/ready`, "POST", {
        expectedRevision: dispatch.revision,
      });
      if (!ready.ok) collectedMsg = ready.json?.error || "Could not mark collected.";
    } else if (!dispatch.ready) {
      collectedMsg = "Could not mark collected from here.";
    }
    busy = false;
    const g = givenCents();
    const changeText = advanceIn ? ` · ${fmt(advanceIn)} kept as advance`
      : m === "CASH" && g != null && !Number.isNaN(g) && g > due ? ` · Change ${fmt(g - due)}` : "";
    const printWarn = pay.json?.cashierPrint && pay.json.cashierPrint.ok === false
      ? `Receipt not printed: ${pay.json.cashierPrint.error || "printer problem"}.`
      : "";
    panel.replaceChildren(
      el("h2", "pe-title", collectedMsg ? "Paid" : "Paid + Collected"),
      el("p", "pe-done", `✓ ${fmt(due)} by ${{ CASH: "Cash", BANK: "Bank", CREDIT: "Credit" }[m]}${changeText}`),
      ...(collectedMsg ? [el("p", "pe-error", `Paid, but not marked collected: ${collectedMsg}`)] : []),
      ...(printWarn ? [el("p", "pe-error", printWarn)] : [])
    );
    const ok = el("button", "btn primary pe-full", "Done");
    ok.type = "button";
    ok.addEventListener("click", () => dlg.close());
    panel.append(ok);
    // Saved: now ask about the bill (nothing pre-selected).
    const answer = await askPrint({ title: `${order.orderNumber || "Order"} paid`, question: "Print the bill?" });
    let warned = Boolean(collectedMsg || printWarn);
    if (answer) {
      const pr = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/print-now`, "POST", { bill: true });
      if (!pr.ok) {
        warned = true;
        panel.insertBefore(el("p", "pe-error", `Bill not printed: ${pr.json?.error || "printer problem"}`), ok);
      }
    }
    // All fine: close by itself (no "Done" tap) and leave a short note on screen.
    // A problem keeps the window open with "Done" so it is read.
    if (!warned) {
      dlg.close();
      showPaidToast(`✓ Paid + Collected · ${fmt(due)} by ${{ CASH: "Cash", BANK: "Bank", CREDIT: "Credit" }[m]}${changeText}`);
    }
    if (typeof opts.onDone === "function") await opts.onDone();
  });
}

function showPaidToast(text) {
  let t = document.getElementById("pc-paid-toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "pc-paid-toast";
    t.setAttribute("role", "status");
    t.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;background:#1f6f43;color:#fff;" +
      "font-weight:700;font-size:1.05rem;padding:0.8rem 1.2rem;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.25);";
    document.body.append(t);
  }
  t.textContent = text;
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => {
    t.hidden = true;
  }, 3500);
}
