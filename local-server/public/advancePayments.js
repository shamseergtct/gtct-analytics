import { askPrint } from "./printAsk.js?v=2";
/**
 * 💵 Payments tab (Receipts page, Admin): customers with advance, "Pay back"
 * (cash or bank, prints a PAYMENT VOUCHER P-00001 with a signature line),
 * recent payments with print again / cancel.
 */
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function newSubmissionId() {
  if (globalThis.crypto?.randomUUID) return `advret_${crypto.randomUUID()}`;
  return `advret_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function startAdvancePayments({ api, money }) {
  const st = { customers: [], payments: [], accounts: [], timer: 0 };
  const fmt = (c) => `${money.label} ${(Number(c || 0) / 10 ** money.decimals).toFixed(money.decimals)}`;
  const when = (iso) => {
    const t = new Date(iso);
    return Number.isFinite(t.getTime()) ? t.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  };
  const toCents = (t) => {
    const v = String(t || "").replace(/[^0-9.]/g, "");
    if (!v) return 0;
    const n = Math.round(Number(v) * 10 ** money.decimals);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  };

  function paintCustomers() {
    const host = $("ap-customers");
    if (!st.customers.length) {
      host.innerHTML = `<p class="empty">${$("ap-search").value.trim() ? "No customer found with that search." : "No customer has advance right now."}</p>`;
      return;
    }
    host.innerHTML = `<div class="reports-table-wrap"><table class="reports-table rc-table">
      <thead><tr><th>C-no.</th><th>Customer</th><th>Phone</th><th class="num">Advance</th><th class="act"></th></tr></thead>
      <tbody>${st.customers.map((c) => `<tr>
        <td><span class="cust-code">${esc(c.customerCode || "—")}</span></td>
        <td><strong>${esc(c.name)}</strong></td>
        <td>${esc(c.phone)}</td>
        <td class="num"><strong>${esc(fmt(c.advanceCents))}</strong></td>
        <td class="act"><button type="button" class="btn primary small" data-payback="${esc(c.customerId)}">💵 Pay back</button></td>
      </tr>`).join("")}
      <tr class="reports-total-row"><td colspan="3"><strong>Total · ${st.customers.length} customer${st.customers.length === 1 ? "" : "s"}</strong></td>
        <td class="num"><strong>${esc(fmt(st.customers.reduce((n, c) => n + c.advanceCents, 0)))}</strong></td><td></td></tr>
      </tbody></table></div>`;
    host.querySelectorAll("[data-payback]").forEach((b) =>
      b.addEventListener("click", () => openPayBack(st.customers.find((c) => c.customerId === b.dataset.payback)))
    );
  }

  function paintPayments() {
    const host = $("ap-payments");
    if (!st.payments.length) {
      host.innerHTML = `<p class="empty">No payments yet.</p>`;
      return;
    }
    const live = st.payments.filter((p) => p.status === "ACTIVE");
    const sum = (k) => live.reduce((n, p) => n + p[k], 0);
    host.innerHTML = `<div class="reports-table-wrap"><table class="reports-table rc-table">
      <thead><tr><th>Payment</th><th>When</th><th>Customer</th><th class="num">Cash</th><th class="num">Bank</th><th class="num">Total</th><th>By</th><th class="act"></th></tr></thead>
      <tbody>${st.payments.map((p) => `<tr class="${p.status === "ACTIVE" ? "" : "rc-cancelled"}">
        <td><strong>${esc(p.paymentNo)}</strong>${p.status === "ACTIVE" ? "" : ` <span class="reports-warn">Cancelled</span>`}${p.note ? `<br><small class="muted">${esc(p.note)}</small>` : ""}${p.cancelReason ? `<br><small class="reports-warn">${esc(p.cancelReason)}</small>` : ""}</td>
        <td>${esc(when(p.createdAt))}</td>
        <td>${p.customerCode ? `<span class="cust-code">${esc(p.customerCode)}</span> ` : ""}${esc(p.customerName)}</td>
        <td class="num">${p.cashCents ? esc(fmt(p.cashCents)) : "—"}</td>
        <td class="num">${p.bankCents ? `${esc(fmt(p.bankCents))}${p.bankShort ? ` <small class="reports-bank-name">${esc(p.bankShort)}</small>` : ""}` : "—"}</td>
        <td class="num"><strong>${esc(fmt(p.totalCents))}</strong></td>
        <td>${esc(p.createdBy)}</td>
        <td class="act">${p.status === "ACTIVE"
          ? `<button type="button" class="btn ghost small" data-pprint="${esc(p.paymentId)}">🖨 Print</button>
             <button type="button" class="btn ghost small" data-pcancel="${esc(p.paymentId)}">Cancel</button>` : ""}</td>
      </tr>`).join("")}
      <tr class="reports-total-row"><td colspan="3"><strong>Total · ${live.length} payment${live.length === 1 ? "" : "s"}</strong></td>
        <td class="num"><strong>${esc(fmt(sum("cashCents")))}</strong></td><td class="num"><strong>${esc(fmt(sum("bankCents")))}</strong></td>
        <td class="num"><strong>${esc(fmt(sum("totalCents")))}</strong></td><td></td><td></td></tr>
      </tbody></table></div>`;
    host.querySelectorAll("[data-pprint]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        const res = await api(`/v1/advance-payments/${encodeURIComponent(b.dataset.pprint)}/print`, "POST", {});
        b.disabled = false;
        b.textContent = res.ok ? "✓ Sent" : "Failed";
        if (!res.ok) window.alert(res.json?.error || "Could not print.");
      })
    );
    host.querySelectorAll("[data-pcancel]").forEach((b) =>
      b.addEventListener("click", async () => {
        const p = st.payments.find((x) => x.paymentId === b.dataset.pcancel);
        const reason = window.prompt(`Cancel ${p?.paymentNo}? The money goes back to the customer's advance.\nWrite the reason:`);
        if (!reason || reason.trim().length < 3) return;
        const res = await api(`/v1/advance-payments/${encodeURIComponent(b.dataset.pcancel)}/cancel`, "POST", { reason: reason.trim() });
        if (!res.ok) {
          window.alert(res.json?.error || "Could not cancel.");
          return;
        }
        await loadAll();
      })
    );
  }

  function openPayBack(c) {
    if (!c) return;
    let dlg = $("ap-dialog");
    if (!dlg) {
      dlg = el("dialog", "pe-dialog cr-dialog");
      dlg.id = "ap-dialog";
      document.body.append(dlg);
    }
    const panel = el("div", "pe-panel");
    dlg.replaceChildren(panel);
    const head = el("header", "pe-head");
    const hm = el("div", "");
    hm.append(el("h2", "pe-title", "Pay back advance"), el("p", "pe-sub", [c.customerCode, c.name, c.phone].filter(Boolean).join(" · ")));
    const x = el("button", "btn ghost pe-x", "✕");
    x.type = "button";
    x.addEventListener("click", () => { if (!busy) dlg.close(); });
    head.append(hm, x);
    const due = el("div", "pc-due");
    due.append(el("span", "", "Advance available"), el("strong", "", fmt(c.advanceCents)));
    const methods = el("div", "pc-methods");
    for (const [value, text] of [["CASH", "Cash"], ["BANK", "Bank"]]) {
      const lab = el("label", "");
      const r = el("input", "");
      r.type = "radio";
      r.name = "ap-method";
      r.value = value;
      if (value === "CASH") r.checked = true;
      if (value === "BANK" && !st.accounts.length) r.disabled = true;
      r.addEventListener("change", () => paint());
      lab.append(r, el("span", "", text));
      methods.append(lab);
    }
    const bankRow = el("label", "pe-bank");
    bankRow.append(el("span", "", "Bank account"));
    const bankSel = el("select", "");
    bankSel.append(new Option("Select account", ""));
    for (const a of st.accounts) bankSel.append(new Option(`${a.displayName} · ${a.bankName}`, a.accountId));
    if (st.accounts.length === 1) bankSel.value = st.accounts[0].accountId;
    bankSel.addEventListener("change", () => paint());
    bankRow.append(bankSel);
    const amountRow = el("label", "pe-row");
    amountRow.append(el("span", "pe-row-name", "Amount"));
    const amount = el("input", "pe-amount");
    amount.inputMode = "decimal";
    amount.autocomplete = "off";
    amount.value = (c.advanceCents / 10 ** money.decimals).toFixed(money.decimals);
    amount.addEventListener("input", () => paint());
    amountRow.append(amount);
    const note = el("input", "pe-reason-input");
    note.placeholder = "Note (optional)";
    note.maxLength = 200;
    const error = el("p", "pe-error", "");
    error.hidden = true;
    const actions = el("div", "pe-actions");
    const cancel = el("button", "btn ghost", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => { if (!busy) dlg.close(); });
    const go = el("button", "btn primary", "");
    go.type = "button";
    actions.append(cancel, go);
    panel.append(head, due, methods, bankRow, amountRow, note, error, actions);

    let busy = false;
    let submissionId = newSubmissionId();
    const method = () => panel.querySelector('input[name="ap-method"]:checked')?.value || "CASH";
    function paint() {
      bankRow.hidden = method() !== "BANK";
      const a = toCents(amount.value);
      let problem = "";
      if (Number.isNaN(a)) problem = "Check the amount.";
      else if (a <= 0) problem = "Enter the amount to pay back.";
      else if (a > c.advanceCents) problem = `More than the advance (${fmt(c.advanceCents)}).`;
      else if (method() === "BANK" && !bankSel.value) problem = "Select the bank account.";
      go.disabled = busy || Boolean(problem);
      error.hidden = !problem || a <= 0;
      error.textContent = problem;
      go.textContent = busy ? "Saving…" : `Pay back ${Number.isNaN(a) ? "" : fmt(a)}`;
    }
    paint();
    go.addEventListener("click", async () => {
      if (busy) return;
      const a = toCents(amount.value);
      const byBank = method() === "BANK";
      busy = true;
      paint();
      const res = await api(`/v1/customers/${encodeURIComponent(c.customerId)}/advance/return`, "POST", {
        submissionId,
        cashCents: byBank ? 0 : a,
        bankCents: byBank ? a : 0,
        bankAccountId: byBank ? bankSel.value : undefined,
        note: note.value.trim(),
        print: false, // asked after saving
      });
      busy = false;
      if (!res.ok) {
        if (res.status > 0) submissionId = newSubmissionId();
        paint();
        error.hidden = false;
        error.textContent = res.json?.error || "Payment was not saved.";
        return;
      }
      const p = res.json.payment || {};
      const sums = el("ul", "cr-bill-items cr-bill-sums");
      for (const [k, v, cls] of [
        ["Advance before", c.advanceCents, ""],
        [p.bankCents ? `Bank${p.bankShort ? ` (${p.bankShort})` : ""}` : "Cash", p.totalCents, "is-total"],
        ["Advance left", res.json.balanceCents, "is-clear"],
      ]) {
        const li = el("li", cls);
        li.append(el("span", "", k), el("span", "", fmt(v)));
        sums.append(li);
      }
      panel.replaceChildren(
        el("h2", "pe-title", `Payment ${p.paymentNo || ""}`),
        el("p", "pe-sub", [c.customerCode, c.name, c.phone].filter(Boolean).join(" · ")),
        sums,
        ...(res.json.print && res.json.print.ok === false ? [el("p", "pe-error", `Voucher not printed: ${res.json.print.error}`)] : [])
      );
      const pr = el("button", "btn ghost pe-full", "🖨 Print voucher");
      pr.type = "button";
      pr.addEventListener("click", async () => {
        pr.disabled = true;
        const r2 = await api(`/v1/advance-payments/${encodeURIComponent(p.paymentId)}/print`, "POST", {});
        pr.disabled = false;
        pr.textContent = r2.ok ? "✓ Sent to printer · Print again" : r2.json?.error || "Could not print";
      });
      const ok = el("button", "btn primary pe-full", "Done");
      ok.type = "button";
      ok.addEventListener("click", () => dlg.close());
      panel.append(pr, ok);
      await loadAll();
      const answer = await askPrint({ title: `Payment ${p.paymentNo || ""} saved`, question: "Print the voucher?" });
      if (answer) {
        const r3 = await api(`/v1/advance-payments/${encodeURIComponent(p.paymentId)}/print`, "POST", {});
        pr.textContent = r3.ok ? "✓ Sent to printer · Print again" : r3.json?.error || "Could not print";
      }
    });
    if (!dlg.open) dlg.showModal();
    amount.focus();
    amount.select();
  }

  async function loadCustomers() {
    const q = $("ap-search").value.trim();
    const res = await api(`/v1/advance-customers${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    if (res.status === 404 && !res.json?.code) {
      $("ap-customers").innerHTML = `<p class="pe-error">The POS server is running an older version. Restart the POS server, then refresh this page.</p>`;
      return;
    }
    st.customers = res.ok ? res.json.customers || [] : [];
    paintCustomers();
  }
  async function loadPayments() {
    const res = await api("/v1/advance-payments?limit=50");
    st.payments = res.ok ? res.json.payments || [] : [];
    paintPayments();
  }
  async function loadAll() {
    await Promise.all([loadCustomers(), loadPayments()]);
  }

  $("ap-search").addEventListener("input", () => {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => void loadCustomers(), 250);
  });
  $("ap-refresh").addEventListener("click", () => void loadAll());
  void (async () => {
    const bank = await api("/v1/bank-accounts");
    st.accounts = (bank.ok ? bank.json?.accounts || [] : []).filter((a) => a.accountType === "OPERATIONAL" && a.isActive);
    await loadAll();
  })();
}
