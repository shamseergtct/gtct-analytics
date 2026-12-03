/**
 * Admin void dialog: unpaid (reason only) or paid (cash / bank / both / store credit).
 */
function ensureVoidCss() {
  const href = "/voidBill.css?v=1";
  const base = href.split("?")[0];
  if (
    [...document.querySelectorAll('link[rel="stylesheet"]')].some(
      (l) => (l.getAttribute("href") || "").split("?")[0] === base
    )
  ) {
    return;
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.append(link);
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function moneyToCents(raw, decimals) {
  const text = String(raw || "").trim().replace(/,/g, "");
  if (!text) return 0;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 10 ** decimals);
}

function canVoidOrder(order, role) {
  if (role !== "admin" || order.fulfillmentStatus !== "OPEN") return false;
  if (order.dispatchStatus === "COLLECTED" || order.operationalStatus === "COLLECTED") return false;
  if (String(order.operationalStatus || "").includes("DELIVERED")) return false;
  return true;
}

export { canVoidOrder };

/**
 * @param {{ order: object, api: Function, formatMoney: (c:number)=>string, decimals?: number, role: string, onDone: ()=>Promise<void>|void }} opts
 */
export async function openVoidBill(opts) {
  const { order, api, formatMoney, role, onDone } = opts;
  if (!canVoidOrder(order, role)) {
    window.alert("This bill cannot be voided (already collected, delivered, or not open).");
    return;
  }
  ensureVoidCss();
  const decimals = Number(opts.decimals ?? order.currencyDecimals ?? 3);
  const shopMoney = Number(order.cashCents || 0) + Number(order.bankCents || 0);
  const dlg = document.createElement("dialog");
  dlg.className = "void-bill-dialog";
  const panel = el("div", "void-confirm-panel");
  dlg.append(panel);
  document.body.append(dlg);

  panel.append(el("h3", "", "Void this invoice"));
  const hint = el("p", "muted hold-hint");
  if (shopMoney > 0) {
    hint.textContent = `Shop received ${formatMoney(shopMoney)}. Choose how to return it.`;
  } else if (Number(order.creditCents || 0) > 0) {
    hint.textContent = `On credit (${formatMoney(order.creditCents)}). Voiding clears that credit — no cash to return.`;
  } else {
    hint.textContent = "Unpaid bill — no payment to return.";
  }
  panel.append(hint);

  const refundBox = el("div", "void-refund-box");
  refundBox.hidden = shopMoney <= 0;
  const modes = el("div", "void-refund-modes");
  for (const [value, label] of [
    ["cash", "Cash"],
    ["bank", "Bank"],
    ["both", "Cash + Bank"],
    ["credit", "Balance to customer (redeem later)"],
  ]) {
    const lab = el("label", "void-mode");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "vb-mode";
    input.value = value;
    if (value === "cash") input.checked = true;
    lab.append(input, document.createTextNode(` ${label}`));
    modes.append(lab);
  }
  refundBox.append(el("p", "field-label", "How do you return the shop payment?"), modes);

  const bankLab = el("label", "field", "Bank account");
  bankLab.hidden = true;
  const bankSelect = document.createElement("select");
  bankSelect.id = "vb-bank";
  bankLab.append(bankSelect);
  refundBox.append(bankLab);

  const split = el("div", "void-split");
  split.hidden = true;
  const cashLab = el("label", "field", "Cash return");
  const cashIn = document.createElement("input");
  cashIn.type = "text";
  cashIn.inputMode = "decimal";
  cashLab.append(cashIn);
  const bankAmtLab = el("label", "field", "Bank return");
  const bankIn = document.createElement("input");
  bankIn.type = "text";
  bankIn.inputMode = "decimal";
  bankAmtLab.append(bankIn);
  split.append(cashLab, bankAmtLab);
  refundBox.append(split);

  const creditHint = el(
    "p",
    "muted hold-hint",
    "The paid amount is kept as store credit on this customer for a later bill."
  );
  creditHint.hidden = true;
  refundBox.append(creditHint);
  panel.append(refundBox);

  const reasonLab = el("label", "field", "Reason");
  const reason = document.createElement("input");
  reason.type = "text";
  reason.maxLength = 240;
  reason.placeholder = "Reason for voiding";
  reasonLab.append(reason);
  panel.append(reasonLab);

  const wordLab = el("label", "field", "Type VOID to confirm");
  const word = document.createElement("input");
  word.type = "text";
  word.maxLength = 4;
  word.placeholder = "VOID";
  wordLab.append(word);
  panel.append(wordLab);

  const err = el("p", "void-error");
  err.hidden = true;
  panel.append(err);

  const actions = el("div", "void-confirm-actions");
  const cancel = el("button", "btn ghost", "Cancel");
  cancel.type = "button";
  const confirm = el("button", "btn primary", "Confirm Void");
  confirm.type = "button";
  confirm.disabled = true;
  actions.append(cancel, confirm);
  panel.append(actions);

  let banks = [];
  if (shopMoney > 0) {
    const res = await api("/v1/bank-accounts", "GET");
    banks = (res.ok ? res.json?.accounts || res.json || [] : []).filter(
      (a) =>
        a.isActive !== false &&
        String(a.accountType || "OPERATIONAL").toUpperCase() === "OPERATIONAL"
    );
    bankSelect.innerHTML = banks.length
      ? banks
          .map(
            (a) =>
              `<option value="${String(a.accountId).replace(/"/g, "")}">${String(a.displayName || a.bankName || a.accountId)}</option>`
          )
          .join("")
      : `<option value="">No operational bank account</option>`;
  }

  const modeOf = () => document.querySelector('input[name="vb-mode"]:checked')?.value || "cash";
  const sync = () => {
    const mode = modeOf();
    const bankCents =
      mode === "both" ? moneyToCents(bankIn.value, decimals) : mode === "bank" ? shopMoney : 0;
    bankLab.hidden = !(mode === "bank" || (mode === "both" && bankCents > 0));
    split.hidden = mode !== "both";
    creditHint.hidden = mode !== "credit";
    if (mode === "both" && !cashIn.value && !bankIn.value) {
      cashIn.value = (shopMoney / 10 ** decimals).toFixed(decimals);
      bankIn.value = (0).toFixed(decimals);
    }
  };
  modes.addEventListener("change", () => {
    sync();
    validate();
  });
  sync();

  const validate = () => {
    err.hidden = true;
    let ok = reason.value.trim().length >= 5 && word.value === "VOID";
    if (ok && shopMoney > 0) {
      const mode = modeOf();
      if (mode === "bank" && !bankSelect.value) ok = false;
      if (mode === "credit" && !order.customerId) {
        ok = false;
        err.textContent = "This bill has no customer. Add a customer before keeping a balance.";
        err.hidden = false;
      }
      if (mode === "both") {
        const c = moneyToCents(cashIn.value, decimals);
        const b = moneyToCents(bankIn.value, decimals);
        if (!Number.isFinite(c) || !Number.isFinite(b) || c + b !== shopMoney) ok = false;
        else if (b > 0 && !bankSelect.value) ok = false;
      }
    }
    confirm.disabled = !ok;
  };
  reason.addEventListener("input", validate);
  word.addEventListener("input", validate);
  cashIn.addEventListener("input", () => {
    sync();
    validate();
  });
  bankIn.addEventListener("input", () => {
    sync();
    validate();
  });
  bankSelect.addEventListener("change", validate);

  const close = () => {
    dlg.close();
    dlg.remove();
  };
  cancel.addEventListener("click", close);
  dlg.addEventListener("cancel", close);

  confirm.addEventListener("click", async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    cancel.disabled = true;
    const body = {
      reason: reason.value.trim(),
      expectedUpdatedAt: order.updatedAt,
    };
    if (shopMoney > 0) {
      const mode = modeOf();
      if (mode === "cash") {
        body.refundCashCents = shopMoney;
        body.refundBankCents = 0;
        body.refundStoreCreditCents = 0;
      } else if (mode === "bank") {
        body.refundCashCents = 0;
        body.refundBankCents = shopMoney;
        body.refundBankAccountId = bankSelect.value;
        body.refundStoreCreditCents = 0;
      } else if (mode === "credit") {
        body.refundCashCents = 0;
        body.refundBankCents = 0;
        body.refundStoreCreditCents = shopMoney;
        body.refundCustomerId = order.customerId || "";
      } else {
        const bankCents = moneyToCents(bankIn.value, decimals);
        body.refundCashCents = moneyToCents(cashIn.value, decimals);
        body.refundBankCents = bankCents;
        if (bankCents > 0) body.refundBankAccountId = bankSelect.value;
        body.refundStoreCreditCents = 0;
      }
    }
    const res = await api(`/v1/orders/${encodeURIComponent(order.orderId)}/void`, "POST", body);
    if (!res.ok) {
      err.textContent = res.json?.error || "Void failed. Refresh and try again.";
      err.hidden = false;
      cancel.disabled = false;
      validate();
      return;
    }
    close();
    await onDone?.();
  });

  dlg.showModal();
  reason.focus();
}
