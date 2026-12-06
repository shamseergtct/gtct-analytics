/**
 * Mark delivered from the shop + how it was paid (one bill or many), or set the
 * payment later for a delivered bill with none ("Payment not set").
 *
 *   Cash with rider · Paid at shop · Bank · Credit · Multiple (one bill only)
 *
 * Server: GET  /v1/delivery-review/:id/payment-options
 *         POST /v1/delivery-review/:id/delivered   { expectedVersion, payment }
 *         POST /v1/delivery-review/:id/payment     { payment }
 */

const MODES = [
  ["RIDER_CASH", "Cash with rider"],
  ["SHOP_CASH", "Paid at shop"],
  ["BANK", "Bank"],
  ["CREDIT", "Credit"],
  ["SPLIT", "Multiple"],
];

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function ensureStyles() {
  for (const href of ["/paymentEdit.css?v=8", "/deliveredPay.css?v=1"]) {
    const base = href.split("?")[0];
    if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => (l.getAttribute("href") || "").split("?")[0] === base)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }
}

function ensureDialog() {
  let dlg = document.getElementById("delivered-pay-dialog");
  if (dlg) return dlg;
  dlg = el("dialog", "pe-dialog dp-dialog");
  dlg.id = "delivered-pay-dialog";
  dlg.setAttribute("aria-labelledby", "dp-title");
  document.body.append(dlg);
  return dlg;
}

const tokenText = (t) => (t == null ? "" : `Token ${String(t).padStart(3, "0")}`);

/**
 * @param {object} opts
 * @param {Array<{orderId:string}>} opts.orders
 * @param {"deliver"|"set"} [opts.mode]
 * @param {Function} opts.api  (path, method, body) => {ok, status, json}
 * @param {Function} [opts.onDone]  ({done, failed}) after saving
 */
export async function openDeliveredPayment(opts) {
  ensureStyles();
  // deliver: Mark delivered + payment · set: "Payment not set" · change: Call back → Change payment
  const mode = ["set", "change"].includes(opts.mode) ? opts.mode : "deliver";
  const { api } = opts;
  const dlg = ensureDialog();
  const panel = el("div", "pe-panel");
  dlg.replaceChildren(panel);
  panel.append(el("p", "pe-loading", "Loading…"));
  if (!dlg.open) dlg.showModal();

  const results = await Promise.all(
    (opts.orders || []).map((o) => api(`/v1/delivery-review/${encodeURIComponent(o.orderId)}/payment-options`, "GET"))
  );
  const bad = results.find((r) => !r.ok);
  if (bad || !results.length) {
    panel.replaceChildren(el("p", "pe-error", bad?.json?.error || "Could not read the bill. Refresh and try again."));
    const c = el("button", "btn ghost pe-full", "Close");
    c.type = "button";
    c.addEventListener("click", () => dlg.close());
    panel.append(c);
    return;
  }
  const bills = results.map((r) => r.json);
  // Change payment replaces everything recorded before: the whole bill is due again.
  if (mode === "change") for (const b of bills) { b.dueMinor = b.totalMinor; b.shopPaidMinor = 0; b.creditMinor = 0; b.riderReport = null; b.legacyCredit = false; }
  const many = bills.length > 1;
  const dec = Number(bills[0].currencyDecimals ?? 3);
  const factor = 10 ** dec;
  const fmt = (c) => `BD ${(Number(c || 0) / factor).toFixed(dec)}`;
  const toMinor = (txt) => {
    const t = String(txt || "").replace(/[^0-9.]/g, "");
    if (!t) return 0;
    const n = Math.round(Number(t) * factor);
    return Number.isFinite(n) ? n : NaN;
  };
  const accounts = bills[0].bankAccounts || [];
  let busy = false;

  // ---- head
  panel.replaceChildren();
  const head = el("header", "pe-head");
  const hm = el("div", "");
  const title = el(
    "h2",
    "pe-title",
    mode === "change"
      ? "Change payment · how was it paid?"
      : mode === "set"
      ? many ? `Set payment · ${bills.length} bills` : "Set payment"
      : many ? `Mark ${bills.length} bills delivered` : "Mark delivered · how was it paid?"
  );
  title.id = "dp-title";
  hm.append(title);
  if (!many) {
    const b = bills[0];
    hm.append(
      el("p", "pe-sub", [b.orderNumber, tokenText(b.tokenNumber), b.customerName, b.blockNumber && `Block ${b.blockNumber}`, b.riderName && `Rider ${b.riderName}`]
        .filter(Boolean).join(" · "))
    );
  } else {
    const riders = [...new Set(bills.map((b) => b.riderName).filter(Boolean))];
    if (riders.length) hm.append(el("p", "pe-sub", `Rider ${riders.join(", ")}`));
  }
  const x = el("button", "btn ghost pe-x", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => { if (!busy) dlg.close(); });
  head.append(hm, x);
  panel.append(head);

  // per-bill state
  const state = bills.map((b) => ({ bill: b, mode: "RIDER_CASH", split: { riderCashMinor: 0, shopCashMinor: 0, bankMinor: 0, creditMinor: 0 } }));
  const fixedNote = (b) => {
    if (b.riderReport) {
      const kind = { CASH_WITH_BOY: "Cash with rider", SHOP_PAID_REPORTED: "Paid at shop", CREDIT_REPORTED: "Credit", PARTIAL_SHOP: "Multiple" }[b.riderReport.type] || b.riderReport.type;
      return `${b.riderReport.byShop ? "Shop" : "Rider"} recorded: ${kind}`;
    }
    if (b.legacyCredit) return "On credit (approved)";
    if (!(b.dueMinor > 0)) return "Already paid at shop ✓";
    return "";
  };

  const bankRow = el("label", "pe-bank");
  bankRow.append(el("span", "", "Bank account"));
  const bankSel = el("select", "");
  bankSel.append(new Option("Select account", ""));
  for (const a of accounts) bankSel.append(new Option(a.name, a.accountId));
  if (accounts.length === 1) bankSel.value = accounts[0].accountId;
  bankRow.append(bankSel);

  const note = el("p", "pe-hint dp-note", "");
  const error = el("p", "pe-error", "");
  error.setAttribute("role", "alert");
  error.hidden = true;

  // ---- one bill
  let splitInputs = null;
  let splitLeft = null;
  if (!many) {
    const s = state[0];
    const b = s.bill;
    const due = el("div", "pc-due dp-due");
    const fixed = fixedNote(b);
    if (fixed) {
      due.append(el("span", "", fixed), el("strong", "", fmt(b.totalMinor)));
      panel.append(due);
    } else {
      due.append(el("span", "", b.shopPaidMinor || b.creditMinor ? "Still to settle" : "Bill total"), el("strong", "", fmt(b.dueMinor)));
      panel.append(due);
      if (b.shopPaidMinor || b.creditMinor) {
        panel.append(el("p", "pe-hint", `Already recorded: ${b.shopPaidMinor ? `paid ${fmt(b.shopPaidMinor)}` : ""}${b.shopPaidMinor && b.creditMinor ? " · " : ""}${b.creditMinor ? `credit ${fmt(b.creditMinor)}` : ""}`));
      }
      const chips = el("div", "dp-modes");
      chips.setAttribute("role", "radiogroup");
      chips.setAttribute("aria-label", "How was it paid");
      for (const [value, text] of MODES) {
        const lab = el("label", "dp-mode");
        const r = el("input", "");
        r.type = "radio";
        r.name = "dp-mode";
        r.value = value;
        if (value === s.mode) r.checked = true;
        if (value === "CREDIT" && !b.customerId) {
          r.disabled = true;
          lab.classList.add("is-off");
          lab.title = "No customer on this bill";
        }
        r.addEventListener("change", () => { s.mode = value; paint(); });
        lab.append(r, el("span", "", text));
        chips.append(lab);
      }
      panel.append(chips);
      // Multiple: amount per part
      splitInputs = el("div", "dp-split");
      const parts = [
        ["riderCashMinor", "Cash with rider"],
        ["shopCashMinor", "Paid at shop"],
        ["bankMinor", "Bank"],
        ["creditMinor", "Credit"],
      ];
      for (const [key, text] of parts) {
        const row = el("label", "pe-row");
        row.append(el("span", "pe-row-name", text));
        const inp = el("input", "pe-amount");
        inp.type = "text";
        inp.inputMode = "decimal";
        inp.autocomplete = "off";
        inp.placeholder = (0).toFixed(dec);
        inp.dataset.key = key;
        if (key === "creditMinor" && !b.customerId) {
          inp.disabled = true;
          inp.title = "No customer on this bill";
        }
        inp.addEventListener("input", () => paint());
        row.append(inp);
        splitInputs.append(row);
      }
      splitLeft = el("p", "pe-left", "");
      splitInputs.append(splitLeft);
      panel.append(splitInputs);
    }
  } else {
    // ---- many bills: a row each
    const top = el("div", "dp-setall");
    top.append(el("span", "", "Set all to"));
    const all = el("select", "");
    for (const [value, text] of MODES.filter(([v]) => v !== "SPLIT")) all.append(new Option(text, value));
    top.append(all);
    panel.append(top);
    const list = el("div", "dp-list");
    const selects = [];
    for (const s of state) {
      const b = s.bill;
      const row = el("div", "dp-row");
      const who = el("div", "dp-row-who");
      who.append(
        el("strong", "", b.orderNumber || ""),
        el("span", "", [tokenText(b.tokenNumber), b.customerName, b.blockNumber && `Block ${b.blockNumber}`].filter(Boolean).join(" · "))
      );
      row.append(who, el("span", "dp-row-amt", fmt(b.dueMinor > 0 ? b.dueMinor : b.totalMinor)));
      const fixed = fixedNote(b);
      if (fixed) {
        s.mode = null;
        row.append(el("span", "dp-row-fixed", fixed));
      } else {
        const sel = el("select", "dp-row-sel");
        sel.setAttribute("aria-label", `How ${b.orderNumber} was paid`);
        for (const [value, text] of MODES.filter(([v]) => v !== "SPLIT")) {
          const opt = new Option(text, value);
          if (value === "CREDIT" && !b.customerId) {
            opt.disabled = true;
            opt.text = "Credit (no customer)";
          }
          sel.append(opt);
        }
        sel.value = s.mode;
        sel.addEventListener("change", () => { s.mode = sel.value; paint(); });
        selects.push([sel, s]);
        row.append(sel);
      }
      list.append(row);
    }
    all.addEventListener("change", () => {
      for (const [sel, s] of selects) {
        const opt = [...sel.options].find((o) => o.value === all.value);
        if (opt && !opt.disabled) {
          sel.value = all.value;
          s.mode = all.value;
        }
      }
      paint();
    });
    panel.append(list);
    if (mode === "deliver") panel.append(el("p", "pe-hint", "For a multiple payment, mark that bill on its own."));
  }

  panel.append(bankRow, note, error);
  const actions = el("div", "pe-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => { if (!busy) dlg.close(); });
  const go = el("button", "btn primary", "");
  go.type = "button";
  actions.append(cancel, go);
  panel.append(actions);

  function readSplit(s) {
    if (!splitInputs) return null;
    const out = {};
    for (const inp of splitInputs.querySelectorAll("input")) out[inp.dataset.key] = toMinor(inp.value);
    s.split = out;
    return out;
  }

  function paint() {
    let ok = true;
    const sums = { RIDER_CASH: 0, SHOP_CASH: 0, BANK: 0, CREDIT: 0 };
    let needsBank = false;
    for (const s of state) {
      if (!s.mode) continue;
      const due = s.bill.dueMinor;
      if (s.mode === "SPLIT") {
        const sp = readSplit(s);
        const vals = Object.values(sp);
        const sum = vals.reduce((n, v) => n + (Number.isNaN(v) ? 0 : v), 0);
        if (vals.some(Number.isNaN)) {
          splitLeft.textContent = "Check the amounts.";
          ok = false;
        } else if (sum !== due) {
          splitLeft.textContent = sum < due ? `Left: ${fmt(due - sum)}` : `Too much by ${fmt(sum - due)}`;
          ok = false;
        } else if (vals.filter((v) => v > 0).length < 2) {
          splitLeft.textContent = "Use two or more parts, or pick one mode above.";
          ok = false;
        } else splitLeft.textContent = "Adds up ✓";
        splitLeft.classList.toggle("is-ok", ok);
        sums.RIDER_CASH += sp.riderCashMinor || 0;
        sums.SHOP_CASH += sp.shopCashMinor || 0;
        sums.BANK += sp.bankMinor || 0;
        sums.CREDIT += sp.creditMinor || 0;
        if ((sp.bankMinor || 0) > 0) needsBank = true;
      } else {
        sums[s.mode] += due;
        if (s.mode === "BANK") needsBank = true;
      }
    }
    if (splitInputs) splitInputs.hidden = state[0].mode !== "SPLIT";
    bankRow.hidden = !needsBank;
    if (needsBank && !bankSel.value) ok = false;
    const parts = [];
    if (sums.RIDER_CASH) parts.push(`${fmt(sums.RIDER_CASH)} to the rider's cash collection`);
    if (sums.SHOP_CASH) parts.push(`${fmt(sums.SHOP_CASH)} shop cash (today's shift)`);
    if (sums.BANK) parts.push(`${fmt(sums.BANK)} bank`);
    if (sums.CREDIT) parts.push(`${fmt(sums.CREDIT)} customer credit`);
    note.textContent = parts.length ? `${parts.join(" · ")}.` : "";
    note.hidden = !parts.length;
    const n = state.length;
    go.disabled = busy || !ok;
    go.textContent = busy
      ? "Saving…"
      : mode === "set" || mode === "change"
        ? "Save payment"
        : n > 1 ? `Mark ${n} delivered` : "Mark delivered";
  }
  bankSel.addEventListener("change", () => paint());
  paint();

  go.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    error.hidden = true;
    paint();
    let done = 0;
    const failed = [];
    for (const s of state) {
      const b = s.bill;
      let payment = null;
      if (s.mode) {
        payment = { mode: s.mode };
        if (s.mode === "SPLIT") Object.assign(payment, s.split);
        if (s.mode === "BANK" || (s.mode === "SPLIT" && s.split.bankMinor > 0)) payment.bankAccountId = bankSel.value;
      }
      const path =
        mode === "set"
          ? `/v1/delivery-review/${encodeURIComponent(b.orderId)}/payment`
          : `/v1/delivery-review/${encodeURIComponent(b.orderId)}/delivered`;
      if (mode === "change") {
        const r = await opts.submit(payment);
        if (r.ok) done += 1;
        else failed.push(r.json?.error || "Could not change the payment.");
        continue;
      }
      if (mode === "set" && !payment) {
        done += 1;
        continue;
      }
      const body = mode === "set" ? { payment } : { expectedVersion: Number(b.deliveryVersion || 0), ...(payment ? { payment } : {}) };
      const r = await api(path, "POST", body);
      if (r.ok) done += 1;
      else failed.push(`${b.orderNumber}: ${r.json?.error || "failed"}`);
    }
    busy = false;
    if (failed.length) {
      error.textContent = `${done ? `${done} saved. ` : ""}Not saved: ${failed.join(" · ")}`;
      error.hidden = false;
      const close = el("button", "btn primary", "Close");
      close.type = "button";
      close.addEventListener("click", () => dlg.close());
      go.replaceWith(close);
    } else {
      dlg.close();
    }
    if (done) await opts.onDone?.({ done, failed });
  });
}
