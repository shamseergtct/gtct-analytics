/** Money window: edit a payout while its shift is open; hide an office alert; payouts by date. TEST only. */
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

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-me-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19097';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `me-${t}-${++seq}-xxxx`;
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

  applyOfficePull(shop, { from: '2000-01-01', dates: {}, entries: [], dues: { version: 1, asOf: day, suppliers: [{ id: 's1', code: 'S-1', name: 'Gulf Poultry', balance: 10 }], staff: [{ id: 'e1', code: 'E-1', name: 'Rashid', balance: 0 }] } });
  const pay = (body) => api('POST', '/v1/payouts', admin, { submissionId: sid('x'), note: '', ...body });
  const edit = (id, body, who = admin) => api('POST', `/v1/payouts/${id}/edit`, who, body);

  // 1. Edit while the shift is open: amount, accounts, what for, note; audited before / after.
  let r = await pay({ kind: 'PURCHASE', totalCents: 1850, note: 'korion', parts: [{ account: 'CASH', amountCents: 1850 }] });
  const q = r.json.payout;
  must(q.editable === true, 'open shift → editable');
  must((await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2000, parts: [{ account: 'CASH', amountCents: 2000 }] }, cashier)).status === 403, 'cashier cannot edit');
  r = await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2000, parts: [{ account: 'CASH', amountCents: 1500 }] });
  must(r.status === 400 && r.json.code === 'PARTS_MISMATCH', 'accounts must add up');
  r = await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2500, note: 'korion 2 kg', parts: [{ account: 'CASH', amountCents: 1000 }, { account: 'BANK', bankAccountId: bank, amountCents: 1500 }] });
  must(r.status === 200 && r.json.payout.totalCents === 2500 && r.json.payout.kind === 'EXPENSE' && r.json.payout.note === 'korion 2 kg' && r.json.payout.parts.length === 2 && r.json.payout.payoutNo === q.payoutNo, 'edited ' + JSON.stringify(r.json));
  const aud = db.prepare(`SELECT detail_json FROM audit_events WHERE action = 'payout.edit' AND entity_id = ?`).get(q.payoutId);
  const det = JSON.parse(aud.detail_json);
  must(det.before.totalCents === 1850 && det.after.totalCents === 2500 && det.before.kind === 'PURCHASE', 'audit before / after');
  let rep = getShopReports(shop, {});
  must(rep.payouts.cashCents === 1000 && rep.payouts.bankCents === 1500, 'balances follow the edit');
  pass('edit-open-shift');

  // 2. Pay out: who it was paid to stays; salary month and bill no. can change; photo once.
  r = await pay({ payType: 'SUPPLIER', partyId: 's1', billNo: 'A1', totalCents: 500, parts: [{ account: 'CASH', amountCents: 500 }] });
  const sp = r.json.payout;
  r = await edit(sp.payoutId, { kind: 'OTHER', partyId: 'e1', billNo: 'A2', totalCents: 600, parts: [{ account: 'CASH', amountCents: 600 }] });
  must(r.status === 200 && r.json.payout.payTo.id === 's1' && r.json.payout.kind === 'PURCHASE' && r.json.payout.billNoGiven === 'A2', 'party and kind kept, bill no. changed');
  r = await pay({ payType: 'SALARY', partyId: 'e1', payMonth: '2026-11', totalCents: 9000, parts: [{ account: 'CASH', amountCents: 9000 }] });
  const sal = r.json.payout;
  r = await edit(sal.payoutId, { payMonth: '2026-13', totalCents: 9000, parts: [{ account: 'CASH', amountCents: 9000 }] });
  must(r.status === 400, 'bad month refused');
  r = await edit(sal.payoutId, { payMonth: '2026-10', totalCents: 9000, parts: [{ account: 'CASH', amountCents: 9000 }] });
  must(r.status === 200 && r.json.payout.payMonth === '2026-10', 'salary month changed');
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');
  r = await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2500, parts: [{ account: 'CASH', amountCents: 1000 }, { account: 'BANK', bankAccountId: bank, amountCents: 1500 }], pages: [{ contentType: 'image/jpeg', name: 'b.jpg', data: jpg }] });
  must(r.status === 200 && r.json.payout.docId, 'photo added ' + JSON.stringify(r.json));
  r = await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2500, parts: [{ account: 'CASH', amountCents: 1000 }, { account: 'BANK', bankAccountId: bank, amountCents: 1500 }], pages: [{ contentType: 'image/jpeg', name: 'b.jpg', data: jpg }] });
  must(r.status === 409 && r.json.code === 'HAS_PHOTO', 'second photo refused');
  pass('edit-pay-out');

  // 3. Cancelled or posted by the office → not editable.
  r = await pay({ kind: 'OTHER', totalCents: 100, parts: [{ account: 'CASH', amountCents: 100 }] });
  const c = r.json.payout;
  await api('POST', `/v1/payouts/${c.payoutId}/cancel`, admin, { reason: 'wrong' });
  r = await edit(c.payoutId, { kind: 'OTHER', totalCents: 200, parts: [{ account: 'CASH', amountCents: 200 }] });
  must(r.status === 409 && r.json.code === 'CANCELLED', 'cancelled not editable');
  db.prepare(`UPDATE pos_payouts SET details_status = 'COMPLETE' WHERE payout_id = ?`).run(sal.payoutId);
  must((await edit(sal.payoutId, { payMonth: '2026-11', totalCents: 9000, parts: [{ account: 'CASH', amountCents: 9000 }] })).json.code === 'POSTED', 'posted not editable');
  let list = (await api('GET', '/v1/payouts', admin)).json.payouts;
  must(list.find((p) => p.payoutId === sal.payoutId).editable === false && list.find((p) => p.payoutId === c.payoutId).editable === false
    && list.find((p) => p.payoutId === q.payoutId).editable === true, 'editable flags');
  pass('not-editable-when-cancelled-or-posted');

  // 4. Shift closed → the day went to the office: no edit (cancel and enter again).
  await api('POST', '/v1/business-shift/close', admin, { shiftId: shift.shiftId, confirm: true });
  r = await edit(q.payoutId, { kind: 'EXPENSE', totalCents: 2500, parts: [{ account: 'CASH', amountCents: 2500 }] });
  must(r.status === 409 && r.json.code === 'SHIFT_CLOSED', 'closed shift → no edit ' + JSON.stringify(r.json));
  list = (await api('GET', '/v1/payouts', admin)).json.payouts;
  must(list.every((p) => p.editable === false), 'nothing editable after close');
  pass('no-edit-after-close');

  // 5. Payouts by date: from / to.
  const next = new Date(Date.parse(day) + 86400e3).toISOString().slice(0, 10);
  await api('POST', '/v1/business-shift/open', admin, { businessDate: next });
  await pay({ kind: 'OTHER', totalCents: 300, parts: [{ account: 'CASH', amountCents: 300 }] });
  const byDay = async (f, t) => (await api('GET', `/v1/payouts?from=${f}&to=${t}`, admin)).json.payouts;
  must((await byDay(next, next)).length === 1 && (await byDay(day, day)).length === 4 && (await byDay(day, next)).length === 5, 'date filter');
  pass('payouts-by-date');

  // 6. Office alert: hide on this POS; it shows again when the office writes.
  const t0 = Date.now();
  const alert = (thread) => applyOfficePull(shop, { from: '2000-01-01', dates: {}, entries: [], alerts: [{ shiftId: shift.shiftId, businessDate: day, status: 'OPEN', lines: ['Closing · Drawer cash: −32.500'], thread }] });
  alert([{ from: 'OFFICE', text: 'why like this', at: t0 }, { from: 'SHOP', text: 'my mistake', at: t0 + 1000 }]);
  let al = (await api('GET', '/v1/count-alerts', admin)).json.alerts;
  must(al.length === 1 && al[0].hidden === false && al[0].waiting === false, 'shown, answered');
  must((await api('POST', `/v1/count-alerts/${shift.shiftId}/hide`, cashier, {})).status === 403, 'cashier cannot hide');
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/hide`, admin, {});
  must(r.status === 200 && r.json.alert.hidden === true, 'hidden');
  alert([{ from: 'OFFICE', text: 'why like this', at: t0 }, { from: 'SHOP', text: 'my mistake', at: t0 + 1000 }]);
  al = (await api('GET', '/v1/count-alerts', admin)).json.alerts;
  must(al[0].hidden === true && al[0].waiting === false, 'stays hidden after the next office check');
  alert([{ from: 'OFFICE', text: 'why like this', at: t0 }, { from: 'SHOP', text: 'my mistake', at: t0 + 1000 }, { from: 'OFFICE', text: 'please send the slip', at: t0 + 5000 }]);
  al = (await api('GET', '/v1/count-alerts', admin)).json.alerts;
  must(al[0].hidden === false && al[0].waiting === true, 'office wrote again → shown and waiting');
  must((await api('POST', '/v1/count-alerts/nope_1234/hide', admin, {})).status === 404, 'unknown alert');
  pass('hide-office-alert');
  void listBills; void dueDateIn; void buildDaySummary; void buildDayFile; void pullOfficeEntries;
  console.log(`${passed} passed`);
} catch (e) {
  console.error('FAIL', e.stack || e.message);
  process.exitCode = 1;
} finally {
  server?.close();
}
