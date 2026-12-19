/** Step 3: transfers between the shop's own accounts (POS). TEST only. */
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
import { buildDaySummary } from '../services/cloudDayClose.js';
import { applyOfficePull } from '../services/officeSync.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-tr-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19098';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `tr-${t}-${++seq}-xxxx`;
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb(); const shop = config.testTenantId;
  const bank = (await api('POST', '/v1/bank-accounts', admin, { displayName: 'Benefit', bankName: 'B', accountType: 'OPERATIONAL', isActive: true })).json.account.accountId;
  const reserve = (await api('POST', '/v1/bank-accounts', admin, { displayName: 'NBB', bankName: 'N', accountType: 'RESERVE', isActive: true })).json.account.accountId;
  const o = (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [{ itemId: 'item_chicken_burger', quantity: 3 }] })).json.order;
  await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), cashCents: o.total_cents, bankCents: 0, creditCents: 0, currencyCode: o.currency_code, printCashier: false });
  const shift = (await api('GET', '/v1/business-shift', admin)).json.active;
  // Opening: drawer 50.00, locker 200.00, petty 10.00, Benefit 1000.00, NBB 3000.00
  const form = (await api('GET', '/v1/shift-counts/form?kind=OPEN', admin)).json;
  const openAmt = { DRAWER: 5000, LOCKER: 20000, PETTY: 1000, [`BANK:${bank}`]: 100000, [`BANK:${reserve}`]: 300000 };
  await api('POST', '/v1/shift-counts', admin, { kind: 'OPEN', lines: [...form.accounts, ...(form.locker ? [form.locker] : [])].map((a) => ({ key: a.key, cents: openAmt[a.key] })) });
  const before = getShopReports(shop, {});
  const T = (from, to, cents, extra = {}) => api('POST', '/v1/transfers', admin, { submissionId: sid('t'), from, to, amountCents: cents, ...extra });

  // Checks: Admin only, allowed moves only.
  let r = await api('POST', '/v1/transfers', cashier, { submissionId: sid('t'), from: { account: 'DRAWER' }, to: { account: 'LOCKER' }, amountCents: 100 });
  must(r.status === 403, 'cashier refused');
  r = await T({ account: 'LOCKER' }, { account: 'LOCKER' }, 100);
  must(r.status === 400 && r.json.code === 'SAME_ACCOUNT', 'locker → locker refused');
  r = await T({ account: 'DRAWER' }, { account: 'DRAWER' }, 100);
  must(r.status === 400 && r.json.code === 'SAME_ACCOUNT', 'same account refused');
  r = await T({ account: 'BANK', bankAccountId: bank }, { account: 'BANK', bankAccountId: bank }, 100);
  must(r.status === 400 && r.json.code === 'SAME_ACCOUNT', 'same bank refused');
  pass('admin-only-and-allowed-moves');

  // Drawer → Benefit 15.00 (slip), Drawer → Locker 40.00, Benefit → Petty 2.00, NBB (reserve) → Benefit 500.00.
  const body = { submissionId: sid('t'), from: { account: 'DRAWER' }, to: { account: 'BANK', bankAccountId: bank }, amountCents: 1500, note: 'deposit', pages: [{ contentType: 'image/jpeg', name: 'slip.jpg', data: jpeg }] };
  r = await api('POST', '/v1/transfers', admin, body);
  must(r.status === 201 && r.json.transfer.type === 'CASH_TO_BANK' && r.json.transfer.docId, 'deposit saved with slip ' + JSON.stringify(r.json));
  const dep = r.json.transfer;
  r = await api('POST', '/v1/transfers', admin, body);
  must(r.status === 200 && r.json.replayed && r.json.transfer.transferId === dep.transferId, 'saved once');
  must((await T({ account: 'DRAWER' }, { account: 'LOCKER' }, 4000)).json.transfer.type === 'CASH_TO_LOCKER', 'drawer → locker');
  must((await T({ account: 'BANK', bankAccountId: bank }, { account: 'PETTY' }, 200)).json.transfer.type === 'BANK_TO_PETTI', 'bank → petty');
  must((await T({ account: 'BANK', bankAccountId: reserve }, { account: 'BANK', bankAccountId: bank }, 50000)).json.transfer.type === 'BANK_TO_BANK', 'reserve → bank');
  pass('transfers-saved');

  // Reports: drawer −55.00, Benefit +15 −2 +500, NBB −500, petty +2, locker +40.
  const rep = getShopReports(shop, {});
  must(rep.cashInHand.transfersCents === -5500 && rep.cashInHand.totalCents === before.cashInHand.totalCents - 5500, 'cash in hand ' + rep.cashInHand.transfersCents);
  must(rep.bankAccounts.find((b) => b.accountId === bank)?.transferCents === 1500 - 200 + 50000, 'Benefit transfers');
  must(rep.bankAccounts.find((b) => b.accountId === reserve)?.transferCents === -50000, 'NBB transfers');
  must(rep.summary.transfersPettyCents === 200 && rep.summary.transfersLockerCents === 4000, 'petty / locker');
  must(rep.summary.totalCents === before.summary.totalCents && rep.summary.cashCents === before.summary.cashCents, 'sales untouched');
  pass('reports-include-transfers');

  // Money count: expected per account includes the transfers.
  const day = shift.businessDate;
  const c = buildDaySummary(shop, day).counts.find((x) => x.shiftId === shift.shiftId);
  must(c.expected.DRAWER === 5000 + o.total_cents - 5500, 'drawer expected ' + c.expected.DRAWER);
  must(c.expected.LOCKER === 24000 && c.expected.PETTY === 1200, 'locker / petty expected');
  must(c.expected[`BANK:${bank}`] === 100000 + 1500 - 200 + 50000 && c.expected[`BANK:${reserve}`] === 250000, 'banks expected');
  pass('money-count-expects-transfers');

  // Reports → Bank accounts: Opening (first shift) and Balance = opening + in − paid out ± office ± transfers.
  const rb = getShopReports(shop, {}).bankAccounts;
  const ben = rb.find((b) => b.accountId === bank);
  const nbb = rb.find((b) => b.accountId === reserve);
  must(ben.openingCents === 100000 && ben.balanceCents === c.expected[`BANK:${bank}`], 'Benefit balance ' + JSON.stringify({ o: ben.openingCents, b: ben.balanceCents, e: c.expected[`BANK:${bank}`] }));
  must(nbb && nbb.openingCents === 300000 && nbb.balanceCents === 250000, 'reserve bank with only an opening + transfer shows its balance');
  pass('bank-opening-and-balance');

  // Reports → Cash accounts: drawer / locker / petty balance = opening + movements = what the count expects.
  const ca = getShopReports(shop, {}).cashAccounts;
  for (const k of ['DRAWER', 'LOCKER', 'PETTY']) {
    const a = ca.find((x) => x.key === k);
    must(a && a.openingCents === openAmt[k] && a.balanceCents === c.expected[k], k + ' balance ' + JSON.stringify(a));
    must(a.inCents - a.outCents === a.movementCents && a.inCents >= 0 && a.outCents >= 0, k + ' in − out ' + JSON.stringify(a));
  }
  pass('cash-opening-and-balance');

  // Day summary for Analytics.
  const sum = buildDaySummary(shop, day);
  const st = sum.transfers.find((x) => x.id === `TR:${dep.transferId}`);
  must(sum.transfers.length === 4 && st.type === 'CASH_TO_BANK' && st.to.bankAccountId === bank && st.cents === 1500 && st.posDocId === dep.docId, 'summary transfers');
  pass('day-summary-carries-transfers');

  // Office posted the deposit: shown as Posted; cannot be cancelled at the shop any more? (allowed only while waiting in the UI)
  applyOfficePull(shop, { from: '2000-01-01', dates: { [day]: 1 }, entries: [], transfers: [{ posRef: `TR:${dep.transferId}`, day }] });
  let list = (await api('GET', '/v1/transfers', admin)).json.transfers;
  must(list.find((t) => t.transferId === dep.transferId).officePosted === true && list.filter((t) => t.officePosted).length === 1, 'posted flag');
  // Cancel a waiting one: reason needed; it leaves the money.
  const lockerT = list.find((t) => t.type === 'CASH_TO_LOCKER');
  r = await api('POST', `/v1/transfers/${lockerT.transferId}/cancel`, admin, { reason: '' });
  must(r.status === 400, 'reason needed');
  r = await api('POST', `/v1/transfers/${lockerT.transferId}/cancel`, admin, { reason: 'Entered twice' });
  must(r.status === 200 && r.json.transfer.status === 'CANCELLED', 'cancelled');
  must(getShopReports(shop, {}).cashInHand.transfersCents === -1500, 'cancelled transfer leaves cash in hand');
  pass('posted-flag-and-cancel');

  // Office entry dated on the office shift (another day) but for this POS day: kept under the POS day.
  applyOfficePull(shop, { from: '2000-01-01', dates: { [day]: 2 }, entries: [
    { id: 'R:x1', day, entryType: 'payment', category: 'OTHER', partyName: 'X', amount: 1, mode: 'CASH', businessDate: '2030-01-01', posRef: 'PO:zz:CASH', posPayoutId: 'PO:zz', status: 'POSTED' }] });
  must(db.prepare(`SELECT pull_day FROM office_entries WHERE entry_id = 'R:x1'`).get()?.pull_day === day, 'kept under the POS day');
  applyOfficePull(shop, { from: '2000-01-01', dates: { [day]: 3 }, entries: [] });
  must(!db.prepare(`SELECT 1 FROM office_entries WHERE entry_id = 'R:x1'`).get(), 'replaced with the POS day');
  pass('office-entries-follow-the-pos-day');

  // Any account to any other: Locker ↔ Bank / Petty go to the office as two steps through the drawer.
  const repBefore = getShopReports(shop, {});
  const bal = (rep) => ({ drawer: rep.cashInHand.totalCents, locker: rep.transfers.lockerCents, petty: rep.transfers.pettyCents,
    bank: rep.bankAccounts.find((b) => b.accountId === bank)?.transferCents || 0 });
  const b0 = bal(repBefore);
  const lb = (await T({ account: 'LOCKER' }, { account: 'BANK', bankAccountId: bank }, 700)).json.transfer;
  must(lb.type === 'LOCKER_TO_BANK' && JSON.stringify(lb.legs) === JSON.stringify(['LOCKER_TO_CASH', 'CASH_TO_BANK']), 'locker → bank with legs ' + JSON.stringify(lb));
  const pl = (await T({ account: 'PETTY' }, { account: 'LOCKER' }, 300)).json.transfer;
  must(pl.type === 'PETTI_TO_LOCKER' && pl.legs[0] === 'PETTI_TO_CASH' && pl.legs[1] === 'CASH_TO_LOCKER', 'petty → locker with legs');
  const bl = (await T({ account: 'BANK', bankAccountId: bank }, { account: 'LOCKER' }, 100)).json.transfer;
  const lp = (await T({ account: 'LOCKER' }, { account: 'PETTY' }, 50)).json.transfer;
  must(bl.legs && lp.legs && lp.type === 'LOCKER_TO_PETTI', 'bank → locker, locker → petty');
  const direct = (await T({ account: 'DRAWER' }, { account: 'PETTY' }, 10)).json.transfer;
  must(!direct.legs && direct.type === 'CASH_TO_PETTI', 'direct move has no legs');
  const b1 = bal(getShopReports(shop, {}));
  must(b1.drawer - b0.drawer === -10, 'drawer only moves for the direct one ' + JSON.stringify({ b0, b1 }));
  must(b1.locker - b0.locker === -700 + 300 + 100 - 50, 'locker');
  must(b1.petty - b0.petty === -300 + 50 + 10, 'petty');
  must(b1.bank - b0.bank === 700 - 100, 'bank');
  const sum2 = buildDaySummary(shop, day).transfers.find((t) => t.id === `TR:${lb.transferId}`);
  must(sum2 && sum2.legs.length === 2 && sum2.legs[1] === 'CASH_TO_BANK', 'legs in the day file for the office');
  pass('any-account-to-any-account');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack || e); process.exitCode = 1; }
finally { server?.close(); }
