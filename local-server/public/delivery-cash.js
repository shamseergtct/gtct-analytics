/* P2-E3B UI1: read-only delivery roster + rider-scoped handover display.
 * The existing server validates all amounts, assignments, permissions and idempotency.
 */
import {
  buildRiderCashPrintHtml,
  openRiderCashPrint,
  moneyPreview,
  formatPrintToken,
  groupPrintBillsByDate,
} from './delivery-cash-print.js';
import { openDeliveredPayment } from './deliveredPay.js?v=2';

const $ = (id) => document.getElementById(id);
let refreshBusy = false;
let selectedRiderId = null; // No rider selected; no cash confirmation in overview.
let expandedBoyId = null;
// Orders still out with a rider (not delivered yet): shown, never counted in balances.
let outOrders = [];
function outFor(riderId) { return outOrders.filter((o) => o.riderUserId === riderId); }
// Ticked "Pending delivery" bills (order ids) for "Mark delivered".
const outPicked = new Set();
let outMarkBusy = false;
let snapshot = { riders: [], pending: [], history: [], deliveredBusinessDates: [], settlementDates: [] };
const submissions = new Map(); // Preserve an uncertain network retry's submission ID.
let shopDisplayName = 'Shop';
let printPreview = null;
let printMode = 'THERMAL';

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = String(text);
  return item;
}
async function api(path, method = 'GET', body) {
  const res = await fetch(path, { method, credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, json };
}
function notice(message, type = '') {
  const box = $('notification');
  box.className = `cash-notice${type ? ` ${type}` : ''}`;
  box.textContent = message;
}
function money(v, dec = 3, cc = 'BHD') {
  const digits = Number.isInteger(Number(dec)) && Number(dec) >= 0 && Number(dec) <= 3 ? Number(dec) : 3;
  return `${(Number(v) / 10 ** digits).toFixed(digits)} ${cc}`;
}
function moneyAmount(v, dec = 3) {
  const digits = Number.isInteger(Number(dec)) && Number(dec) >= 0 && Number(dec) <= 3 ? Number(dec) : 3;
  return (Number(v) / 10 ** digits).toFixed(digits);
}
/** Collect-page style: "BHD 1.200" */
function moneyLabel(v, dec = 3, cc = 'BHD') {
  return `${String(cc || 'BHD').trim()} ${moneyAmount(v, dec)}`;
}
function totals(items) {
  const map = new Map();
  for (const o of items) {
    const key = `${o.currencyCode}:${o.currencyDecimals}`;
    const old = map.get(key);
    if (old) old.amount += o.amountCents;
    else map.set(key, { amount: o.amountCents, currencyCode: o.currencyCode, currencyDecimals: o.currencyDecimals });
  }
  return [...map.values()].map(o => money(o.amount, o.currencyDecimals, o.currencyCode)).join(' + ') || '—';
}
function getRiders() {
  const map = new Map();
  for (const r of snapshot.riders) {
    if (r.userId) map.set(r.userId, { ...r });
  }
  // Retain historical / no-longer-active riders represented by settlements.
  for (const o of [...snapshot.pending, ...snapshot.history]) {
    if (!o.driverUserId) continue;
    if (!map.has(o.driverUserId)) {
      map.set(o.driverUserId, { userId: o.driverUserId, fullName: o.driverName || 'Delivery Boy', isActive: false });
    }
  }
  return [...map.values()].sort((a, b) =>
    Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)) ||
    String(a.fullName).localeCompare(String(b.fullName)));
}
function pendingFor(id) { return snapshot.pending.filter(x => x.driverUserId === id); }
function historyFor(id) { return snapshot.history.filter(x => x.driverUserId === id); }
function btnRider(rider, title, subtitle, count, initials, active) {
  const btn = element('button', 'cash-rider-btn');
  btn.type = 'button';
  btn.setAttribute('aria-pressed', String(selectedRiderId === rider));
  btn.append(element('span', 'cash-avatar', initials));
  const meta = element('span', 'cash-rider-meta');
  meta.append(element('span', 'cash-rider-name', title), element('span', 'cash-rider-sub', subtitle));
  btn.append(meta, element('span', `cash-count${count > 0 ? ' has-pending' : ''}`, count));
  btn.addEventListener('click', () => {
    selectedRiderId = rider;
    selectPendingDayForRider();
    render();
    resetBatchDecision();
    void Promise.all([loadBatch(), loadRiderDaySummaries()]);
  });
  if (!active) btn.title = 'Inactive rider; history remains visible';
  return btn;
}
function selectRider(riderId) {
  selectedRiderId = riderId || null;
  if (riderId) expandedBoyId = riderId;
  selectPendingDayForRider();
  render();
  resetBatchDecision();
  void Promise.all([loadBatch(), loadRiderDaySummaries()]);
}
function mapPaymentBill(o, fallback = {}) {
  const orderTotal = Number(
    o.orderTotalMinor ?? o.amountMinor ?? o.amountCents ?? fallback.amountMinor ?? 0
  );
  const cash = Number(
    o.cashWithRiderMinor ??
      (o.riderPartOnly || o.split ? o.amountMinor ?? o.amountCents : null) ??
      fallback.cashWithRiderMinor ??
      0
  );
  return {
    orderId: o.orderId || '',
    orderNumber: o.orderNumber || '',
    tokenNumber: o.tokenNumber,
    amountMinor: orderTotal,
    orderTotalMinor: orderTotal,
    shopPaidMinor: Number(o.shopPaidMinor ?? fallback.shopPaidMinor ?? 0),
    creditMinor: Number(o.creditMinor ?? fallback.creditMinor ?? 0),
    cashWithRiderMinor: Number.isFinite(cash) ? cash : 0,
    commissionMinor: Number.isSafeInteger(o.commissionMinor) ? o.commissionMinor : 0,
    settled: Boolean(o.settled ?? fallback.settled),
    // Delivered with no payment recorded (shop must set it).
    paymentNotSet: Boolean(o.paymentNotSet),
    notSetMinor: Number(o.notSetMinor || 0),
    customerName: o.customerName || '',
    blockNumber: o.blockNumber || '',
    businessDate: o.businessDate || fallback.businessDate || '',
    currencyCode: o.currencyCode || fallback.currencyCode || 'BHD',
    currencyDecimals: o.currencyDecimals ?? fallback.currencyDecimals ?? 3,
  };
}
function previewForRider(riderId) {
  const summary = riderDaySummaries.get(riderId)?.preview;
  if (summary) return summary;
  if (batchSnapshot?.preview?.riderUserId === riderId) return batchSnapshot.preview;
  return null;
}
function billsFromPreview(preview) {
  if (!preview) return [];
  const source =
    (Array.isArray(preview.bills) && preview.bills.length && preview.bills) ||
    (Array.isArray(preview.overview?.bills) &&
      preview.overview.bills.length &&
      preview.overview.bills) ||
    (Array.isArray(preview.orders) && preview.orders.length && preview.orders) ||
    [];
  return source.map((o) =>
    mapPaymentBill(o, {
      businessDate: o.businessDate || preview.businessDate || '',
      currencyCode: preview.currencyCode || 'BHD',
      currencyDecimals: preview.currencyDecimals ?? 3,
    })
  );
}
function billsForRider(riderId) {
  const fromPreview = billsFromPreview(previewForRider(riderId));
  if (fromPreview.length) return fromPreview;
  return pendingFor(riderId)
    .filter((o) => dateInBatchRange(o.businessDate))
    .map((o) =>
      mapPaymentBill({
        orderNumber: o.orderNumber,
        tokenNumber: o.tokenNumber,
        amountMinor: Number(o.amountCents || 0),
        orderTotalMinor: Number(o.orderTotalCents || o.amountCents || 0),
        shopPaidMinor: Number(o.shopPaidMinor || 0),
        creditMinor: Number(o.creditMinor || 0),
        cashWithRiderMinor: Number(o.amountCents || 0),
        commissionMinor: o.commissionMinor,
        settled: Boolean(o.settled),
        customerName: o.customerName || '',
        businessDate: o.businessDate || '',
        currencyCode: o.currencyCode || 'BHD',
        currencyDecimals: o.currencyDecimals ?? 3,
        split: o.split,
        riderPartOnly: o.split,
      })
    );
}
function formatBillToken(token) {
  if (token == null || token === '') return '—';
  const n = Number(token);
  if (Number.isFinite(n) && Number.isInteger(n) && n >= 0) {
    return String(n).padStart(3, '0');
  }
  return String(token);
}
function buildBillGroups(bills) {
  const groups = new Map();
  for (const bill of bills) {
    const key = bill.businessDate || 'Bills';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bill);
  }
  return [...groups.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)));
}
function billStatusLabel(bill) {
  if (bill?.settled) return 'Settled';
  const shop = Number(bill?.shopPaidMinor || 0);
  const credit = Number(bill?.creditMinor || 0);
  const cash = Number(bill?.cashWithRiderMinor || 0);
  if (cash > 0 && (shop > 0 || credit > 0)) return 'Partial';
  if (cash > 0) return 'Cash pending';
  if (credit > 0 && shop === 0) return 'Credit';
  if (shop > 0) return 'Shop paid';
  return 'Open';
}
function billTypeTags(bill) {
  const tags = [];
  const shop = Number(bill?.shopPaidMinor || 0);
  const credit = Number(bill?.creditMinor || 0);
  const cash = Number(bill?.cashWithRiderMinor || 0);
  if (bill?.settled) tags.push(['Settled', 'settled']);
  if (shop > 0) tags.push(['Shop paid', 'shop']);
  if (credit > 0) tags.push(['Credit', 'credit']);
  if (cash > 0 && !bill?.settled) tags.push(['Cash pending', 'cash']);
  else if (cash > 0 && bill?.settled) tags.push(['Cash', 'cash']);
  if (!tags.length) tags.push([billStatusLabel(bill), 'open']);
  return tags;
}
/** Split bills into Paid / Credit / Pending for separate lists + subtotals. */
function billPaymentBucket(bill) {
  const shop = Number(bill?.shopPaidMinor || 0);
  const credit = Number(bill?.creditMinor || 0);
  const cash = Number(bill?.cashWithRiderMinor || 0);
  if (bill?.settled || (shop > 0 && cash === 0 && credit === 0)) return 'paid';
  if (cash > 0) return 'pending';
  if (credit > 0) return 'credit';
  if (shop > 0) return 'paid';
  return 'pending';
}
function splitBillsByPayment(bills) {
  const buckets = {
    paid: [],
    credit: [],
    pending: [],
  };
  for (const bill of bills) buckets[billPaymentBucket(bill)].push(bill);
  return buckets;
}
function buildPaymentBillsTable(rows, dec, cc, options = {}) {
  const subtotalLabel = options.subtotalLabel || 'Total';
  const table = document.createElement('table');
  table.className = 'cash-bills-table cash-bills-table--detail';
  table.innerHTML = `<colgroup>
      <col class="col-bill">
      <col class="col-token">
      <col class="col-amount">
      <col class="col-shop">
      <col class="col-credit">
      <col class="col-cash">
      <col class="col-status">
      <col class="col-customer">
    </colgroup>
    <thead><tr>
      <th scope="col" class="col-bill">Bill No.</th>
      <th scope="col" class="col-token">Token</th>
      <th scope="col" class="num col-amount">Amount</th>
      <th scope="col" class="num col-shop">Shop Paid</th>
      <th scope="col" class="num col-credit">Credit</th>
      <th scope="col" class="num col-cash">Cash</th>
      <th scope="col" class="col-status">Tags</th>
      <th scope="col" class="col-customer">Customer</th>
    </tr></thead>`;
  const tbody = document.createElement('tbody');
  let groupTotal = 0;
  let groupShop = 0;
  let groupCredit = 0;
  let groupCash = 0;
  for (const bill of rows) {
    const amount = Number(bill.amountMinor || bill.orderTotalMinor || 0);
    const shop = Number(bill.shopPaidMinor || 0);
    const credit = Number(bill.creditMinor || 0);
    const cash = Number(bill.cashWithRiderMinor || 0);
    groupTotal += amount;
    groupShop += shop;
    groupCredit += credit;
    groupCash += cash;
    const tr = document.createElement('tr');
    if (bill.settled) tr.classList.add('is-settled');
    tr.innerHTML = `<td class="col-bill"></td><td class="col-token"></td>
      <td class="num col-amount"></td><td class="num col-shop"></td>
      <td class="num col-credit"></td><td class="num col-cash"></td>
      <td class="col-status"></td><td class="col-customer"></td>`;
    tr.children[0].textContent = bill.orderNumber || '—';
    tr.children[1].textContent = formatBillToken(bill.tokenNumber);
    tr.children[2].textContent = moneyLabel(amount, dec, cc);
    tr.children[3].textContent = moneyLabel(shop, dec, cc);
    tr.children[4].textContent = moneyLabel(credit, dec, cc);
    tr.children[5].textContent = moneyLabel(cash, dec, cc);
    const tagHost = element('div', 'cash-bill-tags');
    for (const [label, tone] of billTypeTags(bill)) {
      tagHost.append(element('span', `cash-bill-status is-${tone}`, label));
    }
    tr.children[6].replaceChildren(tagHost);
    const customer = String(bill.customerName ?? '').trim();
    tr.children[7].textContent = customer && customer !== '—' ? customer : '—';
    tbody.append(tr);
  }
  table.append(tbody);
  const tfoot = document.createElement('tfoot');
  tfoot.innerHTML = `<tr>
      <td class="col-bill"></td>
      <td class="col-token"></td>
      <td class="num col-amount"></td>
      <td class="num col-shop"></td>
      <td class="num col-credit"></td>
      <td class="num col-cash"></td>
      <td class="col-status"></td>
      <td class="col-customer"></td>
    </tr>`;
  const footCells = tfoot.querySelectorAll('td');
  footCells[0].textContent = subtotalLabel;
  footCells[2].textContent = moneyLabel(groupTotal, dec, cc);
  footCells[3].textContent = moneyLabel(groupShop, dec, cc);
  footCells[4].textContent = moneyLabel(groupCredit, dec, cc);
  footCells[5].textContent = moneyLabel(groupCash, dec, cc);
  table.append(tfoot);
  return {
    table,
    totals: {
      amount: groupTotal,
      shop: groupShop,
      credit: groupCredit,
      cash: groupCash,
    },
  };
}
function appendPaymentSections(host, bills, dec, cc) {
  const sections = [
    { key: 'paid', title: 'Paid', tone: 'paid', subtotalLabel: 'Subtotal · Paid' },
    { key: 'credit', title: 'Credit', tone: 'credit', subtotalLabel: 'Subtotal · Credit' },
    { key: 'pending', title: 'Pending', tone: 'pending', subtotalLabel: 'Subtotal · Pending' },
  ];
  const buckets = splitBillsByPayment(bills);
  let rendered = 0;
  for (const section of sections) {
    const rows = buckets[section.key];
    if (!rows.length) continue;
    rendered += 1;
    const block = element('div', `cash-bill-section is-${section.tone}`);
    const amount = rows.reduce((s, b) => s + Number(b.amountMinor || 0), 0);
    const head = element('div', 'cash-bill-section-head');
    head.append(
      element('strong', '', section.title),
      element(
        'span',
        '',
        `${rows.length} bill${rows.length === 1 ? '' : 's'} · ${moneyLabel(amount, dec, cc)}`
      )
    );
    block.append(head);
    const scroll = element('div', 'cash-bills-scroll');
    scroll.append(
      buildPaymentBillsTable(rows, dec, cc, {
        subtotalLabel: section.subtotalLabel,
      }).table
    );
    block.append(scroll);
    host.append(block);
  }
  if (!rendered) {
    host.append(element('p', 'cash-empty', 'No delivery bills for this rider.'));
  }
  return buckets;
}
function printRiderBills(riderId, bills, { businessDate = '', commissionMinor = 0 } = {}) {
  const rider = getRiders().find((r) => r.userId === riderId);
  const list = Array.isArray(bills) ? bills.filter(Boolean) : [];
  if (!list.length) {
    notice('No bills to print for this rider.', 'bad');
    return;
  }
  const sample = list[0];
  const dec = sample?.currencyDecimals ?? 3;
  const cc = sample?.currencyCode || 'BHD';
  const buckets = splitBillsByPayment(list);
  const totalAmountMinor = list.reduce((s, b) => s + Number(b.amountMinor || 0), 0);
  const paidMinor = buckets.paid.reduce((s, b) => s + Number(b.amountMinor || 0), 0);
  const creditSectionMinor = buckets.credit.reduce((s, b) => s + Number(b.amountMinor || 0), 0);
  const creditMinor = list.reduce((s, b) => s + Number(b.creditMinor || 0), 0);
  const shopPaidMinor = list.reduce((s, b) => s + Number(b.shopPaidMinor || 0), 0);
  const pendingMinor = buckets.pending.reduce(
    (s, b) => s + Number(b.cashWithRiderMinor || b.amountMinor || 0),
    0
  );
  const billCommissionMinor = list.reduce(
    (s, b) => s + (Number.isSafeInteger(Number(b.commissionMinor)) ? Number(b.commissionMinor) : 0),
    0
  );
  openPrintPreview({
    riderId,
    boyName: rider?.fullName || 'Delivery Boy',
    bills: list,
    businessDate:
      businessDate ||
      $('batch-day')?.value ||
      list[0]?.businessDate ||
      '',
    currency: cc,
    currencyDecimals: dec,
    summary: {
      bills: list.length,
      totalAmountMinor,
      paidMinor: paidMinor || shopPaidMinor,
      shopPaidMinor,
      creditMinor: creditSectionMinor || creditMinor,
      pendingMinor,
      payableMinor: pendingMinor,
      commissionMinor: Number.isSafeInteger(commissionMinor)
        ? commissionMinor
        : billCommissionMinor,
    },
  });
}
function shortDay(d) {
  const t = new Date(`${d}T12:00:00`);
  return d && Number.isFinite(t.getTime()) ? t.toLocaleDateString([], { day: 'numeric', month: 'short' }) : d || '';
}
/**
 * One bill can be part cash / part shop / part credit, so each part goes to
 * its own list; the lists' subtotals add up to the bills' total.
 */
function settlementParts(bills) {
  const parts = { collect: [], shop: [], credit: [], collected: [], notSet: [] };
  for (const b of bills) {
    const total = Number(b.amountMinor || b.orderTotalMinor || 0);
    const cash = Number(b.cashWithRiderMinor || 0);
    const shop = Number(b.shopPaidMinor || 0);
    const credit = Number(b.creditMinor || 0);
    if (cash > 0) parts[b.settled ? 'collected' : 'collect'].push({ bill: b, part: cash, total });
    if (shop > 0) parts.shop.push({ bill: b, part: shop, total });
    if (credit > 0) parts.credit.push({ bill: b, part: credit, total });
    // Delivered with no payment recorded: the shop must set it (never guessed as rider cash).
    if (b.paymentNotSet) {
      parts.notSet.push({ bill: b, part: Number(b.notSetMinor || total - shop - credit), total });
      continue;
    }
    if (!cash && !shop && !credit) parts[b.settled ? 'collected' : 'collect'].push({ bill: b, part: total, total });
  }
  return parts;
}
function settlementSection(title, rows, dec, cc, { open = false, manyDays = false, subtotalLabel = '' } = {}) {
  const sum = rows.reduce((n, r) => n + r.part, 0);
  const det = document.createElement('details');
  det.className = 'cash-std-section';
  det.open = open && rows.length > 0;
  const summary = document.createElement('summary');
  summary.append(
    element('span', 'cash-std-section-title', `${title} · ${rows.length} bill${rows.length === 1 ? '' : 's'}`),
    element('span', `cash-std-section-sum${rows.length ? '' : ' muted'}`, moneyLabel(sum, dec, cc))
  );
  det.append(summary);
  if (!rows.length) return det;
  const wrap = element('div', 'reports-table-wrap');
  const table = document.createElement('table');
  table.className = 'reports-table cash-std-table';
  const head = ['Bill no.', 'Token', ...(manyDays ? ['Date'] : []), 'Customer', 'Block', 'Amount'];
  table.innerHTML = `<thead><tr>${head.map((h, i) => `<th${i === head.length - 1 ? ' class="num"' : ''}></th>`).join('')}</tr></thead><tbody></tbody>`;
  table.querySelectorAll('th').forEach((th, i) => { th.textContent = head[i]; });
  const tbody = table.querySelector('tbody');
  for (const r of rows) {
    const tr = document.createElement('tr');
    const cells = [
      r.bill.orderNumber || '—',
      formatBillToken(r.bill.tokenNumber),
      ...(manyDays ? [shortDay(r.bill.businessDate)] : []),
      String(r.bill.customerName || '').trim() || '—',
      r.bill.blockNumber || '—',
    ];
    for (const c of cells) tr.append(element('td', '', c));
    const amt = element('td', 'num');
    amt.append(element('span', '', moneyLabel(r.part, dec, cc)));
    if (r.part !== r.total) amt.append(element('small', 'cash-std-of', ` of ${moneyLabel(r.total, dec, cc)}`));
    tr.append(amt);
    tbody.append(tr);
  }
  const tot = document.createElement('tr');
  tot.className = 'reports-total-row';
  const label = element('td', '');
  label.append(element('strong', '', subtotalLabel || `Subtotal · ${title.replace(/^\S+\s/, '')}`));
  tot.append(label);
  for (let i = 1; i < head.length - 1; i += 1) tot.append(element('td', ''));
  const sumCell = element('td', 'num');
  sumCell.append(element('strong', '', moneyLabel(sum, dec, cc)));
  tot.append(sumCell);
  tbody.append(tot);
  wrap.append(table);
  det.append(wrap);
  return det;
}
/** How a not-yet-delivered bill was already settled at the shop (null = rider collects all). */
function outPayTag(o, dec, cc) {
  const total = Number(o.amountMinor || 0);
  const paid = Number(o.shopPaidMinor || 0);
  const credit = Number(o.creditMinor || 0);
  const settled = paid + credit;
  if (settled <= 0) return null;
  if (settled >= total) {
    if (paid && credit) return { text: 'Paid + credit', tone: 'paid' };
    return credit ? { text: 'Credit', tone: 'credit' } : { text: 'Paid', tone: 'paid' };
  }
  return { text: `Part paid · collect ${moneyLabel(total - settled, dec, cc)}`, tone: 'part' };
}
function pendingDeliverySection(outs, dec, cc, days) {
  for (const id of [...outPicked]) if (!outOrders.some((o) => o.orderId === id)) outPicked.delete(id);
  const markable = outs.filter((o) => o.status === 'PENDING');
  const sum = outs.reduce((n, o) => n + Number(o.amountMinor || 0), 0);
  const manyDays = new Set(outs.map((o) => o.businessDate)).size > 1 || !outs.every((o) => o.businessDate === days[0]);
  const det = document.createElement('details');
  det.className = 'cash-std-section is-out';
  det.open = true;
  const summary = document.createElement('summary');
  summary.append(
    element('span', 'cash-std-section-title', `🛵 Pending delivery · ${outs.length} bill${outs.length === 1 ? '' : 's'}`),
    element('span', 'cash-std-section-sum', moneyLabel(sum, dec, cc))
  );
  det.append(summary);

  // Tick bills → Mark delivered (same "Delivered" as the order card, one by one).
  const bar = element('div', 'cash-out-bar');
  const allLab = element('label', 'cash-out-all');
  const all = document.createElement('input');
  all.type = 'checkbox';
  allLab.append(all, element('span', '', 'Select all'));
  const count = element('span', 'cash-out-count', '');
  const markBtn = element('button', 'btn primary small', '');
  markBtn.type = 'button';
  bar.append(allLab, count, markBtn);
  det.append(bar);

  const wrap = element('div', 'reports-table-wrap');
  const table = document.createElement('table');
  table.className = 'reports-table cash-std-table';
  const head = ['', 'Bill no.', 'Token', ...(manyDays ? ['Date'] : []), 'Customer', 'Block', 'Amount'];
  table.innerHTML = `<thead><tr>${head.map((h, i) => `<th${i === head.length - 1 ? ' class="num"' : i === 0 ? ' class="cash-out-tick"' : ''}></th>`).join('')}</tr></thead><tbody></tbody>`;
  table.querySelectorAll('th').forEach((th, i) => { th.textContent = head[i]; });
  const tbody = table.querySelector('tbody');
  const boxes = [];
  for (const o of outs) {
    const tr = document.createElement('tr');
    const tickTd = element('td', 'cash-out-tick');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = outPicked.has(o.orderId);
    cb.disabled = o.status !== 'PENDING';
    cb.setAttribute('aria-label', `Select ${o.orderNumber}`);
    if (o.status !== 'PENDING') tickTd.title = 'Rider asked to cancel this order — review it on the Orders page.';
    cb.addEventListener('change', () => {
      if (cb.checked) outPicked.add(o.orderId);
      else outPicked.delete(o.orderId);
      paint();
    });
    tickTd.append(cb);
    boxes.push([cb, o]);
    tr.append(tickTd);
    tr.addEventListener('click', (e) => {
      if (e.target === cb || cb.disabled) return;
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event('change'));
    });
    const cells = [o.orderNumber || '—', formatBillToken(o.tokenNumber), ...(manyDays ? [shortDay(o.businessDate)] : []), String(o.customerName || '').trim() || '—', o.blockNumber || '—'];
    for (const c of cells) tr.append(element('td', '', c));
    const amt = element('td', 'num');
    const tag = outPayTag(o, dec, cc);
    if (tag) amt.append(element('span', `cash-pay-tag is-${tag.tone}`, tag.text), ' ');
    amt.append(element('span', '', moneyLabel(Number(o.amountMinor || 0), dec, cc)));
    if (o.status !== 'PENDING') amt.append(element('small', 'cash-std-of', ' · cancel asked'));
    tr.append(amt);
    tbody.append(tr);
  }
  const tot = document.createElement('tr');
  tot.className = 'reports-total-row';
  tot.append(element('td', ''));
  const lab = element('td', '');
  lab.append(element('strong', '', 'Subtotal · Pending delivery'));
  tot.append(lab);
  for (let i = 2; i < head.length - 1; i += 1) tot.append(element('td', ''));
  const sumCell = element('td', 'num');
  sumCell.append(element('strong', '', moneyLabel(sum, dec, cc)));
  tot.append(sumCell);
  tbody.append(tot);
  wrap.append(table);
  det.append(wrap);
  det.append(element('p', 'cash-std-out-note', 'Still out with the rider — not counted in Balance to pay until marked Delivered.'));

  function paint() {
    const picked = markable.filter((o) => outPicked.has(o.orderId));
    const pickedSum = picked.reduce((n, o) => n + Number(o.amountMinor || 0), 0);
    all.checked = markable.length > 0 && picked.length === markable.length;
    all.indeterminate = picked.length > 0 && picked.length < markable.length;
    all.disabled = !markable.length || outMarkBusy;
    count.textContent = picked.length ? `${picked.length} selected · ${moneyLabel(pickedSum, dec, cc)}` : 'Tick the bills the rider delivered';
    markBtn.textContent = outMarkBusy ? 'Marking…' : `✓ Mark delivered${picked.length ? ` (${picked.length})` : ''}`;
    markBtn.disabled = outMarkBusy || !picked.length;
  }
  all.addEventListener('change', () => {
    for (const [cb, o] of boxes) {
      if (cb.disabled) continue;
      cb.checked = all.checked;
      if (all.checked) outPicked.add(o.orderId);
      else outPicked.delete(o.orderId);
    }
    paint();
  });
  markBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const picked = markable.filter((o) => outPicked.has(o.orderId));
    if (!picked.length) return;
    outMarkBusy = true;
    paint();
    await openDeliveredPayment({
      orders: picked,
      mode: 'deliver',
      api,
      onDone: async ({ done, failed }) => {
        for (const o of picked) outPicked.delete(o.orderId);
        await refresh(false);
        notice(
          failed.length
            ? `${done} marked delivered. Not marked: ${failed.join(' · ')}`
            : `✓ ${done} bill${done === 1 ? '' : 's'} marked delivered with payment${
                picked.some((o) => !dateInBatchRange(o.businessDate))
                  ? ` (on ${[...new Set(picked.map((o) => shortDay(o.businessDate)))].join(', ')} — choose those dates to collect)`
                  : ''
              }.`,
          failed.length ? 'bad' : 'good'
        );
      },
    });
    outMarkBusy = false;
    paint();
  });
  paint();
  return det;
}
function renderBillDetails(riderId) {
  const wrap = element('div', 'cash-bill-groups reports-page');
  const bills = billsForRider(riderId);
  const rider = getRiders().find((r) => r.userId === riderId);
  const pending = pendingFor(riderId).filter((o) => dateInBatchRange(o.businessDate));
  const riderPreview = previewForRider(riderId);
  const overview = riderPreview?.overview || null;
  const available = batchAvailable(
    selectedRiderId === riderId ? batchSnapshot?.preview : riderPreview
  );
  const sample = bills[0] || pending[0];
  const dec = sample?.currencyDecimals ?? overview?.currencyDecimals ?? 3;
  const cc = sample?.currencyCode || overview?.currencyCode || 'BHD';
  const parts = settlementParts(bills);
  const sumOf = (list) => list.reduce((n, r) => n + r.part, 0);
  const totalMinor = bills.length
    ? bills.reduce((s, o) => s + Number(o.amountMinor || 0), 0)
    : overview ? Number(overview.totalDeliveredMinor || 0) : 0;
  const shopMinor = sumOf(parts.shop);
  const creditMinor = sumOf(parts.credit);
  const collectedMinor = sumOf(parts.collected);
  const notSetMinor = sumOf(parts.notSet);
  const collectMinor = bills.length ? sumOf(parts.collect) : pending.reduce((s, o) => s + Number(o.amountCents || 0), 0);
  const commission = Number.isSafeInteger(available?.amount) ? available.amount : 0;
  const balance = Math.max(0, collectMinor - commission);
  const days = [...new Set(bills.map((b) => b.businessDate).filter(Boolean))].sort();
  const dayText = days.length > 1 ? `${shortDay(days[0])} – ${shortDay(days[days.length - 1])}` : days[0] ? shortDay(days[0]) : '';

  const shell = element('div', 'cash-std-shell');
  const head = element('div', 'cash-std-head');
  head.append(element('h3', '', `${rider?.fullName || 'Delivery Boy'}${dayText ? ` · ${dayText}` : ''}`));
  const printBtn = element('button', 'btn ghost small', '🖨 Print');
  printBtn.type = 'button';
  printBtn.disabled = !bills.length;
  printBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    printRiderBills(riderId, bills, {
      businessDate: $('batch-day')?.value || bills[0]?.businessDate || '',
      commissionMinor: commission,
    });
  });
  head.append(printBtn);
  shell.append(head);

  const grid = element('div', 'reports-stat-grid cash-std-cards');
  for (const [label, value, cls] of [
    ['Bills', String(bills.length || pending.length)],
    ['Total', moneyLabel(totalMinor, dec, cc)],
    ['Shop paid', moneyLabel(shopMinor, dec, cc)],
    ['Credit', moneyLabel(creditMinor, dec, cc)],
    ['Commission', moneyLabel(commission, dec, cc)],
    ['Balance to pay', moneyLabel(balance, dec, cc), balance > 0 ? 'is-warn' : ''],
    ...(parts.notSet.length ? [['Payment not set', `${parts.notSet.length} · ${moneyLabel(notSetMinor, dec, cc)}`, 'is-warn']] : []),
  ]) {
    const cell = element('div', cls || '');
    cell.append(element('span', '', label), element('strong', '', value));
    grid.append(cell);
  }
  shell.append(grid);

  const outs = outFor(riderId);
  if (outs.length) shell.append(pendingDeliverySection(outs, dec, cc, days));
  if (!bills.length) {
    shell.append(element('p', 'cash-empty', outs.length ? 'No delivered bills to collect in this date range yet.' : 'No delivery bills for this rider in this date range.'));
  } else {
    const manyDays = days.length > 1;
    if (parts.notSet.length) {
      const sec = settlementSection('⚠ Payment not set', parts.notSet, dec, cc, { open: true, manyDays });
      sec.classList.add('cash-std-notset');
      const bar = element('div', 'cash-notset-bar');
      bar.append(element('span', '', 'Delivered, but how it was paid is not recorded. These are not in the balance until you set the payment.'));
      const setBtn = element('button', 'btn primary small', `Set payment (${parts.notSet.length})`);
      setBtn.type = 'button';
      setBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void openDeliveredPayment({
          orders: parts.notSet.map((r) => r.bill),
          mode: 'set',
          api,
          onDone: async ({ done, failed }) => {
            await refresh(false);
            notice(failed.length ? `${done} saved. Not saved: ${failed.join(' · ')}` : `✓ Payment set for ${done} bill${done === 1 ? '' : 's'}.`, failed.length ? 'bad' : 'good');
          },
        });
      });
      bar.append(setBtn);
      sec.querySelector('summary')?.after(bar);
      shell.append(sec);
    }
    shell.append(
      settlementSection('💵 Cash to collect', parts.collect, dec, cc, { open: true, manyDays }),
      settlementSection('🏪 Paid at shop', parts.shop, dec, cc, { open: true, manyDays }),
      settlementSection('📒 Credit', parts.credit, dec, cc, { open: true, manyDays }),
      settlementSection('✓ Already collected', parts.collected, dec, cc, { manyDays })
    );
  }

  const calc = element('div', 'cash-std-calc');
  const line = (k, v, cls = '') => {
    const row = element('div', cls);
    row.append(element('span', '', k), element(cls ? 'strong' : 'span', '', v));
    calc.append(row);
  };
  line('Total bills', moneyLabel(totalMinor, dec, cc), 'is-first');
  line('− Paid at shop', moneyLabel(shopMinor, dec, cc));
  line('− Credit', moneyLabel(creditMinor, dec, cc));
  if (collectedMinor > 0) line('− Already collected', moneyLabel(collectedMinor, dec, cc));
  if (notSetMinor > 0) line('− Payment not set (set it to include)', moneyLabel(notSetMinor, dec, cc));
  line('− Commission', moneyLabel(commission, dec, cc));
  line('= Balance to pay', moneyLabel(balance, dec, cc), 'is-total');
  shell.append(calc);

  wrap.append(shell);
  return wrap;
}

function closePrintPreview() {
  printPreview = null;
  const modal = $('cash-print-modal');
  if (modal) modal.hidden = true;
}

function openPrintPreview(payload) {
  if (!payload?.bills?.length) {
    notice('No bills to print for this rider.', 'bad');
    return;
  }
  printPreview = payload;
  printMode = 'THERMAL';
  const modal = $('cash-print-modal');
  if (!modal) return;
  modal.hidden = false;
  $('cash-print-subtitle').textContent =
    `${payload.boyName} · ${payload.businessDate || '—'}`;
  renderPrintPreview();
}

function renderPrintPreview() {
  const host = $('cash-print-preview');
  if (!host || !printPreview) return;
  const thermalBtn = $('cash-print-mode-thermal');
  const a4Btn = $('cash-print-mode-a4');
  if (thermalBtn) thermalBtn.classList.toggle('is-active', printMode === 'THERMAL');
  if (a4Btn) a4Btn.classList.toggle('is-active', printMode === 'A4');

  const bills = [...(printPreview.bills || [])];
  const dateGroups = groupPrintBillsByDate(bills);
  const dec = printPreview.currencyDecimals ?? 3;
  const cc = printPreview.currency || 'BHD';
  const slip = element('div', `cash-print-slip ${printMode === 'THERMAL' ? 'is-thermal' : 'is-a4'}`);
  slip.append(element('div', 'shop', shopDisplayName || 'Shop'));
  const meta = element('div', 'meta');
  meta.append(
    element('div', '', printPreview.boyName || 'Delivery Boy'),
    element('div', '', printPreview.businessDate || '—')
  );
  slip.append(meta, element('div', 'line'));

  if (!dateGroups.length) {
    slip.append(element('p', 'empty', 'No bills to print for this delivery boy.'));
  } else {
    for (const group of dateGroups) {
      const head = element('div', 'group-h');
      head.append(
        element('span', '', group.date),
        element('span', '', `${group.bills.length} · ${moneyPreview(group.amountTotal, dec, cc)}`)
      );
      slip.append(head);
      for (const section of group.sections || []) {
        const sectionHead = element('div', `section-h is-${section.key}`);
        sectionHead.append(
          element('strong', '', section.title),
          element(
            'span',
            '',
            `${section.bills.length} · ${moneyPreview(section.amountTotal, dec, cc)}`
          )
        );
        slip.append(sectionHead);
        const table = document.createElement('table');
        if (printMode === 'THERMAL') {
          table.innerHTML = `<thead><tr>
            <th>Bill</th><th class="tok">Token</th><th>Customer</th><th class="num">Amount</th>
          </tr></thead>`;
        } else {
          table.innerHTML = `<thead><tr>
            <th>Bill No.</th><th>Token</th><th>Customer</th><th class="num">Amount</th><th class="num">Commission</th>
          </tr></thead>`;
        }
        const tbody = document.createElement('tbody');
        for (const bill of section.bills) {
          const tr = document.createElement('tr');
          if (printMode === 'THERMAL') {
            tr.innerHTML = `<td></td><td class="tok"></td><td></td><td class="num"></td>`;
            tr.children[0].textContent = bill.orderNumber || '—';
            tr.children[1].textContent = formatPrintToken(bill.tokenNumber);
            tr.children[2].textContent = String(bill.customerName || '').trim() || '—';
            tr.children[3].textContent = moneyPreview(bill.amountMinor, dec, cc);
          } else {
            tr.innerHTML = `<td></td><td></td><td></td><td class="num"></td><td class="num"></td>`;
            tr.children[0].textContent = bill.orderNumber || '—';
            tr.children[1].textContent = formatPrintToken(bill.tokenNumber);
            tr.children[2].textContent = String(bill.customerName || '').trim() || '—';
            tr.children[3].textContent = moneyPreview(bill.amountMinor, dec, cc);
            tr.children[4].textContent = moneyPreview(
              Number.isSafeInteger(Number(bill.commissionMinor)) ? Number(bill.commissionMinor) : 0,
              dec,
              cc
            );
          }
          tbody.append(tr);
        }
        table.append(tbody);
        const tfoot = document.createElement('tfoot');
        if (printMode === 'THERMAL') {
          tfoot.innerHTML = `<tr><td colspan="3"></td><td class="num"></td></tr>`;
          tfoot.querySelector('td').textContent = section.subtotalLabel;
          tfoot.querySelector('.num').textContent = moneyPreview(section.amountTotal, dec, cc);
        } else {
          tfoot.innerHTML = `<tr><td colspan="3"></td><td class="num"></td><td class="num"></td></tr>`;
          tfoot.querySelector('td').textContent = section.subtotalLabel;
          const nums = tfoot.querySelectorAll('.num');
          nums[0].textContent = moneyPreview(section.amountTotal, dec, cc);
          nums[1].textContent = moneyPreview(section.commissionTotal, dec, cc);
        }
        table.append(tfoot);
        slip.append(table);
      }
    }
  }

  slip.append(element('div', 'line'));
  const summary = element('div', 'summary');
  const s = printPreview.summary || {};
  const summaryRows = [
    ['Bills', String(s.bills || 0)],
    ['Total Amount', moneyPreview(s.totalAmountMinor, dec, cc)],
    ['Paid', moneyPreview(s.paidMinor ?? s.shopPaidMinor, dec, cc)],
    ['Credit', moneyPreview(s.creditMinor, dec, cc)],
    ['Pending', moneyPreview(s.pendingMinor ?? s.payableMinor, dec, cc)],
    ['Commission', moneyPreview(s.commissionMinor, dec, cc)],
  ];
  for (const [label, value] of summaryRows) {
    const cell = document.createElement('div');
    if (printMode === 'THERMAL') {
      cell.append(element('span', '', label), element('span', '', value));
    } else {
      cell.append(element('div', 'label', label), element('div', 'value', value));
    }
    summary.append(cell);
  }
  slip.append(summary);
  host.replaceChildren(slip);
  const confirm = $('cash-print-confirm');
  if (confirm) confirm.disabled = !bills.length;
}

function confirmPrintPreview() {
  if (!printPreview?.bills?.length) return;
  try {
    const html = buildRiderCashPrintHtml({
      mode: printMode,
      shopName: shopDisplayName || 'Shop',
      boyName: printPreview.boyName,
      businessDate: printPreview.businessDate,
      bills: printPreview.bills,
      summary: printPreview.summary,
      currency: printPreview.currency,
      currencyDecimals: printPreview.currencyDecimals,
    });
    openRiderCashPrint(html);
    closePrintPreview();
  } catch (err) {
    notice(err?.message || 'Failed to open print preview.', 'bad');
  }
}

async function loadShopName() {
  try {
    const res = await api('/v1/shop-settings');
    if (res.ok) {
      const name = String(res.json?.shop?.displayName || '').trim();
      if (name) shopDisplayName = name;
    }
  } catch {
    /* keep default */
  }
}
function showRiders() {
  const host = $('rider-list');
  if (host) host.replaceChildren();
  const riders = getRiders();
  if ($('rider-total')) $('rider-total').textContent = `${riders.length} riders`;
  if (host) {
    host.append(btnRider(null, 'All riders', 'Overview · select a rider to settle', snapshot.pending.length, 'ALL', true));
  }
  const q = ($('rider-search')?.value || '').trim().toLocaleLowerCase();
  const matching = riders.filter(r => String(r.fullName).toLocaleLowerCase().includes(q));
  for (const r of matching) {
    const count = pendingFor(r.userId).length;
    const sub = `${r.isActive ? 'Active' : 'Inactive'} · ${count} pending invoice${count === 1 ? '' : 's'}`;
    const initials = (r.fullName || '?').split(/\s+/).filter(Boolean).slice(0, 2)
      .map(w => w[0]).join('').toUpperCase();
    if (host) host.append(btnRider(r.userId, r.fullName, sub, count, initials, r.isActive));
  }
  if (host && !matching.length) host.append(element('p', 'cash-empty', 'No delivery boy matches your search.'));

  const body = $('boy-summary-body');
  if (body) {
    body.replaceChildren();
    if (!matching.length) {
      const empty = document.createElement('tr');
      empty.innerHTML = '<td colspan="9" class="cash-empty-cell">No delivery boys found.</td>';
      body.append(empty);
    } else {
      const hiddenRiders = [];
      const sumRow = { bills: 0, out: 0, total: 0, shop: 0, credit: 0, commission: 0, balance: 0, count: 0, dec: 3, cc: 'BHD' };
      for (const r of matching) {
        const pending = pendingFor(r.userId);
        const pendingMinor = pending
          .filter((o) => dateInBatchRange(o.businessDate))
          .reduce((sum, o) => sum + Number(o.amountCents || 0), 0);
        const sample = pending[0] || historyFor(r.userId)[0];
        const dayEntry = riderDaySummaries.get(r.userId) || null;
        const overview = dayEntry?.preview?.overview || (
          selectedRiderId === r.userId && batchSnapshot?.preview?.riderUserId === r.userId
            ? batchSnapshot.preview.overview
            : null
        );
        const selected = selectedRiderId === r.userId;
        const expanded = expandedBoyId === r.userId;
        const dec = overview?.currencyDecimals ?? dayEntry?.preview?.currencyDecimals ?? sample?.currencyDecimals ?? 3;
        const cc = overview?.currencyCode || dayEntry?.preview?.currencyCode || sample?.currencyCode || 'BHD';
        // Same figures as the opened bill list (each bill split into cash / shop / credit).
        const rBills = billsForRider(r.userId);
        const rParts = rBills.length ? settlementParts(rBills) : null;
        const partSum = (list) => list.reduce((n, x) => n + x.part, 0);
        const totalMinor = rBills.length
          ? rBills.reduce((n, b) => n + Number(b.amountMinor || 0), 0)
          : overview ? Number(overview.totalDeliveredMinor || 0) : pendingMinor;
        const shopPaidMinor = rParts ? partSum(rParts.shop) : overview ? Number(overview.directShopPaidMinor || 0) : 0;
        const creditMinor = rParts ? partSum(rParts.credit) : overview ? Number(overview.customerCreditAllocatedMinor || 0) : 0;
        const commissionMinor = summaryCommissionMinor(dayEntry, r.userId);
        const grossMinor = rParts
          ? partSum(rParts.collect)
          : Number.isSafeInteger(dayEntry?.preview?.grossMinor)
            ? Number(dayEntry.preview.grossMinor)
            : pendingMinor;
        // Balance to pay = cash still with the rider − commission.
        const balanceMinor = Math.max(0, grossMinor - commissionMinor);
        // Only bills inside the selected date range count here.
        const billCount = rBills.length || pending.filter((o) => dateInBatchRange(o.businessDate)).length;
        const outCount = outFor(r.userId).length;
        if (!billCount && !totalMinor && !grossMinor && !outCount && !selected) {
          hiddenRiders.push(r.fullName || 'Delivery Boy');
          continue;
        }
        sumRow.bills += billCount;
        sumRow.out += outCount;
        sumRow.total += totalMinor;
        sumRow.shop += shopPaidMinor;
        sumRow.credit += creditMinor;
        sumRow.commission += commissionMinor;
        sumRow.balance += balanceMinor;
        sumRow.dec = dec;
        sumRow.cc = cc;
        sumRow.count += 1;
        const tr = document.createElement('tr');
        tr.className = 'cash-summary-row';
        if (selected) tr.classList.add('is-selected');
        if (expanded) tr.classList.add('is-expanded');
        tr.innerHTML = `
          <td><button type="button" class="boy-name"></button></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="num"></td>
          <td class="chev"><span class="cash-chevron" aria-hidden="true">▾</span></td>`;
        tr.querySelector('.boy-name').textContent = r.fullName || 'Delivery Boy';
        tr.children[1].textContent = String(billCount);
        if (outCount) tr.children[2].append(element('span', 'cash-out-pill', `🛵 ${outCount}`));
        else tr.children[2].textContent = '—';
        tr.children[3].textContent = moneyLabel(totalMinor, dec, cc);
        tr.children[4].textContent = moneyLabel(shopPaidMinor, dec, cc);
        tr.children[5].textContent = moneyLabel(creditMinor, dec, cc);
        tr.children[6].textContent = moneyLabel(commissionMinor, dec, cc);
        tr.children[7].textContent = moneyLabel(balanceMinor, dec, cc);
        if (balanceMinor > 0) tr.children[7].classList.add('cash-due');
        tr.addEventListener('click', (e) => {
          e.preventDefault();
          if (expandedBoyId === r.userId && selectedRiderId === r.userId) {
            expandedBoyId = null;
            showRiders();
            return;
          }
          expandedBoyId = r.userId;
          if (selectedRiderId !== r.userId) selectRider(r.userId);
          else showRiders();
        });
        body.append(tr);
        if (expanded) {
          const detail = document.createElement('tr');
          detail.className = 'cash-detail-row';
          const td = document.createElement('td');
          td.colSpan = 9;
          td.append(renderBillDetails(r.userId));
          detail.append(td);
          body.append(detail);
        }
      }
      if (sumRow.count) {
        const tr = document.createElement('tr');
        tr.className = 'cash-summary-total';
        const m = (v) => moneyLabel(v, sumRow.dec, sumRow.cc);
        const cells = [`Total · ${sumRow.count} rider${sumRow.count === 1 ? '' : 's'}`, String(sumRow.bills), sumRow.out ? `🛵 ${sumRow.out}` : '—', m(sumRow.total), m(sumRow.shop), m(sumRow.credit), m(sumRow.commission), m(sumRow.balance), ''];
        cells.forEach((c, i) => tr.append(element('td', i > 0 && i < 8 ? 'num' : '', c)));
        body.append(tr);
      } else {
        const empty = document.createElement('tr');
        empty.innerHTML = '<td colspan="9" class="cash-empty-cell">No delivery bills in this date range.</td>';
        body.append(empty);
      }
      const note = $('cash-hidden-riders');
      if (note) {
        const msgs = [];
        if (hiddenRiders.length) msgs.push(`Riders with no bills in this range (${hiddenRiders.join(', ')}) are hidden.`);
        if (sumRow.out) msgs.push('🛵 Pending delivery = orders still out with the rider, not counted until marked Delivered.');
        note.hidden = !msgs.length;
        note.textContent = msgs.join(' ');
      }
    }
  }

  const select = $('collect-rider');
  if (select) {
    const previous = select.value;
    select.replaceChildren();
    select.append(new Option('Select delivery boy…', ''));
    for (const r of riders) {
      select.append(
        new Option(
          `${r.fullName || 'Delivery Boy'}${r.isActive === false ? ' (inactive)' : ''}`,
          r.userId
        )
      );
    }
    select.value = selectedRiderId || previous || '';
    if (selectedRiderId) select.value = selectedRiderId;
  }

  syncHistoryRiderOptions();
}
// Invoice details are display-only; commission on a daily target is never
// allocated to individual orders without an explicit allocation in accounting.
function displayDetail(value, prefix = '') {
  const clean = String(value ?? '').trim();
  return clean ? prefix + clean : '—';
}
function invoiceDetails(inv, currencyCode, currencyDecimals, historical = false) {
  const card = element('div', 'cash-bill-meta');
  const fields = [
    ['Customer',displayDetail(inv.customerName)],
    ['Block / Location',displayDetail(inv.blockNumber, 'Block ')],
    ['Delivery charge',Number.isSafeInteger(inv.deliveryChargeMinor)
      ? money(inv.deliveryChargeMinor,currencyDecimals,currencyCode) : '—'],
    ['Commission',Number.isSafeInteger(inv.commissionMinor)
      ? (inv.commissionMinor > 0 ? money(inv.commissionMinor,currencyDecimals,currencyCode) : '—')
      : (historical ? 'See settlement total' : 'Calculated at settlement')],
  ];
  for (const [label,value] of fields) {
    const field=element('span','cash-bill-field');
    field.append(element('small','',label),element('span','',value));
    card.append(field);
  }
  return card;
}
function showPending(items) {
  const host = $('pending'); host.replaceChildren();
  if (selectedRiderId === null) {
    host.append(element('p', 'cash-empty', 'Select a delivery boy from the rider list to review their cash and confirm handover.'));
    return;
  }
  if (!items.length) {
    host.append(element('p', 'cash-empty', 'No delivered, unpaid rider cash awaiting handover for this delivery boy.'));
    return;
  }
  for (const o of items) {
    const card = element('article', 'cash-invoice');
    const top = element('div', 'cash-invoice-head');
    const id = element('div');
    id.append(element('strong', 'cash-invoice-id', o.orderNumber),
      element('span', 'cash-ref', `Ref: ${o.orderId}`));
    top.append(id, element('span', 'cash-mini-tag', 'DELIVERED'));
    const body = element('div', 'cash-invoice-details');
    body.append(element('span', 'cash-driver', o.driverName),
      element('strong', 'cash-money', money(o.amountCents, o.currencyDecimals, o.currencyCode)));
    if (o.split) {
      // Rider multiple payment: only this cash part is with the rider.
      body.append(element('span', 'cash-split-note',
        `Cash part of ${money(o.orderTotalCents, o.currencyDecimals, o.currencyCode)} · multiple payment`));
    }
    const btn = element('button', 'btn primary cash-confirm', 'Confirm cash received');
    btn.type = 'button';
    btn.addEventListener('click', () => void confirmItem(o, btn));
    card.append(top, body, invoiceDetails(o,o.currencyCode,o.currencyDecimals), btn);
    host.append(card);
  }
}
function showHistory(items) {
  const host = $('history'); host.replaceChildren();
  if (selectedRiderId === null) {
    host.append(element('p', 'cash-empty', 'Select a rider to view their confirmed handover history.'));
    return;
  }
  if (!items.length) {
    host.append(element('p', 'cash-empty', 'No confirmed handovers in the recent history for this rider.'));
    return;
  }
  for (const o of items) {
    const row = element('div', 'cash-history-item');
    const left = element('div');
    left.append(element('strong', '', `${o.orderNumber} · ${o.driverName}`),
      element('span', 'cash-ref', new Date(o.confirmedAt).toLocaleString()));
    row.append(left, element('span', 'cash-history-amount',
      money(o.amountCents, o.currencyDecimals, o.currencyCode)));
    row.append(invoiceDetails(o,o.currencyCode,o.currencyDecimals,true));
    host.append(row);
  }
}
function render() {
  const riders = getRiders();
  if (selectedRiderId && !riders.some(r => r.userId === selectedRiderId)) selectedRiderId = null;
  showRiders();
  const rider = riders.find(r => r.userId === selectedRiderId);
  const pending = rider ? pendingFor(selectedRiderId) : snapshot.pending;
  const history = rider ? historyFor(selectedRiderId) : snapshot.history;
  $('selected-rider-name').textContent = rider?.fullName || 'All riders overview';
  $('selected-rider-hint').textContent = rider
    ? 'Only this rider’s deliveries and confirmed cash handovers are shown.'
    : 'Choose a rider to review invoices and confirm cash handover.';
  // Keep compatibility node updated but never surface it in the page layout.
  if ($('selected-status')) {
    $('selected-status').textContent = rider
      ? (rider.isActive ? 'Active rider' : 'Inactive rider')
      : '';
  }
  $('pending-context').textContent = rider
    ? 'Delivered, eligible invoices held by this rider.'
    : 'Rider selection required before cashier confirmation.';
  $('pending-count').textContent = String(pending.length);
  $('settled-count').textContent = String(history.length);
  $('pending-amount').textContent = totals(pending);
  showPending(pending);
  showHistory(history);
}
async function confirmItem(o, button) {
  if (!selectedRiderId || selectedRiderId !== o.driverUserId) {
    notice('Select the correct rider before confirming a cash handover.', 'bad'); return;
  }
  const display = money(o.amountCents, o.currencyDecimals, o.currencyCode);
  if (!confirm(`Confirm you physically received ${display} from ${o.driverName} for invoice ${o.orderNumber}?\n\nThis posts the full amount as shop cash. No commission will be deducted.`)) return;
  const submissionId = submissions.get(o.orderId) || `handover_${crypto.randomUUID().replaceAll('-', '')}`;
  submissions.set(o.orderId, submissionId);
  button.disabled = true;
  const body = { submissionId, expectedReportVersion: o.reportVersion,
    driverUserId: o.driverUserId, amountCents: o.amountCents, currencyCode: o.currencyCode };
  try {
    const result = await api(`/v1/delivery-cash-handovers/${encodeURIComponent(o.orderId)}/confirm`, 'POST', body);
    if (!result.ok) {
      notice(`${result.json.code || 'ERROR'}: ${result.json.error || 'Could not confirm cash'}`, 'bad');
      button.disabled = false; return;
    }
    submissions.delete(o.orderId);
    notice(`Confirmed: ${o.driverName} · ${o.orderNumber} · ${display}.`, 'good');
    await refresh(false);
  } catch {
    notice('Network error: payment may have posted. Retry the same invoice after connection returns; the original submission ID is retained.', 'bad');
    button.disabled = false;
  }
}
/** The rider app gets its figures from this POS: say so when that sync is failing. */
function renderRiderSyncBanner(health) {
  const box = $('rider-sync-banner');
  if (!box) return;
  const since = health?.failingSince ? new Date(health.failingSince).getTime() : NaN;
  const offline = Boolean(health?.configured) && Number.isFinite(since) && Date.now() - since > 45000;
  box.hidden = !offline;
  if (!offline) return;
  const last = health.lastOkAt ? new Date(health.lastOkAt) : null;
  box.textContent = `Rider app not updating${last ? ` since ${last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''} (no internet / cloud sync failing). Riders' phones may show old balances; the figures on this page are correct.`;
}

async function refresh(showMessage = true) {
  if (refreshBusy) return;
  refreshBusy = true; $('refresh').disabled = true;
  const refreshBtn = $('refresh');
  if (showMessage && refreshBtn) refreshBtn.textContent = '↻ Refreshing…';
  let refreshedOk = false;
  try {
    const [result, outRes, ridersRes] = await Promise.all([
      api('/v1/delivery-cash-handovers'),
      api('/v1/delivery-riders/out-for-delivery'),
      api('/v1/delivery-riders'),
    ]);
    renderRiderSyncBanner(ridersRes.ok ? ridersRes.json?.riderApp : null);
    outOrders = outRes.ok && Array.isArray(outRes.json?.orders) ? outRes.json.orders : [];
    if (result.status === 401) { location.replace('/monitor.html'); return; }
    if (!result.ok) { notice(result.json.error || 'Cash handover access denied.', 'bad'); return; }
    if (!Array.isArray(result.json.pending) || !Array.isArray(result.json.history)) {
      notice('Unexpected settlement response. No changes were made.', 'bad'); return;
    }
    snapshot = {
      riders: Array.isArray(result.json.riders) ? result.json.riders : [],
      pending: result.json.pending,
      history: result.json.history,
      deliveredBusinessDates: Array.isArray(result.json.deliveredBusinessDates)
        ? result.json.deliveredBusinessDates
        : [],
      settlementDates: Array.isArray(result.json.settlementDates)
        ? result.json.settlementDates
        : [],
    };
    render();
    if (isCommissionAdmin) {
      renderRiderDates();
      syncHistoryRiderOptions();
      syncHistoryRangeFromBusinessDates();
      await Promise.all([loadBatch(), loadRiderDaySummaries(), loadPaymentHistory()]);
    }
    refreshedOk = true;
    if (showMessage) {
      const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      notice(`Refreshed at ${at}. Select a rider to settle.`, 'good');
    }
  } catch { notice('Cannot load rider cash. Check local server connection.', 'bad'); }
  finally {
    refreshBusy = false; $('refresh').disabled = false;
    if (showMessage && refreshBtn) {
      refreshBtn.textContent = refreshedOk ? '✓ Updated' : '↻ Refresh';
      if (refreshedOk) setTimeout(() => { refreshBtn.textContent = '↻ Refresh'; }, 2000);
    }
  }
}

function summaryCommissionMinor(entry, riderUserId) {
  const preview = entry?.preview
    || (selectedRiderId === riderUserId ? batchSnapshot?.preview : null);
  if (!preview) return 0;
  if (preview.accrual && !preview.accrual.paid && Number.isSafeInteger(preview.accrual.amountMinor)) {
    return Math.max(0, Number(preview.accrual.amountMinor));
  }
  const closing = entry?.closing
    || (selectedRiderId === riderUserId ? batchClosing : null);
  const deductible = batchClosingDeductible(closing);
  if (closing?.canAccrue && Number.isSafeInteger(deductible) && deductible > 0) {
    return deductible;
  }
  return 0;
}

function eachDateInclusive(from, to, limit = 62) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return [];
  const start = from <= to ? from : to;
  const end = from <= to ? to : from;
  const out = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor <= last && out.length < limit) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function summaryDatesInRange() {
  const from = batchDateFrom() || batchDateTo();
  const to = batchDateTo();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return [];
  const dateSet = new Set();
  const consider = (date) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return;
    if (from && date < from) return;
    if (to && date > to) return;
    dateSet.add(date);
  };
  for (const date of snapshot.deliveredBusinessDates || []) consider(date);
  for (const date of snapshot.settlementDates || []) consider(date);
  for (const order of snapshot.pending || []) consider(order.businessDate);
  // Always include the selected endpoints so an empty shift/day still loads cleanly.
  consider(from);
  consider(to);
  // If the range is short and activity dates are sparse, still walk the calendar
  // so in-range delivery days are not skipped when snapshot lists lag.
  if (dateSet.size <= 1) {
    for (const date of eachDateInclusive(from || to, to, 14)) consider(date);
  }
  return [...dateSet].sort();
}

function emptyRiderOverview(currencyCode = 'BHD', currencyDecimals = 3) {
  return {
    totalDeliveredBills: 0,
    totalDeliveredMinor: 0,
    directShopPaidMinor: 0,
    customerCreditAllocatedMinor: 0,
    cashWithRiderMinor: 0,
    settledBillCount: 0,
    bills: [],
    currencyCode,
    currencyDecimals,
  };
}

function mergeRiderDayPreviews(previews) {
  const usable = previews.filter(Boolean);
  if (!usable.length) return null;
  const first = usable[0];
  const overview = emptyRiderOverview(
    first.currencyCode || first.overview?.currencyCode || 'BHD',
    first.currencyDecimals ?? first.overview?.currencyDecimals ?? 3
  );
  let grossMinor = 0;
  let invoiceCount = 0;
  let accrualAmount = 0;
  let accrualPaid = true;
  let hasAccrual = false;
  const bills = [];
  const pendingOrders = [];
  const seenBills = new Set();
  for (const preview of usable) {
    const ov = preview.overview || emptyRiderOverview();
    overview.totalDeliveredBills += Number(ov.totalDeliveredBills || 0);
    overview.totalDeliveredMinor += Number(ov.totalDeliveredMinor || 0);
    overview.directShopPaidMinor += Number(ov.directShopPaidMinor || 0);
    overview.customerCreditAllocatedMinor += Number(ov.customerCreditAllocatedMinor || 0);
    overview.cashWithRiderMinor += Number(ov.cashWithRiderMinor || 0);
    overview.settledBillCount += Number(ov.settledBillCount || 0);
    if (ov.currencyCode) overview.currencyCode = ov.currencyCode;
    if (Number.isInteger(ov.currencyDecimals)) overview.currencyDecimals = ov.currencyDecimals;
    grossMinor += Number(preview.grossMinor || 0);
    invoiceCount += Number(preview.invoiceCount || 0);
    if (preview.accrual) {
      hasAccrual = true;
      accrualAmount += Number(preview.accrual.amountMinor || 0);
      if (!preview.accrual.paid) accrualPaid = false;
    }
    const dayBills =
      (Array.isArray(preview.bills) && preview.bills) ||
      (Array.isArray(ov.bills) && ov.bills) ||
      [];
    for (const bill of dayBills) {
      const key = bill.orderId || `${bill.orderNumber}:${bill.businessDate || preview.businessDate}`;
      if (seenBills.has(key)) continue;
      seenBills.add(key);
      bills.push({
        ...bill,
        businessDate: bill.businessDate || preview.businessDate || '',
      });
    }
    for (const order of preview.orders || []) {
      pendingOrders.push({
        ...order,
        businessDate: order.businessDate || preview.businessDate || '',
      });
    }
  }
  bills.sort((a, b) => {
    const dateCmp = String(a.businessDate || '').localeCompare(String(b.businessDate || ''));
    if (dateCmp) return dateCmp;
    return String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''));
  });
  overview.bills = bills;
  return {
    riderUserId: first.riderUserId,
    businessDate: `${batchDateFrom() || batchDateTo()}…${batchDateTo()}`,
    currencyCode: overview.currencyCode,
    currencyDecimals: overview.currencyDecimals,
    overview,
    bills,
    invoiceCount,
    grossMinor,
    orders: pendingOrders,
    accrual: hasAccrual
      ? { amountMinor: accrualAmount, paid: accrualPaid }
      : null,
    snapshotHash: first.snapshotHash || '',
  };
}

async function fetchRiderDayPreview(riderUserId, date) {
  const result = await batchRequest(
    `${BATCH_API}?riderUserId=${encodeURIComponent(riderUserId)}&businessDate=${encodeURIComponent(date)}`
  );
  let closing = null;
  if (result?.preview) {
    try {
      closing = await batchRequest(
        `/v1/delivery-commissions/${encodeURIComponent(riderUserId)}/closing-preview?businessDate=${encodeURIComponent(date)}`
      );
    } catch (error) {
      closing = { error: error.message };
    }
  }
  return { preview: result.preview || null, closing };
}

async function loadRiderDaySummaries() {
  if (!isCommissionAdmin) {
    riderDaySummaries = new Map();
    return;
  }
  const dates = summaryDatesInRange();
  if (!dates.length) {
    riderDaySummaries = new Map();
    showRiders();
    return;
  }
  const epoch = ++summaryLoadEpoch;
  const riders = getRiders();
  const rows = await Promise.all(
    riders.map(async (r) => {
      try {
        const dayRows = await Promise.all(
          dates.map(async (date) => {
            try {
              return await fetchRiderDayPreview(r.userId, date);
            } catch {
              return null;
            }
          })
        );
        const merged = mergeRiderDayPreviews(dayRows.map((row) => row?.preview).filter(Boolean));
        if (!merged) return [r.userId, null];
        // Prefer unpaid accrued/estimated commission from any day in range.
        const closing =
          dayRows.find((row) => {
            const amount = Number(row?.closing?.estimatedCommissionMinor || 0);
            return row?.closing?.canAccrue && amount > 0;
          })?.closing || dayRows.find((row) => row?.closing)?.closing || null;
        return [r.userId, { preview: merged, closing }];
      } catch {
        return [r.userId, null];
      }
    })
  );
  if (epoch !== summaryLoadEpoch) return;
  riderDaySummaries = new Map(rows);
  showRiders();
}
$('refresh').addEventListener('click', () => void refresh());
$('rider-search').addEventListener('input', () => showRiders());
void (async () => {
  try {
    const auth = await api('/v1/session/me');
    if (auth.status === 401 || !auth.json.authenticated) { location.replace('/monitor.html'); return; }
    if (!['admin', 'cashier'].includes(auth.json.role) ||
        !auth.json.permissions?.includes('sales.payment.receive')) {
      notice('Only authorized Admin/Cashier users can view and confirm cash handovers.', 'bad'); return;
    }
    isCommissionAdmin = auth.json.role === 'admin' && Boolean(auth.json.staff) &&
      auth.json.permissions.includes('staff.manage');
    $('batch-panel').hidden = !isCommissionAdmin;
    $('batch-history-panel').hidden = !isCommissionAdmin;
    $('shift-panel').hidden = !isCommissionAdmin;
    if (isCommissionAdmin) {
      batchDayDefault();
      await loadTenderBanks();
      await loadShiftStatus();
    }
    await loadShopName();
    await refresh();
  } catch { notice('Could not verify your session.', 'bad'); }
})();


/* P2-E3C5: the existing Rider Cash page is the SINGLE collection entry point.
 * The previously separate net-settlement service remains the only authority for
 * gross invoice cash, approved commission, net shop cash and journal posting.
 * This script does NOT manufacture accounting entries or calculate expense.
 */
let isCommissionAdmin = false;
let batchSnapshot = null;
/** Settlement rows for Payment history (may be range-filtered). */
let paymentHistoryRows = [];
let paymentHistoryLoadEpoch = 0;
/** Per-rider day quotes for Delivery Boy Summary (userId -> { preview, closing }). */
let riderDaySummaries = new Map();
let summaryLoadEpoch = 0;
let batchClosing = null;
let batchLoadEpoch = 0;
let batchConfirmBusy = false;
let batchRetryBody = null;
let batchTenderDraft = null;
/** When set, New Collection form is editing an existing settlement tender. */
let tenderCorrection = null;
let tenderBanks = [];
const correctionRetries = new Map();
const BATCH_API = '/v1/delivery-rider-settlements';

function todayIsoDate() {
  const local = new Date();
  return [local.getFullYear(), String(local.getMonth()+1).padStart(2,'0'),
    String(local.getDate()).padStart(2,'0')].join('-');
}

let businessDateRangeTouched = false;

function applyBusinessDateRange(day, { force = false } = {}) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  if (businessDateRangeTouched && !force) return false;
  if ($('batch-day-from')) $('batch-day-from').value = day;
  if ($('batch-day')) $('batch-day').value = day;
  syncHistoryRangeFromBusinessDates();
  return true;
}

function batchDayDefault() {
  // Prefer the open POS shift date; fall back to today until shift status loads.
  const today = todayIsoDate();
  applyBusinessDateRange(today, { force: true });
  businessDateRangeTouched = false;
}

function syncHistoryRangeFromBusinessDates() {
  const from = batchDateFrom() || todayIsoDate();
  const to = batchDateTo() || todayIsoDate();
  if ($('history-day-from') && !$('history-day-from').value) $('history-day-from').value = from;
  if ($('history-day-to') && !$('history-day-to').value) $('history-day-to').value = to;
  if ($('history-day-from') && $('history-day-to') && !$('history-day-from').dataset.touched) {
    $('history-day-from').value = from;
    $('history-day-to').value = to;
  }
}

function historyDateFrom() {
  return String($('history-day-from')?.value || batchDateFrom() || '').trim();
}

function historyDateTo() {
  return String($('history-day-to')?.value || batchDateTo() || '').trim();
}

function syncHistoryRiderOptions() {
  const select = $('history-rider');
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  select.append(new Option('All riders', ''));
  for (const r of getRiders()) {
    select.append(
      new Option(
        `${r.fullName || 'Delivery Boy'}${r.isActive === false ? ' (inactive)' : ''}`,
        r.userId
      )
    );
  }
  if (previous && [...select.options].some((o) => o.value === previous)) {
    select.value = previous;
  } else if (selectedRiderId) {
    select.value = selectedRiderId;
  }
}

function paymentHistoryRiderId() {
  return String($('history-rider')?.value || '').trim();
}

function renderPaymentHistoryCard(entry) {
  const riderName =
    getRiders().find((r) => r.userId === entry.riderUserId)?.fullName ||
    'Delivery Boy';
  const tender = entry.tender || {
    cashMinor: entry.shopCashMinor,
    bankMinor: 0,
    bankAccountId: null,
    version: 0,
    note: '',
  };
  const dec = entry.currencyDecimals;
  const cc = entry.currencyCode;
  const historyBills = Array.isArray(entry.orders)
    ? entry.orders.map((inv) =>
        mapPaymentBill(inv, {
          businessDate: entry.businessDate || '',
          currencyCode: cc || 'BHD',
          currencyDecimals: dec ?? 3,
          settled: true,
        })
      )
    : [];
  const shopPaidMinor = Number.isSafeInteger(entry.directShopPaidMinor)
    ? Number(entry.directShopPaidMinor)
    : historyBills.reduce((s, b) => s + Number(b.shopPaidMinor || 0), 0);
  const creditMinor = Number.isSafeInteger(entry.customerCreditAllocatedMinor)
    ? Number(entry.customerCreditAllocatedMinor)
    : historyBills.reduce((s, b) => s + Number(b.creditMinor || 0), 0);
  const card = element('article', 'cash-collection-card');
  const head = element('div', 'cash-collection-card-head');
  head.append(
    element('strong', '', `${riderName} · ${entry.businessDate}`),
    element(
      'time',
      '',
      `${entry.invoiceCount} bill${entry.invoiceCount === 1 ? '' : 's'} · Settled${
        entry.confirmedAt ? ` · ${new Date(entry.confirmedAt).toLocaleString()}` : ''
      }`
    )
  );
  card.append(head);
  const metrics = element('div', 'cash-collection-metrics cash-collection-metrics--history');
  const cells = [
    [
      'Cash settled',
      moneyLabel(entry.grossMinor, dec, cc),
      Number(entry.commissionMinor) > 0
        ? `Comm. ${moneyLabel(entry.commissionMinor, dec, cc)}`
        : '',
    ],
    ['Shop Paid', moneyLabel(shopPaidMinor, dec, cc), ''],
    ['Credit', moneyLabel(creditMinor, dec, cc), ''],
    ['Cash tender', moneyLabel(tender.cashMinor, dec, cc), ''],
    [
      'Bank',
      moneyLabel(tender.bankMinor, dec, cc),
      tender.note || '',
    ],
    ['Net received', moneyLabel(entry.shopCashMinor, dec, cc), 'Settled'],
  ];
  for (const [label, value, note] of cells) {
    const cell = element('div', 'cash-metric');
    cell.append(element('span', '', label), element('strong', '', value));
    if (note) cell.append(element('small', '', note));
    metrics.append(cell);
  }
  card.append(metrics);
  const breakdown = element('details', 'cash-history-breakdown');
  breakdown.append(element('summary', '', `View ${entry.invoiceCount} settled bill details`));
  breakdown.append(
    element(
      'p',
      'cash-bill-footnote',
      entry.commissionAllocationNote ||
        'Commission is recorded at settlement level; no invoice split is assumed.'
    )
  );
  if (historyBills.length) {
    const sectionsHost = element('div', 'cash-bill-groups-inner');
    appendPaymentSections(sectionsHost, historyBills, dec ?? 3, cc || 'BHD');
    breakdown.append(sectionsHost);
  } else if (!Array.isArray(entry.orders)) {
    breakdown.append(
      element('p', 'cash-bill-footnote', 'Invoice details unavailable for this older history record.')
    );
  } else {
    breakdown.append(element('p', 'cash-bill-footnote', 'No invoice lines on this settlement.'));
  }
  card.append(breakdown);
  if (isCommissionAdmin) {
    const editBtn = element('button', 'btn ghost', 'Edit payment');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => editCollectionPayment(entry, tender));
    card.append(editBtn);
  }
  return card;
}

function renderPaymentHistory() {
  const host = $('batch-history');
  if (!host) return;
  host.replaceChildren();
  const riderId = paymentHistoryRiderId();
  // Only what was loaded for the chosen range (never the whole history).
  const items = paymentHistoryRows.filter((entry) => !riderId || entry.riderUserId === riderId);
  if ($('collections-count')) $('collections-count').textContent = String(items.length);
  if (!items.length) {
    host.append(
      element(
        'p',
        'cash-empty',
        riderId
          ? 'No payment history for this rider in the selected range.'
          : 'No payment history in the selected range.'
      )
    );
    return;
  }
  for (const entry of items) host.append(renderPaymentHistoryCard(entry));
}

async function loadPaymentHistory() {
  if (!isCommissionAdmin) {
    paymentHistoryRows = [];
    renderPaymentHistory();
    return;
  }
  syncHistoryRangeFromBusinessDates();
  let from = historyDateFrom();
  let to = historyDateTo();
  if (from && to && from > to) {
    const swap = from;
    from = to;
    to = swap;
    if ($('history-day-from')) $('history-day-from').value = from;
    if ($('history-day-to')) $('history-day-to').value = to;
  }
  const epoch = ++paymentHistoryLoadEpoch;
  const riderId = paymentHistoryRiderId();
  const params = new URLSearchParams();
  if (from) params.set('dateFrom', from);
  if (to) params.set('dateTo', to);
  // Include invoice details for the focused rider when one is chosen.
  if (riderId) params.set('riderUserId', riderId);
  try {
    const result = await batchRequest(`${BATCH_API}?${params.toString()}`);
    if (epoch !== paymentHistoryLoadEpoch) return;
    paymentHistoryRows = Array.isArray(result.history) ? result.history : [];
    renderPaymentHistory();
  } catch (error) {
    if (epoch !== paymentHistoryLoadEpoch) return;
    paymentHistoryRows = [];
    const host = $('batch-history');
    if (host) {
      host.replaceChildren();
      host.append(element('p', 'cash-empty', error.message || 'Could not load payment history.'));
    }
    if ($('collections-count')) $('collections-count').textContent = '0';
  }
}

function focusPaymentHistory() {
  // Opens on the page's selected range (the active shift date by default).
  for (const id of ['history-day-from', 'history-day-to']) {
    if ($(id)) delete $(id).dataset.touched;
  }
  syncHistoryRangeFromBusinessDates();
  if ($('payment-history-panel')) $('payment-history-panel').hidden = false;
  if (selectedRiderId && $('history-rider')) $('history-rider').value = selectedRiderId;
  const panel = $('payment-history-panel');
  panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  void loadPaymentHistory();
}

function batchDateFrom() {
  return String($('batch-day-from')?.value || '').trim();
}

function batchDateTo() {
  return String($('batch-day')?.value || '').trim();
}

function syncBatchDateRange(preferredDay = '') {
  const fromEl = $('batch-day-from');
  const toEl = $('batch-day');
  if (!fromEl || !toEl) return;
  let from = batchDateFrom();
  let to = batchDateTo();
  const pick = String(preferredDay || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(pick)) {
    if (!from || pick < from) from = pick;
    if (!to || pick > to) to = pick;
    to = pick;
  }
  if (from && to && from > to) {
    if (pick === from) to = from;
    else from = to;
  }
  if (!from && to) from = to;
  if (!to && from) to = from;
  fromEl.value = from;
  toEl.value = to;
}

function dateInBatchRange(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
  const from = batchDateFrom();
  const to = batchDateTo();
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}
function riderPendingDays(riderId) {
  const grouped = new Map();
  for (const order of snapshot.pending) {
    if (order.driverUserId !== riderId || !/^\d{4}-\d{2}-\d{2}$/.test(order.businessDate || '')) continue;
    const date = order.businessDate;
    grouped.set(date, (grouped.get(date)||0)+1);
  }
  return [...grouped].sort(([a],[b])=>a.localeCompare(b));
}
function renderRiderDates() {
  const host=$('batch-pending-days'); if (!host) return;
  host.replaceChildren();
  if (!selectedRiderId) { host.hidden = true; return; }
  const days=riderPendingDays(selectedRiderId);
  const visible = days.filter(([date]) => dateInBatchRange(date));
  host.hidden = visible.length === 0;
  for (const [date,count] of visible) {
    const b=element('button','cash-day-chip',`${date} · ${count}`);
    b.type='button';b.setAttribute('aria-pressed',String(date===$('batch-day').value));
    b.addEventListener('click',()=>{
      businessDateRangeTouched = true;
      syncBatchDateRange(date);
      resetBatchDecision();
      renderRiderDates();
      void Promise.all([loadBatch(), loadRiderDaySummaries()]);
    });
    host.append(b);
  }
}
function selectPendingDayForRider(){
  const days=riderPendingDays(selectedRiderId);
  if (days.length) {
    // Keep the open shift/range unless the rider has pending cash outside it.
    const inRange = days.filter(([date]) => dateInBatchRange(date));
    const pick = (inRange[0] || days[0])[0];
    if (!dateInBatchRange(pick)) businessDateRangeTouched = true;
    syncBatchDateRange(pick);
  }
  renderRiderDates();
}
let activeShift=null;
async function loadShiftStatus(){
  if (!isCommissionAdmin) return;
  const el=$('shift-state');if(!el)return;
  try {
    const r=await batchRequest('/v1/business-shift');
    activeShift=r.active || null;
    const suggested=r.suggestedBusinessDate || $('batch-day').value;
    if(activeShift){
      el.textContent=`Open POS shift: ${activeShift.businessDate} · Last token ${activeShift.lastTokenNumber}. Closing does NOT settle cash.`;
      $('shift-close').disabled=false; $('shift-open').disabled=true;
      // Suggest the shop-local calendar date for a new shift, never change rider collection date.
      $('shift-next-date').value=suggested;
      // Delivery boy summary/bills follow the open shift until the user picks another range.
      applyBusinessDateRange(activeShift.businessDate);
    } else {
      el.textContent='No open POS shift. Admin can open a shift for new Sales orders. Previous rider collections remain accessible.';
      $('shift-close').disabled=true; $('shift-open').disabled=false;
      $('shift-next-date').value=suggested;
    }
  } catch(e) {
    activeShift=null; el.textContent=`Unable to load POS shift: ${e.message}`;
    $('shift-close').disabled=true; $('shift-open').disabled=true;
  }
}
async function changeShift(action){
  if(!isCommissionAdmin)return;
  const close=action==='close';
  if(close&&!activeShift)return;
  const day=$('shift-next-date').value;
  if(!close&&!/^\d{4}-\d{2}-\d{2}$/.test(day))return;
  const warning=close
    ? `Close POS shift ${activeShift.businessDate}? Existing shift's orders may no longer be editable. This does NOT collect Rider cash, create commission or reconcile accounts.`
    : `Open new POS shift for ${day}? New bills will be recorded with THIS business date. Rider collections for older dates stay available.`;
  if(!confirm(warning))return;
  const b=$(`shift-${action}`);b.disabled=true;
  try {
    await batchRequest(`/v1/business-shift/${action}`,'POST',close?{shiftId:activeShift.shiftId,confirm:true}:{businessDate:day});
    $('shift-feedback').textContent=`POS shift ${action} successful. Rider collection date was not changed.`;
    await loadShiftStatus();
  }catch(e){ $('shift-feedback').textContent=`Shift ${action} failed: ${e.message}`;await loadShiftStatus(); }
}
function batchNotice(message, kind = '') {
  const box = $('batch-note');
  if (!box) return;
  const text = String(message || '').trim();
  // Keep the form quiet — only surface errors/warnings and success confirms.
  const show = Boolean(text) && (kind === 'bad' || kind === 'caution' || kind === 'good');
  box.hidden = !show;
  box.className = `cash-subnotice${kind ? ` ${kind}` : ''}`;
  box.textContent = show ? text : '';
}
async function batchRequest(path, method = 'GET', payload) {
  const res = await fetch(path, {method, credentials:'same-origin',
    headers:{Accept:'application/json', ...(payload ? {'Content-Type':'application/json'} : {})},
    ...(payload ? {body:JSON.stringify(payload)} : {})});
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(Error(`${body.code || res.status}: ${body.error || 'Request failed'}`),
    {status:res.status});
  return body;
}
function setBatchText(id, value) {
  const el = $(id);
  if (!el) return;
  const text = String(value);
  if ('value' in el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) {
    el.value = text;
  } else {
    el.textContent = text;
  }
}
function batchMoney(n, p = batchSnapshot?.preview) {
  if (n == null || !p || !p.currencyCode) return '—';
  return moneyLabel(n, p.currencyDecimals, p.currencyCode);
}
function minorInputValue(n,p) {
  const decimals=Number(p?.currencyDecimals??3);
  return Number.isSafeInteger(n)?(n/10**decimals).toFixed(decimals):'';
}
function parseMinorInput(text,p) {
  const d=Number(p?.currencyDecimals??3);
  const raw=String(text??'').trim();
  // "1", ".2", "2." read; a comma is not read (no guessing).
  if(!/^(?:\d+\.?\d*|\.\d+)$/.test(raw))return null;
  const parts=raw.split('.');
  if((parts[1]||'').length>d)return null;
  const major=Number(parts[0]||'0'),fraction=Number((parts[1]||'').padEnd(d,'0')||'0');
  const minor=major*10**d+fraction;
  return Number.isSafeInteger(minor)&&minor>=0?minor:null;
}
function banksOptions(host, selected) {
  host.replaceChildren(new Option('Select Operational account',''));
  for(const a of tenderBanks)host.append(new Option(`${a.displayName} · ${a.bankName}`,a.accountId));
  host.value=selected||'';
}
async function loadTenderBanks() {
  try {
    const data=await batchRequest('/v1/bank-accounts');
    tenderBanks=(data.accounts||[]).filter(a=>a.isActive&&a.accountType==='OPERATIONAL');
  }catch{tenderBanks=[];}
  banksOptions($('batch-tender-bank-account'),batchTenderDraft?.bankAccountId);
}
function draftTender(p,net) {
  if(!p||!Number.isSafeInteger(net)||net<0)return null;
  if(!batchTenderDraft || batchTenderDraft.key!==`${p.riderUserId}:${p.businessDate}:${p.snapshotHash}`) {
    batchTenderDraft={key:`${p.riderUserId}:${p.businessDate}:${p.snapshotHash}`,
      cashMinor:net,bankMinor:0,bankAccountId:'',note:''};
  }
  // Commission toggle can change the net amount. Preserve bank allocation up to net.
  if(batchTenderDraft.bankMinor>net){batchTenderDraft.bankMinor=0;batchTenderDraft.bankAccountId='';}
  batchTenderDraft.cashMinor=net-batchTenderDraft.bankMinor;
  return batchTenderDraft;
}
function tenderMatchesForm(d,p,net) {
  return Boolean(d && d.cashMinor+d.bankMinor===net &&
    parseMinorInput($('batch-tender-cash').value,p)===d.cashMinor &&
    parseMinorInput($('batch-tender-bank').value,p)===d.bankMinor &&
    (!d.bankMinor || ($('batch-tender-bank-account').value===d.bankAccountId &&
      tenderBanks.some(a=>a.accountId===d.bankAccountId))));
}
function renderTender(p,net) {
  const d=draftTender(p,net);
  const busy=batchConfirmBusy||Boolean(batchRetryBody)||!p?.invoiceCount;
  const fields=[['batch-tender-cash',d?.cashMinor],['batch-tender-bank',d?.bankMinor]];
  for(const [id,value] of fields) {
    const el=$(id); el.disabled=busy;
    if(document.activeElement!==el)el.value=d?minorInputValue(value,p):'';
  }
  $('batch-tender-bank-account').disabled=busy||!d?.bankMinor;
  banksOptions($('batch-tender-bank-account'),d?.bankAccountId);
  $('batch-tender-note').disabled=busy;
  if(document.activeElement!==$('batch-tender-note'))$('batch-tender-note').value=d?.note||'';
  setBatchText('batch-summary-cash',batchMoney(d?.cashMinor,p));
  setBatchText('batch-summary-bank',batchMoney(d?.bankMinor,p));
  const remainingEl = $('batch-tender-remaining');
  if (remainingEl) {
    if (!d || !Number.isSafeInteger(net)) remainingEl.value = '—';
    else {
      const rem = net - Number(d.cashMinor || 0) - Number(d.bankMinor || 0);
      remainingEl.value = batchMoney(rem, p);
    }
  }
  const valid=tenderMatchesForm(d,p,net);
  if ($('batch-tender-status')) {
    $('batch-tender-status').hidden = true;
    $('batch-tender-status').textContent = '';
  }
  return valid;
}
function handleTenderField(type) {
  if (tenderCorrection) {
    handleCorrectionTenderField(type);
    return;
  }
  const p=batchSnapshot?.preview;
  if(!p||!batchTenderDraft||batchRetryBody)return;
  const available=batchAvailable(p);
  const net=p.grossMinor-($('batch-pay-commission').checked?available.amount:0);
  if(type==='cash'||type==='bank') {
    const field=$(`batch-tender-${type}`);
    const value=parseMinorInput(field.value,p);
    if(value===null||value>net){
      $('batch-confirm').disabled=true;return;
    }
    if(type==='cash'){batchTenderDraft.cashMinor=value;batchTenderDraft.bankMinor=net-value;}
    else {batchTenderDraft.bankMinor=value;batchTenderDraft.cashMinor=net-value;}
    if(batchTenderDraft.bankMinor===0)batchTenderDraft.bankAccountId='';
  }else if(type==='account') batchTenderDraft.bankAccountId=$('batch-tender-bank-account').value;
  else if(type==='note') batchTenderDraft.note=$('batch-tender-note').value.trim();
  renderBatch();
}
function resetBatchDecision() {
  ++batchLoadEpoch; // invalidate in-flight quotes for a different rider or date
  batchRetryBody = null;
  batchTenderDraft = null;
  batchSnapshot = null;
  batchClosing = null;
  clearTenderCorrection({ rerender: false });
  $('batch-pay-commission').checked = false;
  renderBatch();
}
// P2-E3C8: explain WHY a saved commission is not yet payable.
// Never turn a provisional estimate into cash deduction without server eligibility.
function batchClosingDeductible(closing) {
  if (!closing) return null;
  // remainingCommissionMinor is preferred after partial same-day payments.
  if (Number.isSafeInteger(closing.remainingCommissionMinor)) {
    return Math.max(0, Number(closing.remainingCommissionMinor));
  }
  if (Number.isSafeInteger(closing.estimatedCommissionMinor)) {
    return Math.max(0, Number(closing.estimatedCommissionMinor));
  }
  return null;
}
function batchUnavailableReason(p, closing) {
  if (closing?.error) return `Commission check failed: ${closing.error}. Nothing is deducted. Refresh before collecting.`;
  if (!closing) return 'Commission eligibility is still loading. Wait for the check before collecting.';
  if (!closing.activePolicy) return `No commission rule is effective for ${p.businessDate}. Review this Delivery Boy in User Management.`;
  if (Number(closing.skippedOrders) > 0) return `${closing.skippedOrders} delivered invoice(s) failed the commission currency/amount checks. Reconcile before collection.`;
  const earned = Number.isSafeInteger(closing.earnedCommissionMinor)
    ? closing.earnedCommissionMinor
    : closing.estimatedCommissionMinor;
  const remaining = batchClosingDeductible(closing);
  if (!Number.isSafeInteger(earned) || earned <= 0) return 'Saved rule calculates no positive commission for this business date.';
  const formatted = batchMoney(earned,p);
  if (closing.alreadyAccrued || (Number.isSafeInteger(remaining) && remaining <= 0))
    return `Daily commission ${formatted} is already accrued/paid for this date.`;
  if (!closing.eligibleDeliveryCount)
    return 'No eligible delivered bills exist for this commission period.';
  return `Estimated daily commission: ${formatted}, but it is not eligible for posting yet. Refresh and review the saved rule and invoice currency.`;
}
function batchAvailable(p) {
  if (!p) return {amount:0, auto:false, explanation:'Select a rider and date.'};
  if (p.accrual && !p.accrual.paid) return {amount:p.accrual.amountMinor, auto:false,
    explanation:`Saved commission ${batchMoney(p.accrual.amountMinor,p)}. This settles payable without creating duplicate expense.`};
  const deductible = batchClosingDeductible(batchClosing);
  if (batchClosing?.canAccrue && /^[a-f0-9]{64}$/.test(String(batchClosing.factsHash||'')) &&
      Number.isSafeInteger(deductible) && deductible > 0)
    return {amount:deductible, auto:true,
      explanation: Number(batchClosing.accruedCommissionMinor) > 0
        ? `Remaining commission ${batchMoney(deductible,p)} after ${batchMoney(batchClosing.accruedCommissionMinor,p)} already paid. Expense books on confirm.`
        : `Saved Rider rule: ${batchMoney(deductible,p)} daily commission. Expense and payable will be booked once when this collection is confirmed. No second approval.`};
  if (p.accrual?.paid) return {amount:0, auto:false, explanation:'Commission was already paid. It cannot be deducted again.'};
  return {amount:0, auto:false, explanation:batchUnavailableReason(p,batchClosing)};
}
function correctionMoneyContext(entry = tenderCorrection?.entry) {
  if (!entry) return null;
  return {
    currencyCode: entry.currencyCode,
    currencyDecimals: entry.currencyDecimals,
  };
}

function updateCollectionFormMode() {
  const title = $('batch-panel-title');
  const confirmBtn = $('batch-confirm');
  const cancelBtn = $('batch-cancel-edit');
  const editing = Boolean(tenderCorrection);
  if (title) title.textContent = editing ? 'Edit collection' : 'New collection';
  if (confirmBtn) confirmBtn.textContent = editing ? 'Save payment edit' : 'Save Collection';
  if (cancelBtn) cancelBtn.hidden = !editing;
  if ($('collect-rider')) $('collect-rider').disabled = editing || batchConfirmBusy;
}

function clearTenderCorrection({ rerender = true } = {}) {
  tenderCorrection = null;
  updateCollectionFormMode();
  if ($('collect-rider')) $('collect-rider').disabled = false;
  if (rerender) renderBatch();
}

function fillCorrectionForm() {
  const entry = tenderCorrection?.entry;
  const draft = batchTenderDraft;
  if (!entry || !draft) return;
  const p = correctionMoneyContext(entry);
  const net = Number(entry.shopCashMinor || 0);
  setBatchText('batch-total-bills', entry.invoiceCount ?? '—');
  setBatchText('batch-total', batchMoney(entry.grossMinor, p));
  setBatchText('batch-shop-paid', '—');
  setBatchText('batch-credit', '—');
  setBatchText('batch-count', entry.invoiceCount ?? '—');
  setBatchText('batch-gross', batchMoney(entry.grossMinor, p));
  setBatchText('batch-commission', batchMoney(entry.commissionMinor || 0, p));
  setBatchText('batch-net', batchMoney(net, p));
  if ($('collect-rider')) $('collect-rider').value = entry.riderUserId || '';
  if ($('batch-pay-commission')) {
    $('batch-pay-commission').checked = Number(entry.commissionMinor || 0) > 0;
    $('batch-pay-commission').disabled = true;
  }
  const busy = batchConfirmBusy;
  for (const [id, value] of [
    ['batch-tender-cash', draft.cashMinor],
    ['batch-tender-bank', draft.bankMinor],
  ]) {
    const el = $(id);
    if (!el) continue;
    el.disabled = busy;
    if (document.activeElement !== el) el.value = minorInputValue(value, p);
  }
  if ($('batch-tender-bank-account')) {
    $('batch-tender-bank-account').disabled = busy || !draft.bankMinor;
    banksOptions($('batch-tender-bank-account'), draft.bankAccountId);
  }
  if ($('batch-tender-note')) {
    $('batch-tender-note').disabled = busy;
    if (document.activeElement !== $('batch-tender-note')) {
      $('batch-tender-note').value = draft.note || '';
    }
  }
  const rem = net - Number(draft.cashMinor || 0) - Number(draft.bankMinor || 0);
  setBatchText('batch-tender-remaining', batchMoney(rem, p));
  if ($('batch-commission-detail')) {
    $('batch-commission-detail').hidden = true;
    $('batch-commission-detail').textContent = '';
  }
  if ($('batch-tender-status')) {
    $('batch-tender-status').hidden = true;
    $('batch-tender-status').textContent = '';
  }
  const valid =
    Number.isSafeInteger(draft.cashMinor) &&
    Number.isSafeInteger(draft.bankMinor) &&
    draft.cashMinor + draft.bankMinor === net &&
    (!draft.bankMinor ||
      (draft.bankAccountId && tenderBanks.some((a) => a.accountId === draft.bankAccountId)));
  if ($('batch-confirm')) $('batch-confirm').disabled = busy || !valid;
  updateCollectionFormMode();
}

function editCollectionPayment(entry, tender) {
  if (!isCommissionAdmin || !entry?.settlementId) return;
  const pay = tender || entry.tender || {
    cashMinor: entry.shopCashMinor,
    bankMinor: 0,
    bankAccountId: null,
    note: '',
    version: 0,
  };
  tenderCorrection = {
    entry,
    tender: pay,
    expectedTenderVersion: Number(pay.version || 0),
  };
  selectedRiderId = entry.riderUserId || null;
  if (entry.businessDate) syncBatchDateRange(entry.businessDate);
  batchRetryBody = null;
  batchTenderDraft = {
    key: `correct:${entry.settlementId}`,
    cashMinor: Number(pay.cashMinor || 0),
    bankMinor: Number(pay.bankMinor || 0),
    bankAccountId: pay.bankAccountId || '',
    note: pay.note || '',
  };
  if ($('batch-panel')) $('batch-panel').hidden = false;
  fillCorrectionForm();
  showRiders();
  $('batch-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function handleCorrectionTenderField(type) {
  const entry = tenderCorrection?.entry;
  if (!entry || !batchTenderDraft || batchConfirmBusy) return;
  const p = correctionMoneyContext(entry);
  const net = Number(entry.shopCashMinor || 0);
  if (type === 'cash' || type === 'bank') {
    const value = parseMinorInput($(`batch-tender-${type}`).value, p);
    if (value === null || value > net) {
      if ($('batch-confirm')) $('batch-confirm').disabled = true;
      return;
    }
    if (type === 'cash') {
      batchTenderDraft.cashMinor = value;
      batchTenderDraft.bankMinor = net - value;
    } else {
      batchTenderDraft.bankMinor = value;
      batchTenderDraft.cashMinor = net - value;
    }
    if (batchTenderDraft.bankMinor === 0) batchTenderDraft.bankAccountId = '';
  } else if (type === 'account') {
    batchTenderDraft.bankAccountId = $('batch-tender-bank-account').value;
  } else if (type === 'note') {
    batchTenderDraft.note = $('batch-tender-note').value.trim();
  }
  fillCorrectionForm();
}

async function confirmTenderCorrection() {
  if (batchConfirmBusy || !isCommissionAdmin || !tenderCorrection?.entry || !batchTenderDraft) return;
  const entry = tenderCorrection.entry;
  const p = correctionMoneyContext(entry);
  const net = Number(entry.shopCashMinor || 0);
  const cashMinor = batchTenderDraft.cashMinor;
  const bankMinor = batchTenderDraft.bankMinor;
  if (
    !Number.isSafeInteger(cashMinor) ||
    !Number.isSafeInteger(bankMinor) ||
    cashMinor + bankMinor !== net ||
    (bankMinor > 0 && !tenderBanks.some((a) => a.accountId === batchTenderDraft.bankAccountId))
  ) {
    batchNotice('Cash + Bank must equal Balance. Select a bank account when bank is used.', 'bad');
    return;
  }
  const fields = {
    cashMinor,
    bankMinor,
    bankAccountId: bankMinor ? batchTenderDraft.bankAccountId : null,
    note: batchTenderDraft.note || '',
  };
  const existing = correctionRetries.get(entry.settlementId);
  const payload = {
    expectedTenderVersion: tenderCorrection.expectedTenderVersion,
    tender: fields,
    submissionId: existing?.submissionId || `correct_${crypto.randomUUID().replaceAll('-', '')}`,
  };
  if (existing && JSON.stringify(existing) !== JSON.stringify(payload)) {
    batchNotice('Previous correction is pending. Refresh before changing values.', 'bad');
    return;
  }
  if (
    !existing &&
    !confirm(
      `Save payment edit for ${entry.businessDate}?\nCash ${batchMoney(cashMinor, p)} · Bank ${batchMoney(bankMinor, p)}`
    )
  ) {
    return;
  }
  correctionRetries.set(entry.settlementId, payload);
  batchConfirmBusy = true;
  fillCorrectionForm();
  try {
    await batchRequest(
      `${BATCH_API}/${encodeURIComponent(entry.settlementId)}/correct-tender`,
      'POST',
      payload
    );
    correctionRetries.delete(entry.settlementId);
    batchConfirmBusy = false;
    clearTenderCorrection({ rerender: false });
    await refresh(false);
    batchNotice('Payment edit saved.', 'good');
  } catch (error) {
    batchConfirmBusy = false;
    fillCorrectionForm();
    batchNotice(`${error.message}. Retry the same values, or refresh.`, 'bad');
  }
}

function renderBatch() {
  if (tenderCorrection) {
    fillCorrectionForm();
    return;
  }
  updateCollectionFormMode();
  const p = batchSnapshot?.preview || null;
  const o = p?.overview;
  setBatchText('batch-total-bills', o?.totalDeliveredBills ?? '—');
  setBatchText('batch-total', o ? batchMoney(o.totalDeliveredMinor,p) : '—');
  setBatchText('batch-shop-paid', o ? batchMoney(o.directShopPaidMinor,p) : '—');
  setBatchText('batch-credit', o ? batchMoney(o.customerCreditAllocatedMinor,p) : '—');
  setBatchText('batch-count',p?.invoiceCount ?? '—');
  setBatchText('batch-gross',p ? batchMoney(p.grossMinor,p) : '—');
  const available = batchAvailable(p);
  setBatchText('batch-commission',p ? batchMoney(available.amount,p) : '—');
  if ($('batch-commission-detail')) {
    $('batch-commission-detail').hidden = true;
    $('batch-commission-detail').textContent = '';
  }
  const opt = $('batch-pay-commission');
  opt.disabled = !p?.invoiceCount || !Number.isSafeInteger(available.amount) ||
    available.amount <= 0 || available.amount > p.grossMinor || batchConfirmBusy;
  if (opt.disabled) opt.checked = false;
  // Existing rider rule is already authorized by Staff Admin when the user was saved.
  const auto = Boolean(opt.checked && available.auto);
  const retained = opt.checked ? available.amount : 0;
  const net = p ? p.grossMinor - retained : null;
  setBatchText('batch-net',batchMoney(net,p));
  setBatchText('batch-summary-gross',batchMoney(p?.grossMinor,p));
  setBatchText('batch-summary-commission',batchMoney(p ? retained : null,p));
  setBatchText('batch-summary-net',batchMoney(net,p));
  const tenderValid=renderTender(p,net);
  const rows = $('batch-lines'); rows.replaceChildren();
  const invoices = p?.orders || [];
  setBatchText('batch-lines-count',`${invoices.length} bills`);
  if (!invoices.length) rows.append(element('p','cash-empty','No eligible pending rider cash invoices for this date.'));
  for (const inv of invoices) {
    const item = element('div');
    item.className='cash-bill-line';
    const heading=element('div','cash-bill-line-head');
    heading.append(element('strong','',inv.orderNumber),element('strong','',batchMoney(inv.amountMinor,p)));
    item.append(heading,invoiceDetails(inv,p.currencyCode,p.currencyDecimals));
    rows.append(item);
  }
  renderPaymentHistory();
  // Keep summary table in sync when preview loads.
  showRiders();
  // Cash collection is always allowed when invoices are pending (like external bills).
  // Commission deduct is optional and only when the checkbox is on and eligible.
  const positiveButBlocked = Boolean(
    p?.invoiceCount &&
    opt.checked &&
    (available.amount <= 0 || available.amount > p.grossMinor)
  );
  $('batch-confirm').disabled = batchConfirmBusy || !isCommissionAdmin || !selectedRiderId ||
    !p?.invoiceCount || positiveButBlocked || !tenderValid;
}
async function loadBatch() {
  if (!isCommissionAdmin) return;
  const epoch = ++batchLoadEpoch;
  const rider = selectedRiderId;
  const date = $('batch-day').value;
  batchSnapshot = null; batchClosing = null;
  renderBatch();
  batchNotice('');
  try {
    const query = rider && date ? `?riderUserId=${encodeURIComponent(rider)}&businessDate=${encodeURIComponent(date)}` : '';
    const result = await batchRequest(BATCH_API + query);
    if (epoch !== batchLoadEpoch) return;
    batchSnapshot = result;
    if (result.preview) {
      try {
        const closing = await batchRequest(`/v1/delivery-commissions/${encodeURIComponent(rider)}/closing-preview?businessDate=${encodeURIComponent(date)}`);
        if (epoch !== batchLoadEpoch) return;
        batchClosing = closing;
      } catch(error) {
        if (epoch !== batchLoadEpoch) return;
        batchClosing = {error:error.message};
      }
    }
    // Keep multi-day rider summaries authoritative for the Delivery Boy table.
    // Collection preview stays on batchSnapshot for the selected settlement day.
    renderBatch();
    showRiders();
    const available=batchAvailable(result.preview);
    if(!batchRetryBody && result.preview && available.amount>0 && available.amount<=result.preview.grossMinor){
      $('batch-pay-commission').checked=true; renderBatch();
    }
    const closingDeductible = batchClosingDeductible(batchClosing);
    const commissionBlocked = result.preview && !(result.preview.accrual && !result.preview.accrual.paid) &&
      ((Number.isSafeInteger(closingDeductible) &&
        closingDeductible > 0 &&
        (available.amount <= 0 || available.amount > result.preview.grossMinor)) ||
       (!result.preview.accrual && (!batchClosing || batchClosing.error)));
    // Collection is always allowed on the open business date (like external bill entry).
    // Commission can be deducted immediately when eligible; otherwise collect cash only.
    if (available.amount > 0 && Number(batchClosing?.accruedCommissionMinor) > 0) {
      batchNotice(
        `Commission remaining ${batchMoney(available.amount, result.preview)} after ${batchMoney(batchClosing.accruedCommissionMinor, result.preview)} already paid.`,
        'good'
      );
    } else if (commissionBlocked && available.amount <= 0 && result.preview.invoiceCount > 0) {
      batchNotice('Commission cannot be deducted yet; you can still collect rider cash.', 'caution');
    } else if (commissionBlocked) {
      batchNotice(available.explanation, 'caution');
    } else {
      batchNotice('');
    }
  } catch(error) {
    if (epoch !== batchLoadEpoch) return;
    batchSnapshot = null; batchClosing = null;
    renderBatch();
    batchNotice(error.message, 'bad');
  }
}
async function confirmBatch() {
  if (batchConfirmBusy || !isCommissionAdmin) return;
  if (tenderCorrection) {
    await confirmTenderCorrection();
    return;
  }
  const p = batchSnapshot?.preview;
  if (!p?.invoiceCount || p.riderUserId !== selectedRiderId || p.businessDate !== $('batch-day').value) return;
  const available = batchAvailable(p);
  const payCommission = $('batch-pay-commission').checked;
  // Commission already authorized in Staff User Management. No second approval.
  const commission = payCommission ? available.amount : 0;
  if (!Number.isSafeInteger(commission) || commission < 0 || commission > p.grossMinor) {
    batchNotice('Invalid commission; refresh the rider collection.', 'bad');return;
  }
  if(!tenderMatchesForm(batchTenderDraft,p,p.grossMinor-commission)){
    batchNotice('Cash/Bank payment details are incomplete. Check the collection split.', 'bad');return;
  }
  const body = {tender:{cashMinor:batchTenderDraft.cashMinor,bankMinor:batchTenderDraft.bankMinor,
      bankAccountId:batchTenderDraft.bankMinor>0?batchTenderDraft.bankAccountId:null,note:batchTenderDraft.note},
    riderUserId:selectedRiderId,businessDate:p.businessDate,payCommission,
    expectedFactsHash:payCommission && available.auto?batchClosing.factsHash:'',
    expectedSnapshotHash:p.snapshotHash, expectedGrossMinor:p.grossMinor,
    expectedCommissionMinor:commission,
    submissionId:batchRetryBody?.submissionId || `net_${crypto.randomUUID().replaceAll('-','')}`};
  // Always reuse the exact payload after an uncertain network response.
  if (batchRetryBody && JSON.stringify(batchRetryBody) !== JSON.stringify(body)) {
    batchNotice('A previous submission is pending. Refresh before changing collection values.', 'bad'); return;
  }
  if (!batchRetryBody && !confirm(`Receive ${batchMoney(batchTenderDraft.cashMinor,p)} cash + ${batchMoney(batchTenderDraft.bankMinor,p)} bank from rider?\nGross customer collections: ${batchMoney(p.grossMinor,p)}\nCommission retained: ${batchMoney(commission,p)}\n${p.invoiceCount} invoices will be marked paid. Confirm?`)) return;
  batchRetryBody = body;
  batchConfirmBusy = true;
  renderBatch();
  try {
    const response = await batchRequest(BATCH_API,'POST',body);
    batchRetryBody = null;
    const confirmed = money(response.shopCashMinor,response.currencyDecimals,response.currencyCode);
    const id = response.settlementId;
    batchConfirmBusy = false;
    // Refresh both immutable invoice handovers and batch history.
    await refresh(false);
    batchNotice(`Confirmed settlement ${id}: physically received ${confirmed}.`, 'good');
    notice('Rider collection confirmed. Existing invoice and cash records have been refreshed.', 'good');
  } catch (error) {
    batchConfirmBusy = false;
    renderBatch();
    batchNotice(`${error.message}. If the connection failed, retry without changing the selection or amounts.`, 'bad');
  }
}
function onBatchDateChange() {
  businessDateRangeTouched = true;
  syncBatchDateRange($('batch-day').value);
  resetBatchDecision();
  renderRiderDates();
  if ($('history-day-from') && !$('history-day-from').dataset.touched) {
    $('history-day-from').value = batchDateFrom();
  }
  if ($('history-day-to') && !$('history-day-to').dataset.touched) {
    $('history-day-to').value = batchDateTo();
  }
  void Promise.all([loadBatch(), loadRiderDaySummaries(), loadPaymentHistory()]);
}
$('batch-day-from')?.addEventListener('change', onBatchDateChange);
$('batch-day').addEventListener('change', onBatchDateChange);
$('view-payment-history')?.addEventListener('click', () => focusPaymentHistory());
$('history-refresh')?.addEventListener('click', () => void loadPaymentHistory());
$('payment-history-close')?.addEventListener('click', () => {
  if ($('payment-history-panel')) $('payment-history-panel').hidden = true;
  $('view-payment-history')?.focus();
  $('view-payment-history')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
$('history-rider')?.addEventListener('change', () => void loadPaymentHistory());
$('history-day-from')?.addEventListener('change', () => {
  if ($('history-day-from')) $('history-day-from').dataset.touched = '1';
  void loadPaymentHistory();
});
$('history-day-to')?.addEventListener('change', () => {
  if ($('history-day-to')) $('history-day-to').dataset.touched = '1';
  void loadPaymentHistory();
});
$('shift-close').addEventListener('click',()=>void changeShift('close'));
$('shift-open').addEventListener('click',()=>void changeShift('open'));
$('batch-refresh').addEventListener('click', () => {resetBatchDecision();void refresh();});
$('batch-cancel-edit')?.addEventListener('click', () => {
  clearTenderCorrection({ rerender: false });
  batchTenderDraft = null;
  void loadBatch();
});
$('batch-pay-commission').addEventListener('change', () => {
  if (tenderCorrection) return;
  batchRetryBody=null;
  renderBatch();
});
$('batch-confirm').addEventListener('click', () => void confirmBatch());
$('collect-rider')?.addEventListener('change', () => {
  if (tenderCorrection) return;
  selectRider($('collect-rider').value || null);
});

$('batch-tender-cash').addEventListener('input',()=>handleTenderField('cash'));
$('batch-tender-bank').addEventListener('input',()=>handleTenderField('bank'));
$('batch-tender-bank-account').addEventListener('change',()=>handleTenderField('account'));
$('batch-tender-note').addEventListener('change',()=>handleTenderField('note'));

$('cash-print-close')?.addEventListener('click', () => closePrintPreview());
$('cash-print-cancel')?.addEventListener('click', () => closePrintPreview());
$('cash-print-confirm')?.addEventListener('click', () => confirmPrintPreview());
$('cash-print-mode-thermal')?.addEventListener('click', () => {
  printMode = 'THERMAL';
  renderPrintPreview();
});
$('cash-print-mode-a4')?.addEventListener('click', () => {
  printMode = 'A4';
  renderPrintPreview();
});
$('cash-print-modal')?.addEventListener('click', (e) => {
  if (e.target === $('cash-print-modal')) closePrintPreview();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && printPreview) closePrintPreview();
});
