/** Step 2: Pay out — supplier dues, staff salary / advance, fixed bills (POS). TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { getShopReports } from '../services/reports.js';
import { buildDaySummary, buildDayFile } from '../services/cloudDayClose.js';
import { applyOfficePull, pullOfficeEntries } from '../services/officeSync.js';
import { dueDateIn, listBills } from '../services/fixedBills.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-po-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19099';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `po-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb(); const shop = config.testTenantId;
  const bank = (await api('POST', '/v1/bank-accounts', admin, { displayName: 'Benefit', bankName: 'B', accountType: 'OPERATIONAL', isActive: true })).json.account.accountId;
  const o = (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [{ itemId: 'item_chicken_burger', quantity: 3 }] })).json.order;
  await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), cashCents: o.total_cents, bankCents: 0, creditCents: 0, currencyCode: o.currency_code, printCashier: false });
  const shift = (await api('GET', '/v1/business-shift', admin)).json.active;
  const day = shift.businessDate;
  const dec = 10 ** Number(db.prepare(`SELECT 1`).get() && 2);

  // 1. Office list arrives with office-pull (only when the office's version changed); empty before.
  let r = await api('GET', '/v1/pay-out', admin);
  must(r.status === 200 && r.json.dues.suppliers.length === 0 && r.json.dues.asOf === '', 'empty before the office sends');
  must((await api('GET', '/v1/pay-out', cashier)).status === 403, 'cashier cannot open Pay out');
  const dues = { version: 3, asOf: '2026-12-15', suppliers: [
    { id: 'sup_gulf', code: 'S-004', name: 'Gulf Poultry', balance: 212.75 },
    { id: 'sup_noor', code: 'S-012', name: 'Al Noor Bakery', balance: 86.4 },
  ], staff: [{ id: 'emp_rashid', code: 'E-003', name: 'Rashid', balance: -40 }, { id: 'emp_anil', code: 'E-007', name: 'Anil', balance: 0 }] };
  applyOfficePull(shop, { from: '2000-01-01', dates: {}, entries: [], dues });
  r = await api('GET', '/v1/pay-out', admin);
  must(r.json.dues.asOf === '2026-12-15' && r.json.dues.suppliers.length === 2 && r.json.dues.staff.length === 2, 'list saved ' + JSON.stringify(r.json.dues));
  const gulf = r.json.dues.suppliers.find((p) => p.id === 'sup_gulf');
  must(gulf.balanceCents === 21275 && r.json.dues.staff.find((p) => p.id === 'emp_rashid').balanceCents === -4000, 'amounts in cents');
  // The pull sends the version it has; the cloud answers without "dues" when nothing changed.
  let sent = null;
  await pullOfficeEntries(shop, { url: 'http://x', headers: {}, clientId: 'C1' }, {
    syncUrl: (u, a) => `${u}?action=${a}`,
    post: async (_u, _h, body) => { sent = JSON.parse(body); return { ok: true, from: '2000-01-01', dates: {}, entries: [], alerts: [] }; },
  });
  must(sent.seenDues === 3, 'pull sends the dues version seen ' + JSON.stringify(sent));
  must((await api('GET', '/v1/pay-out', admin)).json.dues.suppliers.length === 2, 'no dues in the answer keeps the list');
  pass('office-list-of-dues');

  // 2. Supplier payment: party from the list, bill no., paid from bank.
  const pay = (body) => api('POST', '/v1/payouts', admin, { submissionId: sid('x'), note: '', ...body });
  r = await pay({ payType: 'SUPPLIER', partyId: 'nobody', totalCents: 1000, parts: [{ account: 'CASH', amountCents: 1000 }] });
  must(r.status === 400 && r.json.code === 'PARTY_REQUIRED', 'unknown supplier refused');
  r = await pay({ payType: 'SUPPLIER', partyId: 'emp_rashid', totalCents: 1000, parts: [{ account: 'CASH', amountCents: 1000 }] });
  must(r.status === 400, 'staff is not a supplier');
  r = await pay({ payType: 'SUPPLIER', partyId: 'sup_gulf', billNo: 'INV-77', totalCents: 10000, parts: [{ account: 'BANK', bankAccountId: bank, amountCents: 10000 }] });
  must(r.status === 201, 'supplier payment ' + JSON.stringify(r.json));
  const sp = r.json.payout;
  must(sp.kind === 'PURCHASE' && sp.payType === 'SUPPLIER' && sp.payTo.id === 'sup_gulf' && sp.payTo.code === 'S-004' && sp.payTo.name === 'Gulf Poultry' && sp.billNoGiven === 'INV-77', 'saved with party ' + JSON.stringify(sp));
  // Supplier not on the office's list: name only; a name already on the list is refused.
  r = await pay({ payType: 'SUPPLIER', newSupplierName: 'gulf poultry', totalCents: 100, parts: [{ account: 'CASH', amountCents: 100 }] });
  must(r.status === 409 && r.json.code === 'SUPPLIER_ON_LIST', 'same name as a listed supplier refused');
  r = await pay({ payType: 'SUPPLIER', newSupplierName: '  Fresh   Fish Co ', totalCents: 4500, parts: [{ account: 'CASH', amountCents: 4500 }] });
  must(r.status === 201 && r.json.payout.payTo.id === '' && r.json.payout.payTo.name === 'Fresh Fish Co' && r.json.payout.payTo.isNew === true, 'new supplier ' + JSON.stringify(r.json));
  must(sp.payTo.isNew === undefined, 'listed supplier is not new');
  must((await api('POST', '/v1/payouts', cashier, { submissionId: sid('c'), payType: 'SUPPLIER', partyId: 'sup_gulf', totalCents: 100, parts: [{ account: 'CASH', amountCents: 100 }] })).status === 403, 'cashier cannot pay');
  pass('supplier-payment');

  // 3. Staff: salary needs a month; advance does not.
  r = await pay({ payType: 'SALARY', partyId: 'emp_rashid', totalCents: 18000, parts: [{ account: 'CASH', amountCents: 18000 }] });
  must(r.status === 400 && r.json.code === 'MONTH_REQUIRED', 'salary month required');
  r = await pay({ payType: 'SALARY', partyId: 'emp_rashid', payMonth: '2026-11', totalCents: 18000, parts: [{ account: 'CASH', amountCents: 18000 }] });
  must(r.status === 201 && r.json.payout.kind === 'SALARY' && r.json.payout.payMonth === '2026-11', 'salary');
  r = await pay({ payType: 'ADVANCE', partyId: 'emp_anil', payMonth: '2026-11', totalCents: 2000, parts: [{ account: 'PETTY', amountCents: 2000 }] });
  must(r.status === 201 && r.json.payout.payType === 'ADVANCE' && r.json.payout.payMonth === '', 'advance (no month kept)');
  pass('staff-salary-and-advance');

  // 4. Fixed bills: add, status by due date, pay once a month, edit, remove.
  must((await api('POST', '/v1/fixed-bills', cashier, { name: 'Rent' })).status === 403, 'cashier cannot add bills');
  r = await api('POST', '/v1/fixed-bills', admin, { name: 'R', dayOfMonth: 1, amountCents: 100, account: 'CASH' });
  must(r.status === 400, 'name too short');
  r = await api('POST', '/v1/fixed-bills', admin, { name: 'Rent', dayOfMonth: 40, amountCents: 100, account: 'CASH' });
  must(r.status === 400 && r.json.code === 'BAD_DAY', 'bad day');
  const dueDay = Number(day.slice(8)) ; // due today
  r = await api('POST', '/v1/fixed-bills', admin, { name: 'Rent', dayOfMonth: dueDay, amountCents: 35000, account: 'BANK', bankAccountId: bank, category: 'RENT', partyId: 'sup_noor' });
  must(r.status === 200 && r.json.bills.length === 1, 'bill added ' + JSON.stringify(r.json));
  must((await api('POST', '/v1/fixed-bills', admin, { name: 'rent', dayOfMonth: 2, amountCents: 1, account: 'CASH' })).json.code === 'DUPLICATE', 'same name refused');
  const far = ((dueDay + 9) % 28) + 1;
  await api('POST', '/v1/fixed-bills', admin, { name: 'Internet', dayOfMonth: far, amountCents: 2500, account: 'CASH', category: 'UTILITY BILL' });
  let bills = (await api('GET', '/v1/pay-out', admin)).json.bills;
  const rent = bills.find((b) => b.name === 'Rent');
  must(rent.status === 'DUE_SOON' && rent.daysLeft === 0 && rent.partyName === 'Al Noor Bakery' && rent.bankName === 'Benefit', 'rent due today ' + JSON.stringify(rent));
  let due = (await api('GET', '/v1/fixed-bills/due', admin)).json.bills;
  must(due.length >= 1 && due.some((b) => b.name === 'Rent'), 'reminder lists rent');
  // Status rules on fixed dates.
  must(dueDateIn('2026-02', 31) === '2026-02-28' && dueDateIn('2028-02', 30) === '2028-02-29', 'day 31 in a short month');
  const st = (today) => listBills(shop, today).find((b) => b.name === 'Rent').status;
  const m = day.slice(0, 7);
  must(st(`${m}-${String(dueDay).padStart(2, '0')}`) === 'DUE_SOON', 'due today = due soon');
  if (dueDay > 4) must(st(`${m}-${String(dueDay - 4).padStart(2, '0')}`) === 'NOT_DUE', '4 days before = not due');
  if (dueDay > 3) must(st(`${m}-${String(dueDay - 3).padStart(2, '0')}`) === 'DUE_SOON', '3 days before = due soon');
  if (dueDay < 28) must(st(`${m}-${String(dueDay + 1).padStart(2, '0')}`) === 'OVERDUE', 'day after = overdue');
  // Pay it.
  r = await pay({ payType: 'BILL', billId: rent.billId, totalCents: 35000, parts: [{ account: 'BANK', bankAccountId: bank, amountCents: 35000 }] });
  must(r.status === 201 && r.json.payout.kind === 'EXPENSE' && r.json.payout.payMonth === m && r.json.payout.payTo.name === 'Rent', 'bill paid ' + JSON.stringify(r.json));
  const billPayout = r.json.payout;
  r = await pay({ payType: 'BILL', billId: rent.billId, totalCents: 35000, parts: [{ account: 'CASH', amountCents: 35000 }] });
  must(r.status === 409 && r.json.code === 'BILL_ALREADY_PAID', 'paid once a month');
  bills = (await api('GET', '/v1/pay-out', admin)).json.bills;
  must(bills.find((b) => b.name === 'Rent').status === 'PAID' && bills.find((b) => b.name === 'Rent').paid.payoutNo === billPayout.payoutNo, 'shows paid');
  due = (await api('GET', '/v1/fixed-bills/due', admin)).json.bills;
  must(!due.some((b) => b.name === 'Rent'), 'no reminder once paid');
  // Cancel the payment → due again, can pay again.
  await api('POST', `/v1/payouts/${billPayout.payoutId}/cancel`, admin, { reason: 'wrong account' });
  must((await api('GET', '/v1/pay-out', admin)).json.bills.find((b) => b.name === 'Rent').status === 'DUE_SOON', 'cancelled → due again');
  r = await pay({ payType: 'BILL', billId: rent.billId, totalCents: 36000, parts: [{ account: 'CASH', amountCents: 36000 }] });
  must(r.status === 201, 'paid again after cancel (different amount ok)');
  // Edit and remove.
  const internet = bills.find((b) => b.name === 'Internet');
  r = await api('POST', '/v1/fixed-bills', admin, { billId: internet.billId, name: 'Internet', dayOfMonth: 5, amountCents: 3000, account: 'PETTY', category: 'UTILITY BILL' });
  must(r.json.bills.find((b) => b.name === 'Internet').amountCents === 3000 && r.json.bills.find((b) => b.name === 'Internet').account === 'PETTY', 'edited');
  r = await api('POST', `/v1/fixed-bills/${internet.billId}/remove`, admin, {});
  must(r.status === 200 && !r.json.bills.some((b) => b.name === 'Internet'), 'removed');
  r = await pay({ payType: 'BILL', billId: internet.billId, totalCents: 100, parts: [{ account: 'CASH', amountCents: 100 }] });
  must(r.status === 404, 'removed bill cannot be paid');
  pass('fixed-bills');

  // 5. Reports and balances: pay outs are payouts (cash in hand, petty, bank, list with who).
  const rep = getShopReports(shop, {});
  must(rep.payouts.cashCents === 4500 + 18000 + 36000 && rep.payouts.pettyCents === 2000 && rep.payouts.bankCents === 10000, 'payout totals ' + JSON.stringify({ c: rep.payouts.cashCents, p: rep.payouts.pettyCents, b: rep.payouts.bankCents }));
  const bankRow = rep.bankAccounts.find((b) => b.accountId === bank);
  must(bankRow.payoutCents === 10000, 'bank paid out (cancelled rent not counted)');
  must(rep.payouts.list.find((p) => p.payTo?.id === 'sup_gulf').payTo.name === 'Gulf Poultry', 'list has who');
  pass('reports-and-balances');

  // 6. Day file for the office: who it was paid to (name, code, id only), month, bill category.
  const file = buildDayFile ? buildDayFile(shop, day) : null;
  const sum = buildDaySummary(shop, day);
  const list = (file?.payouts || sum.payouts || []);
  const sup = list.find((p) => p.payTo?.id === 'sup_gulf');
  must(sup && sup.payTo.id === 'sup_gulf' && sup.payTo.name === 'Gulf Poultry' && sup.billNo === 'INV-77', 'supplier in day file ' + JSON.stringify(sup));
  const sal = list.find((p) => p.payType === 'SALARY');
  must(sal.payMonth === '2026-11' && sal.payTo.code === 'E-003', 'salary in day file');
  const bl = list.find((p) => p.payType === 'BILL' && p.status === 'ACTIVE');
  must(bl.billName === 'Rent' && bl.billCategory === 'RENT', 'bill in day file ' + JSON.stringify(bl));
  must(!JSON.stringify(list).match(/phone|address/i), 'no contact details');
  const ns = list.find((p) => p.payTo?.isNew);
  must(ns && ns.payTo.name === 'Fresh Fish Co' && ns.payTo.id === '', 'new supplier in day file');
  // Quick payout still works as before (no pay type).
  r = await pay({ kind: 'OTHER', totalCents: 500, parts: [{ account: 'CASH', amountCents: 500 }] });
  must(r.status === 201 && r.json.payout.payType === '' && r.json.payout.payTo === null, 'quick payout unchanged');
  // Office completes a payout: its own party name shows, the POS choice stays.
  pass('day-file-for-the-office');
  void dec;
  console.log(`${passed} passed`);
} catch (e) {
  console.error('FAIL', e.stack || e.message);
  process.exitCode = 1;
} finally {
  server?.close();
}
