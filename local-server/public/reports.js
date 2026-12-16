import { timeZoneMismatch } from "./tzCheck.js?v=1";
const state = {
  role: null,
  permissions: [],
  report: null,
  tab: "daily",
  riderId: "",
  tabFilters: {},
  statement: null,
  openDetails: new Set(),
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      // 🔒 Reports PIN: this page's unlock (memory only — a reload asks again).
      ...(pin.token ? { "X-Reports-Unlock": pin.token } : {}),
    },
    ...options,
  });
  if (res.status === 423 && path.startsWith("/v1/reports/")) {
    lockReports("Locked again — enter the Reports PIN.");
  }
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
  }
  return { ok: res.ok, status: res.status, json };
}

function setLoginError(message = "") {
  const el = $("login-error");
  el.hidden = !message;
  el.textContent = message || "";
}

function showLogin(msg = "") {
  $("login-view").hidden = false;
  $("main-view").hidden = true;
  setLoginError(msg);
}

function canViewReports() {
  if (state.role === "admin") return true;
  return (
    state.permissions.includes("sales.orders.view") ||
    state.permissions.includes("sales.payment.receive")
  );
}

function showMain() {
  $("login-view").hidden = true;
  $("main-view").hidden = false;
  $("session-role").textContent = state.role || "";
  const isAdmin = state.role === "admin";
  $("menu-setup-link").hidden = !isAdmin;
  $("shop-settings-link").hidden = !isAdmin;
  $("settings-link").hidden = !isAdmin;
  $("users-link").hidden = !(isAdmin && state.permissions.includes("staff.manage"));
  const terminalsLink = $("terminals-link");
  if (terminalsLink) {
    terminalsLink.hidden = !(isAdmin && state.permissions.includes("staff.manage"));
  }
  const allowed = canViewReports();
  $("denied-block").hidden = allowed;
  $("reports-shell").hidden = !allowed;
  $("tab-types").hidden = !isAdmin;
  $("tab-items").hidden = !isAdmin;
  $("tab-stations").hidden = !isAdmin;
  $("tab-hourly").hidden = !isAdmin;
  $("tab-audit").hidden = !isAdmin;
  $("tab-rider-cash").hidden = !isAdmin;
  $("tab-commission").hidden = !isAdmin;
  $("tab-delivery").hidden = !isAdmin;
}

function money() {
  return state.report?.money || { currencyLabel: "", currencyDecimals: 2 };
}

function formatMoney(cents) {
  const m = money();
  const decimals = Number.isFinite(m.currencyDecimals) ? m.currencyDecimals : 2;
  const n = Number(cents || 0) / 10 ** decimals;
  const label = m.currencyLabel || m.currencyCode || "";
  const body = n.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return label ? `${label} ${body}` : body;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setStatus(message, ok = true) {
  const el = $("filter-status");
  el.hidden = !message;
  el.textContent = message || "";
  el.className = `status-line ${ok ? "ok" : "err"}`;
}

function tableHtml(headers, rows) {
  if (!rows.length) {
    return `<p class="empty">No rows for this filter.</p>`;
  }
  return `<div class="reports-table-wrap"><table class="reports-table">
    <thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows
      .map(
        (row) =>
          `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

function renderKpis() {
  const s = state.report?.summary;
  if (!s) {
    $("kpi-grid").innerHTML = "";
    return;
  }
  // Sales are bills only. Advance received is customer money, not sales.
  const cards = [
    ["Orders", String(s.orderCount)],
    ["Sales total", formatMoney(s.totalCents)],
    ["Cash", formatMoney(s.cashCents)],
    ["Bank", formatMoney(s.bankCents)],
    ["Credit given", formatMoney(s.creditCents)],
    ["Paid from advance", formatMoney(s.advanceUsedCents || 0)],
    ["Credit collected", formatMoney(s.creditCollectedCents || 0)],
    ["Advance received", formatMoney(s.advanceReceivedCents || 0)],
    ...(s.payoutsCents ? [["Payouts", formatMoney(s.payoutsCents)]] : []),
    ["Cash in hand", formatMoney(s.cashInHandCents ?? s.cashCents)],
    ["Outstanding", formatMoney(s.outstandingCents)],
  ];
  $("kpi-grid").innerHTML = cards
    .map(
      ([label, value]) =>
        `<article class="reports-kpi"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></article>`
    )
    .join("");
}


/* ---------- Standard report filters (per tab, in the browser) ---------- */
function tabFilter(tab) {
  if (!state.tabFilters[tab]) state.tabFilters[tab] = {};
  return state.tabFilters[tab];
}
function bindTabFilter(id, tab, key, render) {
  $(id)?.addEventListener("change", (e) => {
    tabFilter(tab)[key] = e.target.value;
    render();
  });
}
function billsAll() {
  return state.report?.paymentBills || [];
}
function typeOptions() {
  const types = [...new Set(billsAll().map((b) => b.orderType).filter(Boolean))].sort();
  return [["", "All types"], ...types.map((t) => [t, t])];
}
function modeOptions() {
  const banks = new Set();
  for (const b of billsAll()) for (const a of b.bankAccounts || []) banks.add(a.shortLabel || a.label || "Bank");
  return [["", "All modes"], ["Cash", "Cash"], ...[...banks].sort().map((n) => [n, n]), ["Credit", "Credit"], ["Unpaid", "Unpaid"]];
}
function billMatchesMode(b, mode) {
  if (!mode) return true;
  if (mode === "Cash") return Number(b.cashCents) > 0;
  if (mode === "Credit") return Number(b.creditCents) > 0;
  if (mode === "Unpaid") return Number(b.outstandingCents) > 0;
  return (b.bankAccounts || []).some((a) => (a.shortLabel || a.label) === mode);
}
function sumBy(list, key) {
  return list.reduce((n, r) => n + Number(r[key] || 0), 0);
}
function paidOf(b) {
  return Number(b.cashCents || 0) + Number(b.bankCents || 0);
}

function renderDaily() {
  const f = tabFilter("daily");
  const bills = billsAll().filter((b) => !f.type || b.orderType === f.type);
  const days = new Map();
  for (const b of bills) {
    const d = days.get(b.businessDate) || { businessDate: b.businessDate, orderCount: 0, itemsCents: 0, discountCents: 0, deliveryCents: 0, addedTaxCents: 0, taxCents: 0, totalCents: 0, paidCents: 0, creditCents: 0, outstandingCents: 0 };
    d.orderCount += 1;
    d.discountCents += Number(b.discountCents || 0);
    // Saved goods are after the discount: Items = goods + discount, so that
    // Items − Discount + Delivery (+ tax added on top) = Total on every row.
    d.itemsCents += Number(b.goodsCents || 0) + Number(b.discountCents || 0);
    d.deliveryCents += Number(b.deliveryCents || 0);
    d.addedTaxCents += Math.max(0, Number(b.totalCents || 0) - Number(b.goodsCents || 0) - Number(b.deliveryCents || 0));
    d.taxCents += Number(b.taxCents || 0);
    d.totalCents += Number(b.totalCents || 0);
    d.paidCents += paidOf(b);
    d.creditCents += Number(b.creditCents || 0);
    d.outstandingCents += Number(b.outstandingCents || 0);
    days.set(b.businessDate, d);
  }
  const list = [...days.values()].sort((a, b) => String(a.businessDate).localeCompare(String(b.businessDate)));
  const t = (k) => sumBy(list, k);
  const taxAdded = t("addedTaxCents") > 0;
  const rows = list.map((d) => [
    escapeHtml(d.businessDate),
    String(d.orderCount),
    escapeHtml(formatMoney(d.itemsCents)),
    d.discountCents ? `<span class="reports-warn">−${escapeHtml(formatMoney(d.discountCents))}</span>` : "—",
    d.deliveryCents ? escapeHtml(formatMoney(d.deliveryCents)) : "—",
    ...(taxAdded ? [escapeHtml(formatMoney(d.addedTaxCents))] : []),
    escapeHtml(formatMoney(d.totalCents)),
    `<small class="muted">${escapeHtml(formatMoney(d.taxCents))}</small>`,
    escapeHtml(formatMoney(d.paidCents)),
    escapeHtml(formatMoney(d.creditCents)),
    escapeHtml(formatMoney(d.outstandingCents)),
  ]);
  $("panel-daily").innerHTML = `
    <h2>Daily sales</h2>
    ${stdFilterRow(selectHtml("f-daily-type", "Order type", typeOptions(), f.type || ""))}
    ${stdCards([
      ["Orders", String(t("orderCount"))],
      ["Sales total", formatMoney(t("totalCents"))],
      ["Discount", formatMoney(t("discountCents")), t("discountCents") > 0 ? "is-warn" : ""],
      ["Cash + bank", formatMoney(t("paidCents"))],
      ["Credit", formatMoney(t("creditCents"))],
      ["Outstanding", formatMoney(t("outstandingCents")), t("outstandingCents") > 0 ? "is-warn" : ""],
    ])}
    ${stdTable(
      ["Date", "Orders", "Items", "Discount", "Delivery", ...(taxAdded ? ["Tax added"] : []), "Total", taxAdded ? "Tax" : "Tax (in total)", "Cash/Bank", "Credit", "Outstanding"],
      rows,
      ["Total", String(t("orderCount")), escapeHtml(formatMoney(t("itemsCents"))), t("discountCents") ? `−${escapeHtml(formatMoney(t("discountCents")))}` : "—",
        t("deliveryCents") ? escapeHtml(formatMoney(t("deliveryCents"))) : "—", ...(taxAdded ? [escapeHtml(formatMoney(t("addedTaxCents")))] : []),
        escapeHtml(formatMoney(t("totalCents"))), escapeHtml(formatMoney(t("taxCents"))), escapeHtml(formatMoney(t("paidCents"))), escapeHtml(formatMoney(t("creditCents"))), escapeHtml(formatMoney(t("outstandingCents")))]
    )}
    <p class="muted">Items − Discount + Delivery${taxAdded ? " + Tax added" : ""} = Total.${taxAdded ? "" : " Tax is included in the prices."}</p>`;
  bindTabFilter("f-daily-type", "daily", "type", renderDaily);
}

function paymentTokenLabel(tokenNumber) {
  if (tokenNumber == null || tokenNumber === "") return "—";
  const n = Number(tokenNumber);
  if (!Number.isFinite(n)) return String(tokenNumber);
  return String(n).padStart(3, "0");
}

/** "0.650 · BBK" style bank cell: amount + the account(s) it went to. */
function bankCellHtml(cents, accounts) {
  if (!Number(cents)) return escapeHtml(formatMoney(cents));
  const names = (accounts || []).map((a) => a.label).filter(Boolean);
  return `${escapeHtml(formatMoney(cents))}${names.length ? `<br><small class="reports-bank-name">${escapeHtml(names.join(", "))}</small>` : ""}`;
}

function bankAccountsHtml(list) {
  const rows = list || [];
  if (!rows.length) return `<h3 class="reports-subhead">Bank accounts</h3><p class="empty">No bank payments in this range.</p>`;
  const total = rows.reduce(
    (t, r) => ({
      counterBills: t.counterBills + r.counterBills,
      counterCents: t.counterCents + r.counterCents,
      riderCents: t.riderCents + r.riderCents,
      receiptCents: t.receiptCents + Number(r.receiptCents || 0),
      advanceCents: t.advanceCents + Number(r.advanceCents || 0),
      payoutCents: t.payoutCents + Number(r.payoutCents || 0),
      officeCents: t.officeCents + Number(r.officeCents || 0),
      transferCents: t.transferCents + Number(r.transferCents || 0),
      openingCents: t.openingCents + Number(r.openingCents || 0),
      balanceCents: t.balanceCents + Number(r.balanceCents || 0),
      totalCents: t.totalCents + r.totalCents,
    }),
    { counterBills: 0, counterCents: 0, riderCents: 0, receiptCents: 0, advanceCents: 0, payoutCents: 0, officeCents: 0, transferCents: 0, openingCents: 0, balanceCents: 0, totalCents: 0 }
  );
  const paidOut = total.payoutCents > 0;
  const office = rows.some((r) => Number(r.officeCents || 0) !== 0);
  const moved = rows.some((r) => Number(r.transferCents || 0) !== 0);
  // Opening (first shift's opening amounts) and Balance = Opening + Total in − Paid out ± Office ± Transfers.
  const opened = rows.some((r) => r.openingCents != null);
  const money = (c) => (c == null ? "—" : escapeHtml(formatMoney(c)));
  const detail = (r) => {
    const bills = r.bills.map((b) => `<tr><td>${escapeHtml(paymentTokenLabel(b.tokenNumber))}</td><td>${escapeHtml(b.orderNumber || "")}</td><td>${escapeHtml(b.businessDate || "")}</td><td>${escapeHtml(b.customerName || "—")}</td><td class="num">${escapeHtml(formatMoney(b.cents))}</td></tr>`);
    const rider = r.riderTransfers.map((t) => `<tr><td>🛵 Rider</td><td>${escapeHtml(t.riderName || "")}</td><td>${escapeHtml(t.businessDate || "")}</td><td>Rider settlement (bank)</td><td class="num">${escapeHtml(formatMoney(t.cents))}</td></tr>`);
    rider.push(...(r.receipts || []).map((t) => `<tr><td>💰 Receipt</td><td>${escapeHtml(t.receiptNo || "")}</td><td>${escapeHtml(t.businessDate || "")}</td><td>${escapeHtml(t.customerName || "")} (credit collected)</td><td class="num">${escapeHtml(formatMoney(t.cents))}</td></tr>`));
    rider.push(...(r.advances || []).map((t) => `<tr><td>💵 Advance</td><td>${escapeHtml(t.ref || "")}</td><td>${escapeHtml(t.businessDate || "")}</td><td>${escapeHtml(t.customerName || "")} (${t.kind === "RETURNED" ? "advance given back" : "advance received"})</td><td class="num">${escapeHtml(formatMoney(t.cents))}</td></tr>`));
    return `<details class="reports-bank-detail"><summary>${escapeHtml(r.label)} — ${r.bills.length + r.riderTransfers.length + (r.receipts || []).length + (r.advances || []).length} payments</summary>
      <div class="reports-table-wrap"><table class="reports-table"><thead><tr><th>Token</th><th>Invoice / Rider</th><th>Date</th><th>Customer</th><th class="num">Amount</th></tr></thead>
      <tbody>${[...bills, ...rider].join("")}</tbody></table></div></details>`;
  };
  return `<h3 class="reports-subhead">Bank accounts</h3>
    <p class="muted">Bank money per account: counter bills and rider bank transfers. Tap an account to see every payment.${opened
      ? ` Opening = the shift's opening amounts${rows.find((r) => r.openingFrom)?.openingFrom ? ` (${escapeHtml(rows.find((r) => r.openingFrom).openingFrom)})` : ""}; Balance = Opening + Total in − Paid out ± Office ± Transfers.`
      : ""}</p>
    ${tableHtml(
      ["Account", ...(opened ? ["Opening"] : []), "Counter bills", "Counter amount", "Rider transfers", "Credit collected", "Advance (in − back)", "Total in", ...(paidOut ? ["Paid out"] : []), ...(office ? ["Office (in − out)"] : []), ...(moved ? ["Transfers (in − out)"] : []), ...(opened ? ["Balance"] : [])],
      [
        ...rows.map((r) => [
          `<strong>${escapeHtml(r.label)}</strong>`,
          ...(opened ? [money(r.openingCents)] : []),
          String(r.counterBills),
          escapeHtml(formatMoney(r.counterCents)),
          escapeHtml(formatMoney(r.riderCents)),
          escapeHtml(formatMoney(r.receiptCents || 0)),
          escapeHtml(formatMoney(r.advanceCents || 0)),
          `<strong>${escapeHtml(formatMoney(r.totalCents))}</strong>`,
          ...(paidOut ? [escapeHtml(formatMoney(r.payoutCents || 0))] : []),
          ...(office ? [escapeHtml(formatMoney(r.officeCents || 0))] : []),
          ...(moved ? [escapeHtml(formatMoney(r.transferCents || 0))] : []),
          ...(opened ? [r.balanceCents == null ? "—" : `<strong>${money(r.balanceCents)}</strong>`] : []),
        ]),
        [
          "<strong>All banks</strong>",
          ...(opened ? [`<strong>${money(total.openingCents)}</strong>`] : []),
          `<strong>${total.counterBills}</strong>`,
          `<strong>${escapeHtml(formatMoney(total.counterCents))}</strong>`,
          `<strong>${escapeHtml(formatMoney(total.riderCents))}</strong>`,
          `<strong>${escapeHtml(formatMoney(total.receiptCents))}</strong>`,
          `<strong>${escapeHtml(formatMoney(total.advanceCents))}</strong>`,
          `<strong>${escapeHtml(formatMoney(total.totalCents))}</strong>`,
          ...(paidOut ? [`<strong>${escapeHtml(formatMoney(total.payoutCents))}</strong>`] : []),
          ...(office ? [`<strong>${escapeHtml(formatMoney(total.officeCents))}</strong>`] : []),
          ...(moved ? [`<strong>${escapeHtml(formatMoney(total.transferCents))}</strong>`] : []),
          ...(opened ? [`<strong>${money(total.balanceCents)}</strong>`] : []),
        ],
      ]
    )}
    ${rows.map(detail).join("")}`;
}

/** "C-00072 Name · 3344…" — customer number, name and phone of a bill. */
function customerCellHtml(r) {
  const name = String(r.customerName || "").trim();
  const phone = String(r.customerPhone || "").trim();
  if (!name && !phone && !r.customerCode) return "—";
  return `${r.customerCode ? `<span class="reports-cust-code">${escapeHtml(r.customerCode)}</span> ` : ""}${escapeHtml(name || "—")}${phone ? `<br><small class="muted">${escapeHtml(phone)}</small>` : ""}`;
}

/** Payment mode parts: [{name: "Cash"|"Ila"|"Credit", cents}] for one bill. */
function paymentModeParts(r) {
  const parts = [];
  if (Number(r.cashCents) > 0) parts.push({ name: "Cash", cents: Number(r.cashCents) });
  const banks = r.bankAccounts || [];
  if (banks.length) for (const b of banks) parts.push({ name: b.shortLabel || b.label || "Bank", cents: Number(b.cents) });
  else if (Number(r.bankCents) > 0) parts.push({ name: "Bank", cents: Number(r.bankCents) });
  if (Number(r.creditCents) > 0) parts.push({ name: "Credit", cents: Number(r.creditCents) });
  if (Number(r.advanceCents) > 0) parts.push({ name: "Advance", cents: Number(r.advanceCents) });
  return parts;
}
function paymentModeText(r, withAmounts) {
  const parts = paymentModeParts(r);
  if (!parts.length) return "—";
  if (parts.length === 1 || !withAmounts) return parts.map((p) => p.name).join(" + ");
  return parts.map((p) => `${p.name} ${formatMoney(p.cents)}`).join(" + ");
}

/** Cash in hand: bills + credit collected + advance received − advance given back (all cash). */
function cashInHandHtml() {
  const c = state.report?.cashInHand;
  if (!c) return "";
  return `<h3 class="reports-subhead">Cash in hand</h3>
    ${tableHtml(["", "Amount"], [
      ["Cash from bills", escapeHtml(formatMoney(c.billsCents))],
      ["+ Credit collected (cash)", escapeHtml(formatMoney(c.creditCollectedCents))],
      ["+ Advance received (cash)", escapeHtml(formatMoney(c.advanceInCents))],
      ["− Advance given back (cash)", escapeHtml(formatMoney(c.advanceOutCents))],
      ...(c.riderBankCents ? [["− Rider cash paid into bank", escapeHtml(formatMoney(c.riderBankCents))]] : []),
      ...(c.payoutsCents ? [["− Payouts (drawer cash)", escapeHtml(formatMoney(c.payoutsCents))]] : []),
      ...(c.officeCents ? [[c.officeCents < 0 ? "− Office entries (cash)" : "+ Office entries (cash)", escapeHtml(formatMoney(Math.abs(c.officeCents)))]] : []),
      ...(c.transfersCents ? [[c.transfersCents < 0 ? "− Transfers out of the drawer" : "+ Transfers into the drawer", escapeHtml(formatMoney(Math.abs(c.transfersCents)))]] : []),
      ["<strong>= Cash in hand</strong>", `<strong>${escapeHtml(formatMoney(c.totalCents))}</strong>`],
    ])}${cashAccountsHtml()}`;
}

/** Drawer / locker / petty: Opening + money in − out (this range) = Balance. */
function cashAccountsHtml() {
  const list = state.report?.cashAccounts || [];
  if (!list.some((a) => a.openingCents != null)) return "";
  const money = (c) => (c == null ? "—" : escapeHtml(formatMoney(c)));
  const sum = (k) => list.reduce((n, a) => n + Number(a[k] || 0), 0);
  return `<h3 class="reports-subhead">Cash accounts</h3>
    <p class="muted">Opening = the shift's opening amounts (${escapeHtml(list[0].openingFrom || "")}); Balance = Opening + In − Out.</p>
    ${tableHtml(["Account", "Opening", "In", "Out", "Balance"], [
      ...list.map((a) => [`<strong>${escapeHtml(a.label)}</strong>`, money(a.openingCents),
        escapeHtml(formatMoney(a.inCents || 0)), escapeHtml(formatMoney(a.outCents || 0)),
        a.balanceCents == null ? "—" : `<strong>${money(a.balanceCents)}</strong>`]),
      ["<strong>All cash</strong>", `<strong>${money(sum("openingCents"))}</strong>`,
        `<strong>${money(sum("inCents"))}</strong>`, `<strong>${money(sum("outCents"))}</strong>`, `<strong>${money(sum("balanceCents"))}</strong>`],
    ])}`;
}

/** Opening amounts and closing counts per shift (no expected amounts: the count is blind). */
function moneyCountsHtml() {
  const list = state.report?.moneyCounts || [];
  if (!list.length) return "";
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
  return `<h3 class="reports-subhead">Opening &amp; closing amounts</h3>
    <p class="muted">What each shift started with and what was counted at close. The office compares them in GTCT Analytics.</p>
    ${list.map((c) => {
      const keys = [];
      for (const l of [...(c.open?.lines || []), ...(c.close?.lines || [])]) if (!keys.some((k) => k.key === l.key)) keys.push({ key: l.key, label: l.label });
      const openBy = new Map((c.open?.lines || []).map((l) => [l.key, l]));
      const closeBy = new Map((c.close?.lines || []).map((l) => [l.key, l]));
      const unchecked = c.open && c.open.source !== "ADMIN";
      const head = `<p><strong>${escapeHtml(c.businessDate)}</strong> · shift ${escapeHtml(time(c.openedAt))}${c.closedAt ? `–${escapeHtml(time(c.closedAt))}` : " (open)"}
        · Opening: ${c.open ? (unchecked ? `<span class="reports-warn">not checked by an Admin (${(c.open.lines || []).some((l) => l.lastCloseCents != null) ? "copied from the last close" : "no earlier close"})</span>` : `checked by ${escapeHtml(c.open.countedBy || "Admin")}`) : "—"}
        · Closing count: ${c.close ? `by ${escapeHtml(c.close.countedBy || "Admin")}` : "not yet"}</p>`;
      const rows = keys.map(({ key, label }) => {
        const o = openBy.get(key);
        const cl = closeBy.get(key);
        const changed = o && o.lastCloseCents != null && o.cents !== o.lastCloseCents;
        return [
          escapeHtml(label),
          o && o.lastCloseCents != null ? escapeHtml(formatMoney(o.lastCloseCents)) : "—",
          o ? (changed ? `<span class="reports-warn">${escapeHtml(formatMoney(o.cents))}</span>` : escapeHtml(formatMoney(o.cents))) : "—",
          changed ? escapeHtml(o.note || "") : "",
          cl ? `<strong>${escapeHtml(formatMoney(cl.cents))}</strong>` : "—",
        ];
      });
      const notes = [c.open?.note ? `Opening note: ${c.open.note}` : "", c.close?.note ? `Closing note: ${c.close.note}` : ""].filter(Boolean);
      return head + tableHtml(["Account", "Last close", "Opening", "Why different", "Closing count"], rows)
        + (notes.length ? `<p class="muted">${notes.map(escapeHtml).join(" · ")}</p>` : "");
    }).join("")}`;
}

/** Transfers between the shop's own accounts. */
function transfersHtml() {
  const list = state.report?.transfers?.list || [];
  if (!list.length) return "";
  return `<h3 class="reports-subhead">Transfers</h3>
    <p class="muted">Money moved between the shop's own accounts (drawer, locker, petty cash, banks).</p>
    ${tableHtml(["No.", "Date", "From → To", "Note", "Office", "Amount"], list.map((t) => {
      const off = t.status === "CANCELLED";
      const amt = escapeHtml(formatMoney(t.amountCents));
      return [`#${escapeHtml(String(t.transferNo))}`, escapeHtml(t.businessDate), `${escapeHtml(t.from.label)} → ${escapeHtml(t.to.label)}`,
        escapeHtml(t.note || "") + (off ? `<br><small class="muted">Cancelled: ${escapeHtml(t.cancelReason || "")}</small>` : ""),
        off ? "Cancelled" : t.officePosted ? "Posted" : "Waiting", off ? `<s>${amt}</s>` : `<strong>${amt}</strong>`];
    }))}`;
}

/** Bill numbers of a receipt: short on the row ("19 bills · A …"), tap to see all (wraps). */
function billsCellHtml(numbers, esc) {
  const list = (numbers || []).filter(Boolean);
  if (list.length <= 2) return esc(list.join(", ")) || "—";
  return `<details class="bills-more"><summary>${list.length} bills · ${esc(list[0])} …</summary><div class="bills-list">${esc(list.join(", "))}</div></details>`;
}

const OFFICE_TYPE = { purchase: "Purchase", expense: "Expense", payment: "Payment", receipt: "Receipt" };
/** Money the office recorded in Analytics for this shop (not entered at the POS). */
function officeHtml() {
  const o = state.report?.office;
  const list = o?.list || [];
  if (!list.length) return "";
  const where = (x) => (x.where === "cash" ? "Drawer cash" : x.where === "petty" ? "Petty cash" : x.where === "bank" ? (x.bankName || "Bank") : (x.mode || "—"));
  return `<h3 class="reports-subhead">Office entries</h3>
    <p class="muted">Recorded by the office in GTCT Analytics for this shop (counted from ${escapeHtml(o.startDate || "")}). Payouts made here are not repeated.</p>
    ${tableHtml(
      ["Date", "Type", "Party", "Category", "Paid from / to", "Note", "Amount"],
      list.map((x) => [
        escapeHtml(x.businessDate),
        escapeHtml(OFFICE_TYPE[x.type] || x.type),
        escapeHtml(x.partyName || "—"),
        escapeHtml(x.category || ""),
        escapeHtml(where(x)),
        escapeHtml([x.billNo ? `Bill ${x.billNo}` : "", x.note].filter(Boolean).join(" · ")),
        x.signedCents ? `<strong>${x.signedCents < 0 ? "−" : "+"}${escapeHtml(formatMoney(Math.abs(x.signedCents)))}</strong>` : `${escapeHtml(formatMoney(x.cents))} <small class="muted">(credit)</small>`,
      ])
    )}`;
}

const PAYOUT_KIND = { PURCHASE: "Purchase", EXPENSE: "Expense", SALARY: "Salary", OTHER: "Other" };
/** Quick payouts (Money menu): what was paid, from which accounts, and whether the office has the details. */
const PAY_TYPE_LABEL = { SUPPLIER: "Supplier payment", SALARY: "Salary", ADVANCE: "Staff advance", BILL: "Bill" };
function payoutsHtml() {
  const p = state.report?.payouts;
  const list = p?.list || [];
  if (!list.length) return "";
  const where = (x) => (x.account === "CASH" ? "Drawer cash" : x.account === "PETTY" ? "Petty cash" : x.bankName || "Bank");
  return `<h3 class="reports-subhead">Payouts</h3>
    <p class="muted">Money paid out at the shop. Drawer cash ${escapeHtml(formatMoney(p.cashCents))} · Petty cash ${escapeHtml(formatMoney(p.pettyCents))} · Bank ${escapeHtml(formatMoney(p.bankCents))}.</p>
    ${tableHtml(
      ["No.", "Date", "What for", "Paid from", "Note", "Office", "Amount"],
      list.map((x) => {
        const off = x.status === "CANCELLED";
        const amt = escapeHtml(formatMoney(x.totalCents));
        return [
          `#${escapeHtml(String(x.payoutNo))}`,
          escapeHtml(x.businessDate || ""),
          escapeHtml(PAY_TYPE_LABEL[x.payType] || PAYOUT_KIND[x.kind] || x.kind)
            + ((x.partyName || x.payTo?.name) ? `<br><small>${escapeHtml(x.partyName || x.payTo.name)}${x.payTo?.code ? ` · ${escapeHtml(x.payTo.code)}` : ""}</small>` : "")
            + (x.payMonth ? `<br><small>${escapeHtml(x.payMonth)}</small>` : ""),
          escapeHtml(x.parts.map((y) => (x.parts.length > 1 ? `${where(y)} ${formatMoney(y.amountCents)}` : where(y))).join(" + ")),
          escapeHtml(x.note || "") + (off ? `<br><small class="muted">Cancelled: ${escapeHtml(x.cancelReason || "")}</small>` : ""),
          off ? "Cancelled" : x.detailsStatus === "COMPLETE" ? "Complete" : "Needs details",
          off ? `<s>${amt}</s>` : `<strong>${amt}</strong>`,
        ];
      })
    )}`;
}

/** Advance tab: customer money kept with the shop. */
function renderAdvance() {
  const a = state.report?.advance;
  const panel = $("panel-advance");
  if (!panel) return;
  if (!a) {
    panel.innerHTML = `<h2>Advance</h2><p class="empty">No advance data.</p>`;
    return;
  }
  const who = (m) => `${m.customerCode ? `<span class="reports-cust-code">${escapeHtml(m.customerCode)}</span> ` : ""}${escapeHtml(m.name || "")}`;
  const rows = a.movements.map((m) => [
    escapeHtml(m.businessDate),
    who(m),
    escapeHtml(m.label),
    escapeHtml(m.ref || "—"),
    m.cashCents ? escapeHtml(formatMoney(m.cashCents)) : "—",
    m.bankCents ? `${escapeHtml(formatMoney(m.bankCents))}${m.bankShort ? ` <small class="reports-bank-name">${escapeHtml(m.bankShort)}</small>` : ""}` : "—",
    `<strong class="${m.amountCents < 0 ? "reports-warn" : ""}">${m.amountCents < 0 ? "−" : "+"}${escapeHtml(formatMoney(Math.abs(m.amountCents)))}</strong>`,
    escapeHtml(m.by || ""),
  ]);
  panel.innerHTML = `
    <h2>Advance</h2>
    <p class="muted">Money customers left with the shop (extra paid, or kept from a cancelled bill). Not part of sales.</p>
    ${stdCards([
      ["Opening advance", formatMoney(a.openingCents)],
      ["Received", `+${formatMoney(a.receivedCents)}`],
      ["Used on bills", `−${formatMoney(a.usedOnBillsCents)}`],
      ["Used on receipts", `−${formatMoney(a.usedOnReceiptsCents)}`],
      ["Given back", `−${formatMoney(a.returnedCents)}`],
      ["Closing advance", formatMoney(a.closingCents)],
    ])}
    ${stdDetails("advance:moves", "Movements", `${rows.length} entr${rows.length === 1 ? "y" : "ies"}`,
      stdTable(["Date", "Customer", "What", "Bill / Receipt", "Cash", "Bank", "Amount", "By"], rows,
        ["Total", "", "", "", "", "", escapeHtml(formatMoney(a.movements.reduce((n, m) => n + m.amountCents, 0))), ""]))}
    ${stdDetails("advance:balances", "Customer balances (now)", `${a.customers.length} customer${a.customers.length === 1 ? "" : "s"}`,
      stdTable(["Customer", "Phone", "Advance now"],
        a.customers.map((c) => [who(c), escapeHtml(c.phone || ""), `<strong>${escapeHtml(formatMoney(c.balanceCents))}</strong>`]),
        ["Total", "", escapeHtml(formatMoney(a.customers.reduce((n, c) => n + c.balanceCents, 0)))]))}`;
  bindStdDetails(panel);
}

/** Credit tab: given, collected (cash / bank / advance), due. */
function renderCredit() {
  const c = state.report?.credit;
  const panel = $("panel-credit");
  if (!panel) return;
  if (!c) {
    panel.innerHTML = `<h2>Credit</h2><p class="empty">No credit data.</p>`;
    return;
  }
  const who = (m) => `${m.customerCode ? `<span class="reports-cust-code">${escapeHtml(m.customerCode)}</span> ` : ""}${escapeHtml(m.name || "")}`;
  const rows = c.customers.map((r) => [
    who(r),
    escapeHtml(r.phone || ""),
    escapeHtml(formatMoney(r.givenCents)),
    escapeHtml(formatMoney(r.collectedCents)),
    `<strong>${escapeHtml(formatMoney(r.dueNowCents))}</strong>`,
    r.advanceCents ? escapeHtml(formatMoney(r.advanceCents)) : "—",
  ]);
  const sum = (k) => c.customers.reduce((n, r) => n + Number(r[k] || 0), 0);
  panel.innerHTML = `
    <h2>Credit</h2>
    ${stdCards([
      ["Opening due", formatMoney(c.openingDueCents)],
      ["Credit given", `+${formatMoney(c.givenCents)}`],
      ["Collected", `−${formatMoney(c.collectedCents)}`],
      ["Closing due", formatMoney(c.closingDueCents), c.closingDueCents > 0 ? "is-warn" : ""],
    ])}
    <p class="muted">Collected: cash ${escapeHtml(formatMoney(c.collectedCashCents))} · bank ${escapeHtml(formatMoney(c.collectedBankCents))} · advance ${escapeHtml(formatMoney(c.collectedAdvanceCents))}</p>
    ${stdDetails("credit:customers", "By customer", `${rows.length} customer${rows.length === 1 ? "" : "s"}`,
      stdTable(["Customer", "Phone", "Given", "Collected", "Due now", "Advance"], rows,
        ["Total", "", escapeHtml(formatMoney(sum("givenCents"))), escapeHtml(formatMoney(sum("collectedCents"))), escapeHtml(formatMoney(sum("dueNowCents"))), escapeHtml(formatMoney(sum("advanceCents")))]))}
    ${creditReceiptsHtml()}`;
  bindStdDetails(panel);
}

/** Credit collected (payment receipts) in the range. */
function creditReceiptsHtml() {
  const list = state.report?.creditReceipts || [];
  const cc = state.report?.creditCollected || { cashCents: 0, bankCents: 0, totalCents: 0, count: 0 };
  if (!list.length) return "";
  const rows = list.map((r) => [
    escapeHtml(r.receiptNo),
    escapeHtml(r.businessDate || ""),
    `${r.customerCode ? `<span class="reports-cust-code">${escapeHtml(r.customerCode)}</span> ` : ""}${escapeHtml(r.customerName || "")}`,
    billsCellHtml(r.lines.map((l) => l.orderNumber), escapeHtml),
    escapeHtml(formatMoney(r.cashCents)),
    r.bankCents ? `${escapeHtml(formatMoney(r.bankCents))}${r.bankShort ? ` <small class="reports-bank-name">${escapeHtml(r.bankShort)}</small>` : ""}` : escapeHtml(formatMoney(0)),
    r.advanceCents ? escapeHtml(formatMoney(r.advanceCents)) : "—",
    `<strong>${escapeHtml(formatMoney(r.totalCents))}</strong>`,
    r.status === "ACTIVE" ? escapeHtml(r.createdBy || "") : `<span class="reports-warn">Cancelled</span>`,
  ]);
  return stdDetails(
    "payments:receipts",
    "Credit collected (receipts)",
    `${cc.count} receipt${cc.count === 1 ? "" : "s"} · ${formatMoney(cc.totalCents)}`,
    stdTable(
      ["Receipt", "Date", "Customer", "Bills", "Cash", "Bank", "Advance", "Total", "By"],
      rows,
      ["Total", "", "", "", escapeHtml(formatMoney(cc.cashCents)), escapeHtml(formatMoney(cc.bankCents)), escapeHtml(formatMoney(cc.advanceCents || 0)), escapeHtml(formatMoney(cc.totalCents)), ""]
    )
  );
}

function renderPayments() {
  const f = tabFilter("payments");
  const bills = billsAll().filter((b) => (!f.type || b.orderType === f.type) && billMatchesMode(b, f.mode));
  const filtered = Boolean(f.type || f.mode);
  const status = { PAID: 0, CREDIT: 0, PARTIAL: 0, UNPAID: 0 };
  for (const b of bills) status[b.paymentStatus] = (status[b.paymentStatus] || 0) + 1;
  const billRows = bills.map((r) => [
    escapeHtml(r.orderNumber || ""),
    escapeHtml(paymentTokenLabel(r.tokenNumber)),
    escapeHtml(r.businessDate || ""),
    escapeHtml(r.orderType || ""),
    customerCellHtml(r),
    escapeHtml(r.paymentStatus || ""),
    Number(r.discountCents || 0) ? `<span class="reports-warn">−${escapeHtml(formatMoney(r.discountCents))}</span>` : "—",
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(formatMoney(paidOf(r) + Number(r.creditCents || 0))),
    `<span class="reports-pay-mode">${escapeHtml(paymentModeText(r, true))}</span>`,
    escapeHtml(formatMoney(r.outstandingCents)),
  ]);
  const tot = {
    total: sumBy(bills, "totalCents"),
    cash: sumBy(bills, "cashCents"),
    bank: sumBy(bills, "bankCents"),
    credit: sumBy(bills, "creditCents"),
    out: sumBy(bills, "outstandingCents"),
    discount: sumBy(bills, "discountCents"),
  };
  $("panel-payments").innerHTML = `
    <h2>Payments</h2>
    ${stdFilterRow(
      selectHtml("f-pay-type", "Order type", typeOptions(), f.type || "") +
        selectHtml("f-pay-mode", "Payment mode", modeOptions(), f.mode || "")
    )}
    ${stdCards([
      ["Bills", String(bills.length)],
      ...(tot.discount ? [["Discount", formatMoney(tot.discount), "is-warn"]] : []),
      ["Cash", formatMoney(tot.cash)],
      ["Bank", formatMoney(tot.bank)],
      ["Credit", formatMoney(tot.credit)],
      ...(sumBy(bills, "advanceCents") ? [["Paid from advance", formatMoney(sumBy(bills, "advanceCents"))]] : []),
      ["Outstanding", formatMoney(tot.out), tot.out > 0 ? "is-warn" : ""],
      ...(filtered ? [] : [["Credit collected", formatMoney(state.report?.creditCollected?.totalCents || 0)]]),
    ])}
    ${filtered ? "" : cashInHandHtml()}
    ${filtered ? "" : bankAccountsHtml(state.report?.bankAccounts)}
    ${filtered ? "" : payoutsHtml()}
    ${filtered ? "" : officeHtml()}
    ${filtered ? "" : transfersHtml()}
    ${filtered ? "" : moneyCountsHtml()}
    ${filtered ? "" : creditReceiptsHtml()}
    <h3 class="reports-subhead">By status</h3>
    ${stdTable(
      ["Status", "Bills"],
      ["PAID", "CREDIT", "PARTIAL", "UNPAID"].map((k) => [escapeHtml(k), String(status[k] || 0)]),
      ["Total", String(bills.length)]
    )}
    ${stdDetails(
      "payments:bill-wise",
      "Bill wise",
      `${bills.length} bill${bills.length === 1 ? "" : "s"}`,
      stdTable(
        ["Invoice", "Token", "Date", "Type", "Customer", "Status", "Discount", "Total", "Amount paid", "Payment mode", "Outstanding"],
        billRows,
        ["Total", "", "", "", "", "", tot.discount ? `−${escapeHtml(formatMoney(tot.discount))}` : "—", escapeHtml(formatMoney(tot.total)), escapeHtml(formatMoney(tot.cash + tot.bank + tot.credit)), "", escapeHtml(formatMoney(tot.out))]
      )
    )}`;
  bindTabFilter("f-pay-type", "payments", "type", renderPayments);
  bindTabFilter("f-pay-mode", "payments", "mode", renderPayments);
  bindStdDetails($("panel-payments"));
}

function renderTypes() {
  const list = state.report?.byOrderType || [];
  const rows = list.map((r) => [
    `<strong>${escapeHtml(r.orderType)}</strong>`,
    String(r.orderCount),
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(formatMoney(r.paidCents)),
    escapeHtml(formatMoney(r.creditCents)),
    escapeHtml(formatMoney(r.outstandingCents)),
  ]);
  const t = (k) => sumBy(list, k);
  $("panel-types").innerHTML = `
    <h2>Sales by order type</h2>
    ${stdCards(list.map((r) => [r.orderType, `${r.orderCount} · ${formatMoney(r.totalCents)}`]))}
    ${stdTable(
      ["Type", "Orders", "Total", "Cash/Bank", "Credit", "Outstanding"],
      rows,
      ["Total", String(t("orderCount")), escapeHtml(formatMoney(t("totalCents"))), escapeHtml(formatMoney(t("paidCents"))), escapeHtml(formatMoney(t("creditCents"))), escapeHtml(formatMoney(t("outstandingCents")))]
    )}`;
}

function renderItems() {
  const f = tabFilter("items");
  const cats = [...new Set((state.report?.categories || []).map((c) => c.category))];
  const items = (state.report?.items || []).filter((r) => !f.category || r.category === f.category);
  const categories = (state.report?.categories || []).filter((r) => !f.category || r.category === f.category);
  const catRows = categories.map((r) => [
    `<strong>${escapeHtml(r.category)}</strong>`,
    String(r.itemCount),
    String(r.quantity),
    escapeHtml(formatMoney(r.revenueCents)),
  ]);
  const itemRows = items.map((r) => [
    escapeHtml(r.itemName),
    escapeHtml(r.category),
    String(r.quantity),
    String(r.orderCount),
    escapeHtml(formatMoney(r.revenueCents)),
  ]);
  const top = items[0];
  $("panel-items").innerHTML = `
    <h2>Item &amp; category sales</h2>
    ${stdFilterRow(selectHtml("f-items-cat", "Category", [["", "All categories"], ...cats.map((c) => [c, c])], f.category || ""))}
    ${stdCards([
      ["Items sold", String(sumBy(items, "quantity"))],
      ["Revenue", formatMoney(sumBy(items, "revenueCents"))],
      ["Categories", String(categories.length)],
      ["Top item", top ? `${top.itemName} (${top.quantity})` : "—"],
    ])}
    <h3 class="reports-subhead">By category</h3>
    ${stdTable(["Category", "Items", "Qty", "Revenue"], catRows, ["Total", String(sumBy(categories, "itemCount")), String(sumBy(categories, "quantity")), escapeHtml(formatMoney(sumBy(categories, "revenueCents")))])}
    ${stdDetails(
      "items:by-item",
      "By item",
      `${items.length} items`,
      stdTable(["Item", "Category", "Qty", "Orders", "Revenue"], itemRows, ["Total", "", String(sumBy(items, "quantity")), "", escapeHtml(formatMoney(sumBy(items, "revenueCents")))])
    )}`;
  bindTabFilter("f-items-cat", "items", "category", renderItems);
  bindStdDetails($("panel-items"));
}

function renderUnpaid() {
  const f = tabFilter("unpaid");
  const all = state.report?.unpaid || [];
  const types = [...new Set(all.map((r) => r.orderType).filter(Boolean))].sort();
  const list = all.filter((r) => (!f.type || r.orderType === f.type) && (!f.status || r.paymentStatus === f.status));
  const rows = list.map((r) => [
    escapeHtml(r.orderNumber),
    escapeHtml(r.businessDate || ""),
    escapeHtml(r.orderType),
    customerCellHtml(r),
    escapeHtml(r.paymentStatus),
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(formatMoney(r.paidCents)),
    escapeHtml(formatMoney(r.creditOpenCents ?? r.creditCents)),
    r.creditCollectedCents ? escapeHtml(formatMoney(r.creditCollectedCents)) : "—",
    r.outstandingCents > 0 ? `<span class="reports-warn">${escapeHtml(formatMoney(r.outstandingCents))}</span>` : escapeHtml(formatMoney(0)),
  ]);
  $("panel-unpaid").innerHTML = `
    <h2>Unpaid &amp; credit</h2>
    ${stdFilterRow(
      selectHtml("f-unpaid-type", "Order type", [["", "All types"], ...types.map((t) => [t, t])], f.type || "") +
        selectHtml("f-unpaid-status", "Status", [["", "All"], ["UNPAID", "Unpaid"], ["PARTIAL", "Partial"], ["CREDIT", "Credit"]], f.status || "")
    )}
    ${stdCards([
      ["Bills", String(list.length)],
      ["Total", formatMoney(sumBy(list, "totalCents"))],
      ["Credit due", formatMoney(sumBy(list, "creditOpenCents"))],
      ["Outstanding", formatMoney(sumBy(list, "outstandingCents")), sumBy(list, "outstandingCents") > 0 ? "is-warn" : ""],
    ])}
    ${stdTable(
      ["Invoice", "Date", "Type", "Customer", "Status", "Total", "Cash/Bank", "Credit due", "Collected", "Outstanding"],
      rows,
      ["Total", "", "", "", "", escapeHtml(formatMoney(sumBy(list, "totalCents"))), escapeHtml(formatMoney(sumBy(list, "paidCents"))), escapeHtml(formatMoney(sumBy(list, "creditOpenCents"))), escapeHtml(formatMoney(sumBy(list, "creditCollectedCents"))), escapeHtml(formatMoney(sumBy(list, "outstandingCents")))]
    )}`;
  bindTabFilter("f-unpaid-type", "unpaid", "type", renderUnpaid);
  bindTabFilter("f-unpaid-status", "unpaid", "status", renderUnpaid);
}

/* ---------- Customers: totals per customer + statement ---------- */
function renderCustomers() {
  const panel = $("panel-customers");
  if (!panel) return;
  const picked = state.statement?.customer;
  panel.innerHTML = `
    <h2>Customer report</h2>
    <div class="cs-list">
      <div class="cs-pick">
        <input id="f-cust-q" type="search" placeholder="🔍 Search customer — name, phone or C-no." autocomplete="off" value="" />
        <div id="cs-hits" class="cs-hits" hidden></div>
      </div>
      ${picked ? "" : `<p class="empty">Search and select a customer to see their report and statement for the selected dates.</p>`}
    </div>
    <div id="cs-statement"></div>`;
  let timer = 0;
  const input = $("f-cust-q");
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => void searchCustomersForReport(input.value.trim()), 220);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("cs-hits").querySelector("[data-cust]")?.click();
    } else if (e.key === "Escape") {
      $("cs-hits").hidden = true;
    }
  });
  if (state.statement) paintStatement();
}

async function searchCustomersForReport(q) {
  const hits = $("cs-hits");
  if (!hits) return;
  if (!q) {
    hits.hidden = true;
    hits.innerHTML = "";
    return;
  }
  const res = await api(`/v1/customers?list=1&limit=12&q=${encodeURIComponent(q)}`);
  if (($("f-cust-q")?.value.trim() || "") !== q) return;
  const rows = res.ok ? res.json?.customers || [] : [];
  hits.hidden = false;
  hits.innerHTML = rows.length
    ? rows
        .map(
          (c) => `<button type="button" class="cs-hit" data-cust="${escapeHtml(c.customerId)}">
        ${c.customerCode ? `<span class="reports-cust-code">${escapeHtml(c.customerCode)}</span>` : ""}
        <strong>${escapeHtml(c.name || "—")}</strong>
        <span class="muted">${escapeHtml(c.phone || "")}</span>
        ${c.creditOpenCents > 0 ? `<span class="reports-warn cs-hit-due">Credit ${escapeHtml(formatMoney(c.creditOpenCents))}</span>` : ""}
      </button>`
        )
        .join("")
    : `<p class="muted cs-hit-empty">No customer found.</p>`;
  hits.querySelectorAll("[data-cust]").forEach((b) =>
    b.addEventListener("click", () => {
      hits.hidden = true;
      $("f-cust-q").value = "";
      void openStatement(b.dataset.cust);
    })
  );
}

function panelEmptyHint(show) {
  const p = document.querySelector("#panel-customers .cs-list > p.empty");
  if (p) p.hidden = !show;
}

async function openStatement(customerId) {
  const f = state.report?.filters || {};
  const from = $("filter-from")?.value || f.from;
  const to = $("filter-to")?.value || f.to;
  const host = $("cs-statement");
  host.innerHTML = `<p class="muted">Loading statement…</p>`;
  host.scrollIntoView({ behavior: "smooth", block: "start" });
  const res = await api(`/v1/reports/customer-statement?${new URLSearchParams({ customerId, from, to })}`);
  if (!res.ok) {
    host.innerHTML = `<p class="error">${escapeHtml(res.json?.error || (res.status === 404 ? "Restart the POS server to load statements." : "Could not load the statement."))}</p>`;
    return;
  }
  state.statement = res.json;
  state.statementCustomerId = customerId;
  panelEmptyHint(false);
  paintStatement();
  $("cs-statement").scrollIntoView({ behavior: "smooth", block: "start" });
}

function paintStatement() {
  const st = state.statement;
  const host = $("cs-statement");
  if (!st || !host) return;
  const c = st.customer;
  const dt = (d) => {
    const t = new Date(`${d}T12:00:00`);
    return Number.isFinite(t.getTime()) ? t.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : d;
  };
  const m = (v) => escapeHtml(formatMoney(v));
  const body = st.entries
    .map((e, i) => {
      if (e.kind === "OPENING") {
        return `<tr class="cs-receipt"><td>${escapeHtml(dt(e.date))}</td><td><strong>Opening balance</strong> <small class="muted">before the POS</small></td><td class="num"></td><td class="num"></td><td class="num"><span class="reports-warn">${m(e.creditCents)}</span></td><td class="num"></td><td class="num"><strong>${m(e.balanceCents)}</strong></td></tr>`;
      }
      if (e.kind === "RECEIPT") {
        return `<tr class="cs-receipt"><td>${escapeHtml(dt(e.date))}</td><td><strong>Receipt ${escapeHtml(e.receiptNo)}</strong>${e.paidVia ? ` <small class="muted">${escapeHtml(e.paidVia)}</small>` : ""}${e.note ? `<br><small class="muted">${escapeHtml(e.note)}</small>` : ""}</td><td class="num"></td><td class="num"></td><td class="num"></td><td class="num cs-in">${m(e.receiptCents)}</td><td class="num"><strong>${m(e.balanceCents)}</strong></td></tr>`;
      }
      const tok = e.tokenNumber != null ? `#${String(e.tokenNumber).padStart(3, "0")} · ` : "";
      return `<tr class="cs-bill" data-i="${i}" tabindex="0" title="Tap to see items"><td>${escapeHtml(dt(e.date))}</td><td><span class="cs-caret">▸</span> Bill ${escapeHtml(tok + e.orderNumber)} <small class="muted">${escapeHtml(e.orderType)}</small></td><td class="num">${m(e.billCents)}</td><td class="num">${e.paidCents ? `${m(e.paidCents)}${e.paidVia ? ` <small class="muted">${escapeHtml(e.paidVia)}</small>` : ""}` : ""}${e.unpaidCents > 0 ? `${e.paidCents ? "<br>" : ""}<span class="reports-warn">Unpaid ${m(e.unpaidCents)}</span>` : e.paidCents ? "" : "—"}</td><td class="num">${e.creditCents ? `<span class="reports-warn">${m(e.creditCents)}</span>` : "—"}</td><td class="num"></td><td class="num"><strong>${m(e.balanceCents)}</strong></td></tr><tr class="cs-items" data-for="${i}" hidden><td></td><td colspan="6"><span class="muted">Loading…</span></td></tr>`;
    })
    .join("");
  host.innerHTML = `<section class="cs-statement">
    <div class="cs-head">
      <div>
        <h3>${c.customerCode ? `<span class="reports-cust-code">${escapeHtml(c.customerCode)}</span> ` : ""}${escapeHtml(c.name)}</h3>
        <p class="muted">${escapeHtml(c.phone || "")} · ${escapeHtml(dt(st.filters.from))}${st.filters.from === st.filters.to ? "" : ` to ${escapeHtml(dt(st.filters.to))}`}</p>
      </div>
      <div class="cs-actions">
        <button type="button" class="btn ghost" id="cs-print">🖨 Print statement</button>
        <button type="button" class="btn ghost" id="cs-close">✕ Close</button>
      </div>
    </div>
    ${stdCards([
      ["Bills", String(st.totals.bills)],
      ["Total sales", formatMoney(st.totals.billCents)],
      ["Paid at bill", formatMoney(st.totals.paidCents)],
      ["Credit added", formatMoney(st.totals.creditCents)],
      ["Received (receipts)", formatMoney(st.totals.receiptCents)],
      ["Opening balance", formatMoney(st.openingCents)],
      ["Closing balance", formatMoney(st.closingCents), st.closingCents > 0 ? "is-warn" : ""],
      ["Credit due today", formatMoney(st.dueNowCents), st.dueNowCents > 0 ? "is-warn" : ""],
    ])}
    <div class="reports-table-wrap"><table class="reports-table cs-table">
      <thead><tr><th>Date</th><th>Detail</th><th class="num">Bill amount</th><th class="num">Paid at bill</th><th class="num">Credit added</th><th class="num">Receipt</th><th class="num">Balance</th></tr></thead>
      <tbody>
        <tr class="cs-edge"><td></td><td><strong>Opening balance</strong></td><td></td><td></td><td></td><td></td><td class="num"><strong>${m(st.openingCents)}</strong></td></tr>
        ${body || `<tr><td></td><td colspan="6" class="muted">No bills or receipts in this period.</td></tr>`}
        <tr class="reports-total-row"><td></td><td><strong>Closing balance</strong></td><td class="num"><strong>${m(st.totals.billCents)}</strong></td><td class="num"><strong>${m(st.totals.paidCents)}</strong></td><td class="num"><strong>${m(st.totals.creditCents)}</strong></td><td class="num"><strong>${m(st.totals.receiptCents)}</strong></td><td class="num"><strong>${m(st.closingCents)}</strong></td></tr>
      </tbody>
    </table></div>
  </section>`;
  $("cs-close").addEventListener("click", () => {
    state.statement = null;
    state.statementCustomerId = "";
    host.innerHTML = "";
    renderCustomers();
  });
  $("cs-print").addEventListener("click", () => {
    document.body.classList.add("cs-print-statement");
    const off = () => {
      document.body.classList.remove("cs-print-statement");
      window.removeEventListener("afterprint", off);
    };
    window.addEventListener("afterprint", off);
    printActiveReport(`Customer statement — ${[c.customerCode, c.name].filter(Boolean).join(" ")}`);
  });
  host.querySelectorAll("tr.cs-bill").forEach((tr) => {
    const toggle = async () => {
      const e = st.entries[Number(tr.dataset.i)];
      const row = host.querySelector(`tr.cs-items[data-for="${tr.dataset.i}"]`);
      row.hidden = !row.hidden;
      tr.querySelector(".cs-caret").textContent = row.hidden ? "▸" : "▾";
      if (row.hidden || row.dataset.loaded) return;
      row.dataset.loaded = "1";
      const res = await api(`/v1/order-monitor/${encodeURIComponent(e.orderId)}`);
      const lines = res.ok ? res.json?.order?.lines || [] : null;
      row.children[1].innerHTML = !lines
        ? `<span class="error">Could not load the bill.</span>`
        : `<ul class="cs-item-list">${lines
            .map((l) => `<li><span>${escapeHtml(`${l.quantity} × ${[l.itemName, l.variantName].filter(Boolean).join(" · ")}`)}</span><span>${m(l.lineTotalCents)}</span></li>`)
            .join("")}</ul>`;
    };
    tr.addEventListener("click", toggle);
    tr.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") toggle();
    });
  });
}

function renderShift() {
  const s = state.report?.shift;
  if (!s) {
    $("panel-shift").innerHTML = `
      <h2>Shift snapshot</h2>
      <p class="empty">No shift selected and no open shift found.</p>`;
    return;
  }
  const extra =
    s.orderCount != null
      ? `<div class="reports-stat-grid">
          <div><span>Orders</span><strong>${escapeHtml(String(s.orderCount))}</strong></div>
          <div><span>Total</span><strong>${escapeHtml(formatMoney(s.totalCents))}</strong></div>
          <div><span>Cash</span><strong>${escapeHtml(formatMoney(s.cashCents))}</strong></div>
          <div><span>Bank</span><strong>${escapeHtml(formatMoney(s.bankCents))}</strong></div>
          <div><span>Credit</span><strong>${escapeHtml(formatMoney(s.creditCents))}</strong></div>
          <div><span>Outstanding</span><strong>${escapeHtml(formatMoney(s.outstandingCents))}</strong></div>
        </div>
        ${cashInHandHtml()}
        ${payoutsHtml()}
        ${officeHtml()}
        ${transfersHtml()}
        ${moneyCountsHtml()}
        ${(s.bankAccounts || []).length
          ? tableHtml(
              ["Bank account", "Counter", "Rider transfers", "Total"],
              s.bankAccounts.map((b) => [
                escapeHtml(b.label),
                escapeHtml(formatMoney(b.counterCents)),
                escapeHtml(formatMoney(b.riderCents)),
                `<strong>${escapeHtml(formatMoney(b.totalCents))}</strong>`,
              ])
            )
          : ""}`
      : `<p class="muted">${escapeHtml(s.note || "")}</p>`;
  $("panel-shift").innerHTML = `
    <h2>Shift snapshot</h2>
    <p class="muted">Operational shift view — not a formal accounting Z-report.</p>
    ${tableHtml(
      ["Field", "Value"],
      [
        ["Shift", escapeHtml(s.shiftId)],
        ["Business date", escapeHtml(s.businessDate)],
        ["Status", escapeHtml(s.status)],
        ["Opened", escapeHtml(s.openedAt || "—")],
        ["Closed", escapeHtml(s.closedAt || "—")],
        ["Last token", escapeHtml(String(s.lastTokenNumber ?? "—"))],
      ]
    )}
    ${extra}`;
}

function renderStations() {
  const list = state.report?.stations || [];
  const rows = list.map((r) => [
    `<strong>${escapeHtml(r.stationName)}</strong>`,
    String(r.orderCount),
    String(r.itemQty),
    String(r.lineCount),
    escapeHtml(formatMoney(r.revenueCents)),
    String(r.kitchenTickets),
    String(r.dispatchedTickets),
    r.problemTickets ? `<span class="reports-warn">${r.problemTickets}</span>` : "0",
  ]);
  $("panel-stations").innerHTML = `
    <h2>Kitchen stations</h2>
    ${stdCards([
      ["Stations", String(list.length)],
      ["Items made", String(sumBy(list, "itemQty"))],
      ["Revenue", formatMoney(sumBy(list, "revenueCents"))],
      ["Problem tickets", String(sumBy(list, "problemTickets")), sumBy(list, "problemTickets") > 0 ? "is-warn" : ""],
    ])}
    ${stdTable(
      ["Station", "Orders", "Item qty", "Lines", "Revenue", "KOT jobs", "Dispatched", "Problems"],
      rows,
      ["Total", String(sumBy(list, "orderCount")), String(sumBy(list, "itemQty")), String(sumBy(list, "lineCount")), escapeHtml(formatMoney(sumBy(list, "revenueCents"))), String(sumBy(list, "kitchenTickets")), String(sumBy(list, "dispatchedTickets")), String(sumBy(list, "problemTickets"))]
    )}`;
}

function renderHourly() {
  const hourly = state.report?.hourly;
  if (!hourly) {
    $("panel-hourly").innerHTML = `
      <h2>Busy hours</h2>
      <p class="empty">No hourly data.</p>`;
    return;
  }
  const max = Math.max(1, ...hourly.hours.map((h) => h.orderCount));
  const bars = hourly.hours
    .map((h) => {
      const pct = Math.round((h.orderCount / max) * 100);
      return `<div class="reports-hour-row">
        <span class="reports-hour-label">${escapeHtml(h.label)}</span>
        <div class="reports-hour-bar-track" aria-hidden="true"><span style="width:${pct}%"></span></div>
        <span class="reports-hour-count">${h.orderCount}</span>
        <span class="reports-hour-money">${escapeHtml(formatMoney(h.totalCents))}</span>
      </div>`;
    })
    .join("");
  $("panel-hourly").innerHTML = `
    <h2>Busy hours</h2>
    ${stdCards([
      ["Peak hour", hourly.peakHour || "—"],
      ["Orders at peak", String(hourly.peakOrderCount || 0)],
      ["Orders", String(sumBy(hourly.hours, "orderCount"))],
      ["Sales", formatMoney(sumBy(hourly.hours, "totalCents"))],
    ])}
    <div class="reports-hour-chart">${bars}</div>`;
}

function renderAudit() {
  const audit = state.report?.opsAudit;
  if (!audit) {
    $("panel-audit").innerHTML = `
      <h2>Voids &amp; edits</h2>
      <p class="empty">No audit data.</p>`;
    return;
  }
  const voidRows = (audit.voids || []).map((r) => [
    escapeHtml(r.orderNumber),
    escapeHtml(r.businessDate),
    escapeHtml(r.orderType),
    escapeHtml(r.customerName || "—"),
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(r.voidedBy || "—"),
    escapeHtml(r.voidedAt || ""),
    escapeHtml(r.reason || ""),
  ]);
  const editRows = (audit.edits || []).map((r) => [
    escapeHtml(r.orderNumber),
    escapeHtml(r.businessDate),
    escapeHtml(r.status),
    escapeHtml(r.customerName || "—"),
    escapeHtml(formatMoney(r.totalCents)),
    String(r.ticketRevision),
    String(r.kitchenJobs),
    escapeHtml(r.updatedAt || ""),
  ]);
  const priceRows = (audit.priceAudits || []).map((r) => [
    escapeHtml(r.createdAt || ""),
    escapeHtml(r.action),
    escapeHtml(r.entityId),
    escapeHtml(r.actor || "—"),
  ]);
  const voidTotal = sumBy(audit.voids || [], "totalCents");
  const discounts = audit.discounts || [];
  const callbacks = audit.callbacks || [];
  const callbackRows = callbacks.map((r) => [
    escapeHtml(`${r.tokenNumber != null ? `#${String(r.tokenNumber).padStart(3, "0")} · ` : ""}${r.orderNumber}`),
    escapeHtml(r.customerName || "—"),
    escapeHtml(r.riderName || "—"),
    r.kind === "UNDO_DELIVERED"
      ? "↩ Undo delivered"
      : r.kind === "CHANGE_RIDER"
        ? `🛵 Rider changed${r.newRiderName ? ` → ${r.newRiderName}` : ""}`
        : r.kind === "EDIT_ORDER"
          ? "✎ Taken back to edit"
          : r.kind === "CHANGE_PAYMENT"
            ? "💵 Payment changed"
            : `↩ Called back from rider${r.fromStatus === "DELIVERED" ? " (was delivered)" : ""}`,
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(r.reason),
    escapeHtml(r.by || "—"),
    escapeHtml(r.at ? new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""),
  ]);
  const discountTotal = sumBy(discounts, "discountCents");
  const discountRows = discounts.map((r) => [
    escapeHtml(`${r.tokenNumber != null ? `#${String(r.tokenNumber).padStart(3, "0")} · ` : ""}${r.orderNumber}`),
    escapeHtml(r.businessDate),
    escapeHtml(r.customerName || "—"),
    escapeHtml(r.discountType === "PERCENT" ? `${(r.discountValue / 100).toFixed(2).replace(/\.?0+$/, "")}%` : "Fixed"),
    `<span class="reports-warn">−${escapeHtml(formatMoney(r.discountCents))}</span>`,
    escapeHtml(formatMoney(r.totalCents)),
    escapeHtml(r.reason + (r.note ? ` · ${r.note}` : "")),
    escapeHtml(r.by || "—"),
    escapeHtml(r.at ? new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""),
  ]);
  $("panel-audit").innerHTML = `
    <h2>Voids &amp; edits</h2>
    ${stdCards([
      ["Voided bills", String(audit.voidCount)],
      ["Voided amount", formatMoney(voidTotal), voidTotal > 0 ? "is-warn" : ""],
      ["Discounts", `${discounts.length} · ${formatMoney(discountTotal)}`, discountTotal > 0 ? "is-warn" : ""],
      ["Delivery call-backs", String(callbacks.length), callbacks.length ? "is-warn" : ""],
      ["Edited bills", String(audit.editCount)],
      ["Price changes", String((audit.priceAudits || []).length)],
    ])}
    <h3 class="reports-subhead">Voided invoices</h3>
    ${stdTable(
      ["Invoice", "Date", "Type", "Customer", "Total", "By", "Voided at", "Reason"],
      voidRows,
      voidRows.length ? ["Total", "", "", "", escapeHtml(formatMoney(voidTotal)), "", "", ""] : null
    )}
    <h3 class="reports-subhead">Discounts</h3>
    ${stdTable(
      ["Invoice", "Date", "Customer", "Type", "Discount", "Bill total", "Reason", "By", "When"],
      discountRows,
      discountRows.length ? [`Total · ${discountRows.length}`, "", "", "", `−${escapeHtml(formatMoney(discountTotal))}`, escapeHtml(formatMoney(sumBy(discounts, "totalCents"))), "", "", ""] : null
    )}
    <h3 class="reports-subhead">Delivery call-backs</h3>
    ${stdTable(
      ["Invoice", "Customer", "Rider", "What", "Bill total", "Reason", "By", "When"],
      callbackRows,
      callbackRows.length ? [`Total · ${callbackRows.length}`, "", "", "", escapeHtml(formatMoney(sumBy(callbacks, "totalCents"))), "", "", ""] : null
    )}
    ${stdDetails("audit:edits", "Edited invoices", `${editRows.length} bills`, stdTable(["Invoice", "Date", "Status", "Customer", "Total", "Rev", "KOT jobs", "Updated"], editRows))}
    ${stdDetails("audit:prices", "Price / fee changes", `${priceRows.length} events`, stdTable(["When", "Action", "Entity", "Actor"], priceRows))}`;
  bindStdDetails($("panel-audit"));
}

/* ---------- Standard report layout (every tab) ----------
 * title · filter row · summary cards · main table with Total row · open/close details
 */
function stdCards(cards) {
  return `<div class="reports-stat-grid">${cards
    .map(([label, value, cls]) => `<div${cls ? ` class="${cls}"` : ""}><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`)
    .join("")}</div>`;
}

/** Table with a bold Total row at the bottom (cells are already HTML). */
function stdTable(headers, rows, totalRow) {
  if (!rows.length) return `<p class="empty">No rows for this filter.</p>`;
  const tr = (row, cls = "") =>
    `<tr${cls ? ` class="${cls}"` : ""}>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
  return `<div class="reports-table-wrap"><table class="reports-table">
    <thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => tr(r)).join("")}${
      totalRow ? tr(totalRow.map((c) => (c === "" ? "" : `<strong>${c}</strong>`)), "reports-total-row") : ""
    }</tbody>
  </table></div>`;
}

/** Open/close section; remembers open state per report while the page is open. */
function stdDetails(key, title, countText, innerHtml) {
  const open = state.openDetails.has(key);
  return `<details class="reports-section" data-details-key="${escapeHtml(key)}"${open ? " open" : ""}>
    <summary class="reports-section-head"><span class="reports-subhead">${escapeHtml(title)}</span> <span class="muted">${escapeHtml(countText)} · tap to ${open ? "close" : "open"}</span></summary>
    ${innerHtml}</details>`;
}

function stdFilterRow(controlsHtml) {
  return controlsHtml ? `<div class="reports-std-filters">${controlsHtml}</div>` : "";
}

function selectHtml(id, label, options, value) {
  return `<label class="reports-std-filter"><span>${escapeHtml(label)}</span><select id="${id}">${options
    .map(([v, t]) => `<option value="${escapeHtml(v)}"${String(v) === String(value) ? " selected" : ""}>${escapeHtml(t)}</option>`)
    .join("")}</select></label>`;
}

function bindStdDetails(panel) {
  panel.querySelectorAll("details[data-details-key]").forEach((d) => {
    d.addEventListener("toggle", () => {
      const key = d.dataset.detailsKey;
      if (d.open) state.openDetails.add(key);
      else state.openDetails.delete(key);
      const hint = d.querySelector("summary .muted");
      if (hint) hint.textContent = hint.textContent.replace(/tap to (open|close)/, `tap to ${d.open ? "close" : "open"}`);
    });
  });
}

function renderRiderCash() {
  const panel = $("panel-rider-cash");
  const data = state.report?.riderDays;
  if (!data) {
    panel.innerHTML = `<h2>Rider cash</h2><p class="empty">No rider data.</p>`;
    return;
  }
  const t = data.totals;
  const riderOptions = [["", "All riders"], ...(data.riders || []).map((r) => [r.userId, r.name])];
  const bankText = (r) =>
    r.bankParts?.length
      ? r.bankParts.map((b) => `${formatMoney(b.minor)} ${b.label}`).join(" + ")
      : formatMoney(r.bankCents);
  const rows = data.rows.map((r) =>
    r.error
      ? [escapeHtml(r.businessDate), escapeHtml(r.riderName), `<span class="reports-warn">${escapeHtml(r.error)}</span>`, "", "", "", "", "", "", "", "", ""]
      : [
          escapeHtml(r.businessDate),
          `<strong>${escapeHtml(r.riderName)}</strong>`,
          String(r.billCount),
          escapeHtml(formatMoney(r.totalCents)),
          escapeHtml(formatMoney(r.shopPaidCents)),
          escapeHtml(formatMoney(r.creditCents)),
          `${escapeHtml(formatMoney(r.commissionCents))}${r.commissionPending ? ' <small class="reports-pending-tag">earned</small>' : ""}`,
          escapeHtml(formatMoney(r.cashCents)),
          escapeHtml(bankText(r)),
          escapeHtml(formatMoney(r.netReceivedCents)),
          r.stillWithRiderCents > 0 ? `<span class="reports-warn">${escapeHtml(formatMoney(r.stillWithRiderCents))}</span>` : escapeHtml(formatMoney(0)),
          `<span class="reports-status reports-status-${r.status.toLowerCase().replace(/\s+/g, "-")}">${escapeHtml(r.status)}</span>`,
        ]
  );
  const total = [
    "Total",
    (() => {
      const ids = [...new Set(data.rows.map((r) => r.riderUserId))];
      return ids.length === 1 ? escapeHtml(data.rows[0].riderName) : `${ids.length} riders`;
    })(),
    String(t.billCount),
    escapeHtml(formatMoney(t.totalCents)),
    escapeHtml(formatMoney(t.shopPaidCents)),
    escapeHtml(formatMoney(t.creditCents)),
    escapeHtml(formatMoney(t.commissionCents)),
    escapeHtml(formatMoney(t.cashCents)),
    escapeHtml(formatMoney(t.bankCents)),
    escapeHtml(formatMoney(t.netReceivedCents)),
    escapeHtml(formatMoney(t.stillWithRiderCents)),
    "",
  ];
  const details = data.rows
    .filter((r) => !r.error && r.bills?.length)
    .map((r) =>
      stdDetails(
        `rider:${r.riderUserId}:${r.businessDate}`,
        `${r.riderName} · ${r.businessDate}`,
        `${r.bills.length} bills`,
        tableHtml(
          ["Token", "Invoice", "Customer", "Block", "Total", "Shop paid", "Credit", "Cash with rider", "Settled"],
          r.bills.map((b) => [
            escapeHtml(paymentTokenLabel(b.tokenNumber)),
            escapeHtml(b.orderNumber || ""),
            escapeHtml(b.customerName || "—"),
            escapeHtml(b.blockNumber || "—"),
            escapeHtml(formatMoney(b.totalCents)),
            escapeHtml(formatMoney(b.shopPaidCents)),
            escapeHtml(formatMoney(b.creditCents)),
            escapeHtml(formatMoney(b.cashWithRiderCents)),
            b.settled ? "Yes" : '<span class="reports-warn">No</span>',
          ])
        )
      )
    )
    .join("");
  panel.innerHTML = `
    <h2>Rider cash</h2>
    ${stdFilterRow(selectHtml("rider-filter", "Rider", riderOptions, data.riderFilter || state.riderId))}
    ${stdCards([
      ["Bills delivered", String(t.billCount)],
      ["Total", formatMoney(t.totalCents)],
      ["Shop paid", formatMoney(t.shopPaidCents)],
      ["Credit", formatMoney(t.creditCents)],
      ["Commission", formatMoney(t.commissionCents)],
      ["Cash received", formatMoney(t.cashCents)],
      ["Bank received", formatMoney(t.bankCents)],
      ["Still with rider", formatMoney(t.stillWithRiderCents), t.stillWithRiderCents > 0 ? "is-warn" : ""],
    ])}
    ${stdTable(
      ["Date", "Rider", "Bills", "Total", "Shop paid", "Credit", "Commission", "Cash", "Bank", "Net received", "With rider", "Status"],
      rows,
      total
    )}
    ${details ? `<h3 class="reports-subhead">Bill details</h3>${details}` : ""}`;
  $("rider-filter")?.addEventListener("change", (e) => {
    state.riderId = e.target.value;
    void loadReport();
  });
  bindStdDetails(panel);
}

function renderCommission() {
  const data = state.report?.commission;
  if (!data) {
    $("panel-commission").innerHTML = `<h2>Commission</h2><p class="empty">No commission data.</p>`;
    return;
  }
  const f = tabFilter("commission");
  const riders = [...new Set([...(data.byRider || []), ...(data.accruals || [])].map((r) => r.riderName))].sort();
  const byRider = (data.byRider || []).filter((r) => !f.rider || r.riderName === f.rider);
  const accruals = (data.accruals || []).filter((r) => !f.rider || r.riderName === f.rider);
  const riderRows = byRider.map((r) => [
    `<strong>${escapeHtml(r.riderName)}</strong>`,
    String(r.accrualCount),
    String(r.deliveryCount),
    escapeHtml(formatMoney(r.accruedCents)),
    escapeHtml(formatMoney(r.paidCents)),
    r.payableCents > 0 ? `<span class="reports-warn">${escapeHtml(formatMoney(r.payableCents))}</span>` : escapeHtml(formatMoney(0)),
  ]);
  const accrualRows = accruals.map((r) => [
    escapeHtml(r.businessDate),
    escapeHtml(r.riderName),
    String(r.deliveryCount),
    escapeHtml(formatMoney(r.accruedCents)),
    escapeHtml(formatMoney(r.paidCents)),
    escapeHtml(formatMoney(r.payableCents)),
    `<span class="reports-status reports-status-${r.settled ? "settled" : "pending"}">${r.settled ? "Settled" : "Open"}</span>`,
  ]);
  const t = (k) => sumBy(byRider, k);
  $("panel-commission").innerHTML = `
    <h2>Commission</h2>
    ${stdFilterRow(selectHtml("f-comm-rider", "Rider", [["", "All riders"], ...riders.map((r) => [r, r])], f.rider || ""))}
    ${stdCards([
      ["Days", String(t("accrualCount"))],
      ["Deliveries", String(t("deliveryCount"))],
      ["Accrued", formatMoney(t("accruedCents"))],
      ["Paid", formatMoney(t("paidCents"))],
      ["Still payable", formatMoney(t("payableCents")), t("payableCents") > 0 ? "is-warn" : ""],
    ])}
    ${stdTable(
      ["Rider", "Days", "Deliveries", "Accrued", "Paid", "Payable"],
      riderRows,
      ["Total", String(t("accrualCount")), String(t("deliveryCount")), escapeHtml(formatMoney(t("accruedCents"))), escapeHtml(formatMoney(t("paidCents"))), escapeHtml(formatMoney(t("payableCents")))]
    )}
    ${stdDetails(
      "commission:daily",
      "Daily commission",
      `${accrualRows.length} days`,
      stdTable(["Date", "Rider", "Deliveries", "Accrued", "Paid", "Payable", "Status"], accrualRows, ["Total", "", String(sumBy(accruals, "deliveryCount")), escapeHtml(formatMoney(sumBy(accruals, "accruedCents"))), escapeHtml(formatMoney(sumBy(accruals, "paidCents"))), escapeHtml(formatMoney(sumBy(accruals, "payableCents"))), ""])
    )}`;
  bindTabFilter("f-comm-rider", "commission", "rider", renderCommission);
  bindStdDetails($("panel-commission"));
}

/* ---------- Delivery: totals, analytics, day / rider / customer / block / time ---------- */
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function hourLabel(h) {
  const f = (x) => {
    const hh = ((x + 11) % 12) + 1;
    return `${hh} ${x < 12 ? "AM" : "PM"}`;
  };
  return `${f(h)} – ${f((h + 1) % 24)}`;
}

function pctText(part, whole) {
  return whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : "0%";
}

function changeHtml(now, before) {
  if (!before) return now ? `<span class="dl-up">new</span>` : "—";
  const p = Math.round(((now - before) / before) * 1000) / 10;
  if (!p) return `<span class="muted">0%</span>`;
  return `<span class="${p > 0 ? "dl-up" : "dl-down"}">${p > 0 ? "▲" : "▼"} ${Math.abs(p)}%</span>`;
}

function groupBy(list, keyFn, init) {
  const map = new Map();
  for (const o of list) {
    const k = keyFn(o);
    if (k == null) continue;
    if (!map.has(k)) map.set(k, init(o, k));
    const g = map.get(k);
    g.orders += 1;
    g.salesCents += o.totalCents;
    g.chargeCents += o.chargeCents;
    if (o.minutes != null) {
      g.minSum += o.minutes;
      g.minCount += 1;
    }
  }
  return [...map.values()];
}

function avgMin(g) {
  return g.minCount ? `${Math.round(g.minSum / g.minCount)} min` : "—";
}

function barCell(value, max, text) {
  const w = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return `<div class="dl-bar-cell"><span class="dl-bar" style="width:${w}%"></span><span class="dl-bar-text">${text}</span></div>`;
}

function renderDelivery() {
  const panel = $("panel-delivery");
  if (!panel) return;
  const data = state.report?.delivery;
  if (!data) {
    panel.innerHTML = `<h2>Delivery</h2><p class="empty">No delivery data.</p>`;
    return;
  }
  const f = tabFilter("delivery");
  const all = data.orders || [];
  const riders = [...new Set(all.map((o) => o.riderName).filter(Boolean))].sort();
  const blocks = [...new Set(all.map((o) => o.block).filter(Boolean))].sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b));
  const types = [...new Set(all.map((o) => o.type).filter(Boolean))].sort();
  const list = all.filter(
    (o) =>
      (!f.rider || (f.rider === "__none" ? !o.riderName : o.riderName === f.rider)) &&
      (!f.block || o.block === f.block) &&
      (!f.type || o.type === f.type)
  );
  const onlyRider = !f.block && !f.type;
  const comm = onlyRider ? (data.commission || []).filter((c) => !f.rider || c.riderName === f.rider) : null;
  const commissionCents = comm ? sumBy(comm, "commissionCents") : null;
  const sales = sumBy(list, "totalCents");
  const charges = sumBy(list, "chargeCents");
  const waived = list.filter((o) => o.waivedCents > 0);
  const timed = list.filter((o) => o.minutes != null);
  const avgTime = timed.length ? Math.round(sumBy(timed, "minutes") / timed.length) : null;
  const shopSales = Number(state.report?.summary?.totalCents || 0);
  const m = (c) => escapeHtml(formatMoney(c));

  // ---- groups
  const byDay = groupBy(list, (o) => o.date, (o) => ({ key: o.date, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 })).sort((a, b) => a.key.localeCompare(b.key));
  const commByDay = new Map();
  const commByRider = new Map();
  for (const c of comm || []) {
    commByDay.set(c.date, (commByDay.get(c.date) || 0) + c.commissionCents);
    commByRider.set(c.riderName, (commByRider.get(c.riderName) || 0) + c.commissionCents);
  }
  const byRider = groupBy(list, (o) => o.riderName || "Not assigned", (o, k) => ({ key: k, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 })).sort((a, b) => b.orders - a.orders);
  const byCustomer = groupBy(
    list,
    (o) => o.customerId || (o.customerPhone ? `p:${o.customerPhone}` : o.customerName ? `n:${o.customerName}` : null),
    (o, k) => ({ key: k, code: o.customerCode, name: o.customerName, phone: o.customerPhone, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0, last: "", blocks: new Set() })
  );
  for (const o of list) {
    const k = o.customerId || (o.customerPhone ? `p:${o.customerPhone}` : o.customerName ? `n:${o.customerName}` : null);
    const g = k && byCustomer.find((x) => x.key === k);
    if (g) {
      if (o.date > g.last) g.last = o.date;
      if (o.block) g.blocks.add(o.block);
    }
  }
  byCustomer.sort((a, b) => b.orders - a.orders || b.salesCents - a.salesCents);
  const byBlock = groupBy(list, (o) => o.block || "—", (o, k) => ({ key: k, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0, customers: new Map() })).sort((a, b) => b.orders - a.orders);
  for (const o of list) {
    const g = byBlock.find((x) => x.key === (o.block || "—"));
    const ck = o.customerName || o.customerPhone;
    if (g && ck) g.customers.set(ck, (g.customers.get(ck) || 0) + 1);
  }
  const hours = Array.from({ length: 24 }, (_, h) => ({ key: h, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 }));
  for (const g of groupBy(list, (o) => o.hour, (o, k) => ({ key: k, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 }))) hours[g.key] = g;
  const busyHours = hours.filter((h) => h.orders > 0);
  const days = Array.from({ length: 7 }, (_, d) => ({ key: d, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 }));
  for (const g of groupBy(list, (o) => o.weekday, (o, k) => ({ key: k, orders: 0, salesCents: 0, chargeCents: 0, minSum: 0, minCount: 0 }))) days[g.key] = g;

  // ---- analytics (plain words)
  const insights = [];
  if (list.length) {
    const peak = busyHours.slice().sort((a, b) => b.orders - a.orders)[0];
    if (peak) insights.push(`<strong>Peak hour:</strong> ${escapeHtml(hourLabel(peak.key))} — ${peak.orders} orders (${pctText(peak.orders, list.length)} of deliveries).`);
    const topDay = days.slice().sort((a, b) => b.orders - a.orders)[0];
    if (topDay?.orders) insights.push(`<strong>Busiest day of week:</strong> ${WEEKDAYS[topDay.key]} — ${topDay.orders} orders.`);
    const top3 = byBlock.filter((b) => b.key !== "—").slice(0, 3);
    if (top3.length) insights.push(`<strong>Top blocks:</strong> ${top3.map((b) => `Block ${escapeHtml(b.key)} (${b.orders})`).join(", ")} — ${pctText(sumBy(top3, "orders"), list.length)} of deliveries.`);
    const known = byCustomer.length;
    const repeat = byCustomer.filter((c) => c.orders >= 2);
    if (known) insights.push(`<strong>Repeat customers:</strong> ${repeat.length} of ${known} ordered 2+ times — ${pctText(sumBy(repeat, "salesCents"), sales)} of delivery sales.`);
    if (waived.length) insights.push(`<strong>Free / reduced delivery:</strong> ${waived.length} orders, ${m(sumBy(waived, "waivedCents"))} below the normal charge.`);
    if (commissionCents != null && charges > 0) insights.push(`<strong>Rider commission</strong> is ${pctText(commissionCents, charges)} of the delivery charges (net ${m(charges - commissionCents)}).`);
    if (avgTime != null) insights.push(`<strong>Average delivery time:</strong> ${avgTime} min (order → delivered, ${timed.length} orders with a delivered time).`);
  }
  const prev = data.previous;
  const compareHtml =
    prev && !f.rider && !f.block && !f.type && !prev.orderCount
      ? `<div class="dl-compare"><span class="muted">No delivery orders in the previous period (${escapeHtml(prev.from)} → ${escapeHtml(prev.to)}) to compare with.</span></div>`
      : prev && !f.rider && !f.block && !f.type
      ? `<div class="dl-compare"><span class="muted">Compared with ${escapeHtml(prev.from)} → ${escapeHtml(prev.to)}:</span>
          <span>Orders ${changeHtml(list.length, prev.orderCount)}</span>
          <span>Sales ${changeHtml(sales, prev.totalCents)}</span>
          <span>Delivery charges ${changeHtml(charges, prev.chargeCents)}</span></div>`
      : "";

  // ---- tables
  const maxDay = Math.max(0, ...byDay.map((d) => d.orders));
  const dayRows = byDay.map((d) => {
    const c = comm ? commByDay.get(d.key) || 0 : null;
    return [escapeHtml(d.key), barCell(d.orders, maxDay, String(d.orders)), m(d.salesCents), m(d.chargeCents), c == null ? "—" : m(c), c == null ? "—" : m(d.chargeCents - c), avgMin(d)];
  });
  const riderRows = byRider.map((r) => {
    const c = comm ? commByRider.get(r.key) || 0 : null;
    return [`<strong>${escapeHtml(r.key)}</strong>`, String(r.orders), m(r.salesCents), m(r.chargeCents), c == null ? "—" : m(c), c == null ? "—" : m(r.chargeCents - c), avgMin(r)];
  });
  const cq = String(f.cq || "").trim().toLowerCase();
  const custList = byCustomer.filter((c) => !cq || `${c.code} ${c.name} ${c.phone}`.toLowerCase().includes(cq));
  const custShown = custList.slice(0, 200);
  const custRows = custShown.map((c) => [
    c.code ? `<span class="reports-cust-code">${escapeHtml(c.code)}</span>` : "—",
    `<strong>${escapeHtml(c.name || "—")}</strong>`,
    escapeHtml(c.phone || ""),
    escapeHtml([...c.blocks].join(", ") || "—"),
    String(c.orders),
    m(c.salesCents),
    m(c.chargeCents),
    escapeHtml(c.last || ""),
  ]);
  const maxBlock = Math.max(0, ...byBlock.map((b) => b.orders));
  const blockRows = byBlock.map((b) => {
    const top = [...b.customers.entries()].sort((x, y) => y[1] - x[1])[0];
    return [
      `<strong>${escapeHtml(b.key === "—" ? "No block" : `Block ${b.key}`)}</strong>`,
      barCell(b.orders, maxBlock, String(b.orders)),
      pctText(b.orders, list.length),
      m(b.salesCents),
      m(b.chargeCents),
      m(b.orders ? Math.round(b.chargeCents / b.orders) : 0),
      String(b.customers.size),
      top ? `${escapeHtml(top[0])} (${top[1]})` : "—",
      avgMin(b),
    ];
  });
  const maxHour = Math.max(0, ...busyHours.map((h) => h.orders));
  const hourRows = busyHours.map((h) => [escapeHtml(hourLabel(h.key)), barCell(h.orders, maxHour, String(h.orders)), pctText(h.orders, list.length), m(h.salesCents), m(h.chargeCents), avgMin(h)]);
  const order = [6, 0, 1, 2, 3, 4, 5]; // Sat first
  const maxWd = Math.max(0, ...days.map((d) => d.orders));
  const weekdayRows = order.map((d) => days[d]).map((d) => [escapeHtml(WEEKDAYS[d.key]), barCell(d.orders, maxWd, String(d.orders)), pctText(d.orders, list.length), m(d.salesCents), m(d.chargeCents), avgMin(d)]);
  const tot = (rows) => ["Total", String(list.length)];

  panel.innerHTML = `
    <h2>Delivery</h2>
    ${stdFilterRow(
      selectHtml("f-dl-rider", "Rider", [["", "All riders"], ...riders.map((r) => [r, r]), ["__none", "Not assigned"]], f.rider || "") +
        selectHtml("f-dl-block", "Block", [["", "All blocks"], ...blocks.map((b) => [b, `Block ${b}`])], f.block || "") +
        (types.length > 1 ? selectHtml("f-dl-type", "Order type", [["", "All delivery types"], ...types.map((t) => [t, t])], f.type || "") : "")
    )}
    ${stdCards([
      ["Delivery orders", String(list.length)],
      ["Delivery sales", formatMoney(sales)],
      ["Delivery charges", formatMoney(charges)],
      ["Avg charge / order", formatMoney(list.length ? Math.round(charges / list.length) : 0)],
      ["Rider commission", commissionCents == null ? "—" : formatMoney(commissionCents)],
      ["Net delivery income", commissionCents == null ? "—" : formatMoney(charges - commissionCents), commissionCents != null && charges - commissionCents < 0 ? "is-warn" : ""],
      ["Share of total sales", f.rider || f.block || f.type ? "—" : pctText(sales, shopSales)],
      ["Avg delivery time", avgTime == null ? "—" : `${avgTime} min`],
    ])}
    ${compareHtml}
    ${insights.length ? `<div class="dl-insights"><h3 class="reports-subhead">Insights</h3><ul>${insights.map((t) => `<li>${t}</li>`).join("")}</ul></div>` : ""}
    ${comm == null ? `<p class="muted dl-note">Rider commission is per rider per day, so it shows with the Rider filter only (not with Block / Order type).</p>` : ""}
    ${stdDetails("delivery:day", "Day wise", `${byDay.length} days`, stdTable(
      ["Date", "Orders", "Sales", "Charges", "Commission", "Net", "Avg time"],
      dayRows,
      [...tot(), m(sales), m(charges), commissionCents == null ? "—" : m(commissionCents), commissionCents == null ? "—" : m(charges - commissionCents), avgTime == null ? "—" : `${avgTime} min`]
    ))}
    ${stdDetails("delivery:rider", "Rider wise", `${byRider.length} riders`, stdTable(
      ["Rider", "Orders", "Sales", "Charges", "Commission", "Net", "Avg time"],
      riderRows,
      [...tot(), m(sales), m(charges), commissionCents == null ? "—" : m(commissionCents), commissionCents == null ? "—" : m(charges - commissionCents), avgTime == null ? "—" : `${avgTime} min`]
    ))}
    ${stdDetails("delivery:customer", "Customer wise", `${byCustomer.length} customers`, `
      <div class="dl-cust-search"><input id="f-dl-cq" type="search" placeholder="🔍 Search customer — name, phone or C-no." value="${escapeHtml(f.cq || "")}" autocomplete="off" /></div>
      ${stdTable(
        ["C-no.", "Name", "Phone", "Block", "Orders", "Sales", "Charges", "Last order"],
        custRows,
        [`Total · ${custList.length}`, "", "", "", String(sumBy(custList, "orders")), m(sumBy(custList, "salesCents")), m(sumBy(custList, "chargeCents")), ""]
      )}
      ${custList.length > custShown.length ? `<p class="muted">Showing the top ${custShown.length} of ${custList.length}. Search to find others.</p>` : ""}`)}
    ${stdDetails("delivery:block", "Block wise", `${byBlock.length} blocks`, stdTable(
      ["Block", "Orders", "Share", "Sales", "Charges", "Avg charge", "Customers", "Top customer", "Avg time"],
      blockRows,
      [...tot(), "100%", m(sales), m(charges), m(list.length ? Math.round(charges / list.length) : 0), String(byCustomer.length), "", avgTime == null ? "—" : `${avgTime} min`]
    ))}
    ${stdDetails("delivery:hour", "Time wise · by hour", `${busyHours.length} hours`, stdTable(
      ["Hour", "Orders", "Share", "Sales", "Charges", "Avg time"],
      hourRows,
      [...tot(), "100%", m(sales), m(charges), avgTime == null ? "—" : `${avgTime} min`]
    ))}
    ${stdDetails("delivery:weekday", "Time wise · by weekday", "7 days", stdTable(
      ["Day", "Orders", "Share", "Sales", "Charges", "Avg time"],
      weekdayRows,
      [...tot(), "100%", m(sales), m(charges), avgTime == null ? "—" : `${avgTime} min`]
    ))}`;
  bindTabFilter("f-dl-rider", "delivery", "rider", renderDelivery);
  bindTabFilter("f-dl-block", "delivery", "block", renderDelivery);
  bindTabFilter("f-dl-type", "delivery", "type", renderDelivery);
  let timer = 0;
  $("f-dl-cq")?.addEventListener("input", (e) => {
    clearTimeout(timer);
    const pos = e.target.selectionStart;
    timer = setTimeout(() => {
      tabFilter("delivery").cq = e.target.value;
      renderDelivery();
      const box = $("f-dl-cq");
      box?.focus();
      try { box?.setSelectionRange(pos, pos); } catch { /* search input */ }
    }, 250);
  });
  bindStdDetails(panel);
}

function renderAll() {
  renderKpis();
  renderDaily();
  renderPayments();
  renderTypes();
  renderItems();
  renderUnpaid();
  renderCustomers();
  renderAdvance();
  renderCredit();
  renderShift();
  renderStations();
  renderHourly();
  renderAudit();
  renderRiderCash();
  renderCommission();
  renderDelivery();
  setActiveTab(state.tab);
}

function setActiveTab(tab) {
  const isAdmin = state.role === "admin";
  const adminOnly = new Set([
    "types",
    "items",
    "stations",
    "hourly",
    "audit",
    "rider-cash",
    "commission",
    "delivery",
  ]);
  if (!isAdmin && adminOnly.has(tab)) tab = "daily";
  state.tab = tab;
  document.querySelectorAll(".reports-tab").forEach((btn) => {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".reports-panel").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== tab;
  });
}

function fillShiftOptions(shifts) {
  const sel = $("filter-shift");
  const current = sel.value;
  sel.innerHTML = `<option value="">All shifts in date range</option>`;
  for (const s of shifts || []) {
    const opt = document.createElement("option");
    opt.value = s.shiftId;
    opt.textContent = `${s.businessDate} · ${s.status}${s.closedAt ? "" : " · open"}`;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === current)) sel.value = current;
}

async function loadReport() {
  if (!canViewReports()) return;
  const from = $("filter-from").value;
  const to = $("filter-to").value;
  const shiftId = $("filter-shift").value;
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (shiftId) qs.set("shiftId", shiftId);
  if (state.riderId) qs.set("riderId", state.riderId);
  setStatus("Loading…", true);
  const res = await api(`/v1/reports/summary?${qs.toString()}`);
  if (res.status === 423) return; // PIN pad is showing
  if (!res.ok) {
    setStatus(res.json?.error || "Failed to load report", false);
    return;
  }
  state.report = res.json.report;
  renderTimeZoneWarn(state.report.money?.timezone);
  if (!$("filter-from").value) $("filter-from").value = state.report.filters.from;
  if (!$("filter-to").value) $("filter-to").value = state.report.filters.to;
  fillShiftOptions(state.report.shifts);
  if (state.report.filters.shiftId) $("filter-shift").value = state.report.filters.shiftId;
  renderAll();
  const range = state.report.filters.shiftId
    ? `Shift ${state.report.filters.shiftId}`
    : `${state.report.filters.from} → ${state.report.filters.to}`;
  setStatus(`Loaded · ${range} · ${state.report.summary.orderCount} order(s)`, true);
}

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

/* ---------- Report-wise Print / Export: only the selected tab ---------- */

function activeTabLabel() {
  const btn = document.querySelector(`.reports-tab[data-tab="${state.tab}"]`);
  return (btn?.textContent || state.tab || "Report").trim();
}

function reportScopeText() {
  const f = state.report?.filters || {};
  const shiftSel = $("filter-shift");
  const shiftText = f.shiftId && shiftSel ? shiftSel.selectedOptions[0]?.textContent?.trim() || f.shiftId : "";
  const range = f.from === f.to ? f.from : `${f.from} to ${f.to}`;
  return shiftText ? `Shift: ${shiftText}` : `Date: ${range}`;
}

function cellText(cell) {
  // "BD: 1.700" -> "1.700" so the CSV adds up in Excel; line breaks -> " · ".
  const t = String(cell.innerText || "").replace(/\s*\n\s*/g, " · ").trim();
  const m = t.match(/^[A-Z]{2,3}:?\s*(-?[\d,]+\.\d+)$/);
  return m ? m[1].replace(/,/g, "") : t;
}

/** Rows (arrays) of what the selected tab shows: headings, figures and tables. */
function activePanelRows() {
  const panel = document.querySelector(`.reports-panel[data-panel="${state.tab}"]`);
  const rows = [];
  if (!panel) return rows;
  const items = panel.querySelectorAll("h2, h3, summary, .reports-stat-grid, table, p.empty");
  for (const node of items) {
    if (node.closest("table") && node.tagName !== "TABLE") continue;
    if (node.matches("h2, h3") && node.closest("summary")) continue;
    if (node.matches("h2, h3, summary")) {
      rows.push([]);
      rows.push([
        (node.matches("summary") && node.querySelector(".reports-subhead")?.textContent?.trim()) || node.innerText.trim(),
      ]);
    } else if (node.matches(".reports-stat-grid")) {
      for (const box of node.children) {
        const label = box.querySelector("span")?.innerText?.trim() || "";
        const value = box.querySelector("strong");
        if (label) rows.push([label, value ? cellText(value) : ""]);
      }
    } else if (node.matches("p.empty")) {
      rows.push([node.innerText.trim()]);
    } else if (node.tagName === "TABLE") {
      const head = [...node.querySelectorAll("thead th")].map((th) => th.textContent.trim());
      if (head.length) rows.push(head);
      for (const tr of node.querySelectorAll("tbody tr")) {
        rows.push([...tr.children].map(cellText));
      }
    }
  }
  return rows;
}

function exportCsv() {
  if (!state.report) return;
  const lines = [];
  const push = (row) => lines.push(row.map(csvEscape).join(","));
  push([`GTCT ${activeTabLabel()} report`]);
  push([reportScopeText()]);
  push(["Exported", new Date().toLocaleString()]);
  for (const sel of document.querySelectorAll(`.reports-panel[data-panel="${state.tab}"] .reports-std-filter`)) {
    const label = sel.querySelector("span")?.textContent?.trim() || "Filter";
    const value = sel.querySelector("select")?.selectedOptions?.[0]?.textContent?.trim() || "";
    push([label, value]);
  }
  for (const row of activePanelRows()) push(row);
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const f = state.report.filters;
  const slug = activeTabLabel().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  a.download = `gtct-${slug}-${f.from}${f.to !== f.from ? `-to-${f.to}` : ""}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function printActiveReport(titleOverride = "") {
  if (!state.report) return;
  let head = document.getElementById("reports-print-head");
  if (!head) {
    head = document.createElement("div");
    head.id = "reports-print-head";
    head.className = "reports-print-head";
    const panelHost = document.querySelector(".reports-panel")?.parentElement;
    panelHost?.insertBefore(head, panelHost.firstChild);
  }
  const shop = document.querySelector(".brand-title, .topbar-title")?.textContent?.trim() || "";
  const filterText = [...document.querySelectorAll(`.reports-panel[data-panel="${state.tab}"] .reports-std-filter`)]
    .map((l) => {
      const v = l.querySelector("select")?.selectedOptions?.[0];
      return v && v.value ? `${l.querySelector("span")?.textContent?.trim()}: ${v.textContent.trim()}` : "";
    })
    .filter(Boolean)
    .join(" · ");
  head.innerHTML = `<h1>${titleOverride ? escapeHtml(titleOverride) : `${escapeHtml(activeTabLabel())} report${filterText ? ` — ${escapeHtml(filterText)}` : ""}`}</h1>
    <p>${escapeHtml(reportScopeText())} · Printed ${escapeHtml(new Date().toLocaleString())}${shop && shop !== "Reports" ? ` · ${escapeHtml(shop)}` : ""}</p>`;
  // Closed lists (Bill wise, bank account payments) print as their title only:
  // open a list on screen to include it in the print.
  document.body.classList.add("reports-printing");
  const done = () => {
    document.body.classList.remove("reports-printing");
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
}

async function login() {
  const username = $("login-username").value.trim();
  const password = $("login-password").value;
  if (!username || !password) {
    setLoginError("Enter your username and password.");
    return;
  }
  const btn = $("login-btn");
  btn.disabled = true;
  try {
    const res = await api("/v1/session/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      setLoginError(res.json?.error || "Sign-in failed");
      return;
    }
    $("login-password").value = "";
    await ensureSession();
  } finally {
    btn.disabled = false;
  }
}

async function logout() {
  await api("/v1/session/logout", { method: "POST", body: "{}" });
  pin.token = "";
  state.role = null;
  state.permissions = [];
  state.report = null;
  showLogin();
}

/* ---------- 🔒 Reports PIN ---------- */
const pin = { token: "", on: false, lastUse: Date.now(), idleMs: 15 * 60 * 1000, busy: false, built: false };

function lockReports(message = "") {
  pin.token = "";
  state.report = null;
  $("reports-shell").hidden = true;
  showPinPad(message);
}

function paintDots() {
  const n = $("rp-input").value.length;
  document.querySelectorAll("#reports-pin .rp-dots span").forEach((d, i) => d.classList.toggle("is-on", i < n));
}

function showPinPad(message = "") {
  const box = $("reports-pin");
  box.hidden = false;
  const err = $("rp-error");
  err.hidden = !message;
  err.textContent = message;
  $("rp-input").value = "";
  paintDots();
  if (!pin.built) {
    pin.built = true;
    const keys = box.querySelector(".rp-keys");
    for (const k of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = k ? "rp-key" : "rp-key is-blank";
      b.textContent = k;
      if (!k) b.disabled = true;
      if (k === "⌫") b.setAttribute("aria-label", "Delete");
      b.addEventListener("click", () => {
        const input = $("rp-input");
        if (k === "⌫") input.value = input.value.slice(0, -1);
        else if (input.value.length < 4) input.value += k;
        paintDots();
        input.focus();
        if (input.value.length === 4) void submitPin();
      });
      keys.append(b);
    }
    $("rp-input").addEventListener("input", (e) => {
      e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4);
      paintDots();
      if (e.target.value.length === 4) void submitPin();
    });
  }
  setTimeout(() => $("rp-input").focus(), 30);
}

async function submitPin() {
  if (pin.busy) return;
  const value = $("rp-input").value;
  if (!/^\d{4}$/.test(value)) return;
  pin.busy = true;
  const res = await api("/v1/reports/unlock", { method: "POST", body: JSON.stringify({ pin: value }) });
  pin.busy = false;
  if (!res.ok) {
    $("rp-input").value = "";
    paintDots();
    const err = $("rp-error");
    err.hidden = false;
    err.textContent = res.json?.error || "Could not check the PIN.";
    $("reports-pin").querySelector(".rp-card").classList.remove("is-shake");
    void $("reports-pin").offsetWidth;
    $("reports-pin").querySelector(".rp-card").classList.add("is-shake");
    return;
  }
  pin.token = res.json?.token || "";
  pin.idleMs = Number(res.json?.idleMinutes || 15) * 60000;
  pin.lastUse = Date.now();
  $("reports-pin").hidden = true;
  $("reports-shell").hidden = false;
  await loadReport();
}

/** Open the reports: PIN first when the lock is on. */
async function openReports() {
  const st = await api("/v1/shop-settings/reports-lock");
  pin.on = Boolean(st.ok && st.json?.enabled);
  if (pin.on && !pin.token) {
    lockReports();
    return;
  }
  $("reports-pin").hidden = true;
  await loadReport();
}

// Locks itself after 15 minutes without use (someone walked away).
for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) {
  document.addEventListener(ev, () => { pin.lastUse = Date.now(); }, { passive: true });
}
setInterval(() => {
  if (pin.on && pin.token && Date.now() - pin.lastUse > pin.idleMs) lockReports("Locked after 15 minutes without use.");
}, 20000);

async function ensureSession() {
  const me = await api("/v1/session/me");
  if (!me.ok || !me.json?.authenticated) {
    showLogin();
    return false;
  }
  state.role = me.json.role;
  state.permissions = me.json.permissions || [];
  if (!["admin", "cashier"].includes(state.role)) {
    showLogin("Admin or Cashier sign-in is required for Reports.");
    return false;
  }
  showMain();
  if (canViewReports()) await openReports();
  if (state.role === "admin") void checkOfficeDays();
  return true;
}

/** Days the office has checked and sent: pick them up; reload only if something came. */
async function checkOfficeDays() {
  try {
    const r = await api("/v1/office-sync", { method: "POST", body: "{}" });
    if (r.ok && Number(r.json?.days) > 0 && state.report) await loadReport();
  } catch {
    /* office not reachable: the report stays as it is */
  }
}

function bindUi() {
  $("login-btn").addEventListener("click", login);
  for (const id of ["login-username", "login-password"]) {
    $(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        login();
      }
    });
  }
  $("toggle-password-btn").addEventListener("click", () => {
    const input = $("login-password");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("toggle-password-btn").textContent = show ? "Hide" : "Show";
  });
  $("logout-btn").addEventListener("click", logout);
  $("apply-filters-btn").addEventListener("click", loadReport);
  // Changing a date or the shift reloads at once, so the boxes always match the report.
  let reloadTimer = 0;
  for (const id of ["filter-from", "filter-to", "filter-shift"]) {
    $(id).addEventListener("change", () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        const from = $("filter-from").value;
        const to = $("filter-to").value;
        if (id !== "filter-shift" && from && to && from > to) {
          setStatus("From date must be on or before To date.", false);
          return;
        }
        const cid = state.statementCustomerId;
        state.statement = null;
        void loadReport().then(() => {
          if (cid && state.tab === "customers") void openStatement(cid);
        });
      }, 400);
    });
  }
  $("refresh-btn").addEventListener("click", loadReport);
  $("today-btn").addEventListener("click", () => {
    const today = state.report?.filters?.today || new Date().toISOString().slice(0, 10);
    $("filter-from").value = today;
    $("filter-to").value = today;
    $("filter-shift").value = "";
    loadReport();
  });
  $("export-btn").addEventListener("click", exportCsv);
  $("print-btn").addEventListener("click", () => printActiveReport());
  document.querySelectorAll(".reports-tab").forEach((btn) => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
  });
}

bindUi();
ensureSession();

/** Report hours use the shop time zone: warn when it is not this PC's clock. */
function renderTimeZoneWarn(zone) {
  const el = $("reports-tz-warn");
  if (!el) return;
  const m = timeZoneMismatch(zone);
  el.hidden = !m;
  if (!m) return;
  el.innerHTML = `⚠ ${escapeHtml(m.text)} <a href="/shop-settings.html">Fix in Shop settings → Time zone</a>`;
}
