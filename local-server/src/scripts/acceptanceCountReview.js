/**
 * Office question about a money count, answered at the shop: correct the closing count, add a missing
 * pay out / transfer into that closed shift, accept a difference. Only for a shift the office asked about. TEST only.
 */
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
import { buildDayFile } from '../services/cloudDayClose.js';
import { applyOfficePull } from '../services/officeSync.js';
import { countsForDay } from '../services/shiftCounts.js';
import { sendPendingCountReplies } from '../services/countReview.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-cr-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19131';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `cr-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb(); const shop = config.testTenantId;
  const bank = (await api('POST', '/v1/bank-accounts', admin, { displayName: 'Benefit', bankName: 'B', accountType: 'OPERATIONAL', isActive: true })).json.account.accountId;
  // Cash sale (opens the shift).
  const o = (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [{ itemId: 'item_chicken_burger', quantity: 3 }] })).json.order;
  await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), cashCents: o.total_cents, bankCents: 0, creditCents: 0, currencyCode: o.currency_code, printCashier: false });
  const shift = (await api('GET', '/v1/business-shift', admin)).json.active;
  const day = shift.businessDate;
  const BANK = `BANK:${bank}`;

  // Opening amounts: drawer 10.000, rest 0.
  const openForm = (await api('GET', '/v1/shift-counts/form?kind=OPEN', admin)).json;
  let r = await api('POST', '/v1/shift-counts', admin, { kind: 'OPEN', lines: openForm.accounts.map((a) => ({ key: a.key, cents: a.key === 'DRAWER' ? 10000 : 0, note: a.key === 'DRAWER' ? 'start' : '' })) });
  must(r.status === 200, 'opening saved ' + JSON.stringify(r.json));
  const expDrawer = 10000 + o.total_cents;
  // Closing count: drawer short by 2.500 + a missing 1.000 pay out; bank 0.
  const closeForm = (await api('GET', '/v1/shift-counts/form?kind=CLOSE', admin)).json;
  const counted = expDrawer - 3500;
  r = await api('POST', '/v1/shift-counts', admin, { kind: 'CLOSE', lines: closeForm.accounts.map((a) => ({ key: a.key, cents: a.key === 'DRAWER' ? counted : 0 })) });
  must(r.status === 200, 'close saved');
  await api('POST', '/v1/business-shift/close', admin, { shiftId: shift.shiftId, confirm: true });
  const exp = () => countsForDay(shop, day, (s) => getShopReports(shop, { from: day, to: day, shiftId: s })).find((x) => x.shiftId === shift.shiftId);
  must(exp().expected.DRAWER === expDrawer, `expected drawer ${exp().expected.DRAWER} vs ${expDrawer}`);

  // No office question yet → nothing can be changed.
  r = await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin);
  must(r.status === 403 && r.json.code === 'NO_OFFICE_ALERT', 'needs an office alert ' + JSON.stringify(r.json));
  r = await api('POST', '/v1/payouts', admin, { submissionId: sid('x'), kind: 'OTHER', totalCents: 1000, forShiftId: shift.shiftId, parts: [{ account: 'CASH', amountCents: 1000 }] });
  must(r.status === 403, 'no late payout without office alert');
  pass('only-shifts-the-office-asked-about');

  // Office asks.
  applyOfficePull(shop, { from: '2000-01-01', dates: {}, entries: [], alerts: [{ shiftId: shift.shiftId, businessDate: day, status: 'OPEN',
    lines: ['Closing · Drawer cash: −3.500'], thread: [{ from: 'OFFICE', text: 'please verify this variation', at: Date.now() }] }] });
  must((await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, cashier)).status === 403, 'cashier cannot open');
  let form = (await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin)).json;
  let drawer = form.accounts.find((a) => a.key === 'DRAWER');
  must(drawer.countedCents === counted && drawer.expectedCents === expDrawer && drawer.diffCents === -3500, 'review shows the difference ' + JSON.stringify(drawer));
  must(form.alertLines[0].includes('Drawer') && form.types.length === 5, 'alert lines + types');
  pass('review-form');

  // 2. Missing pay out, added later into the closed shift.
  r = await api('POST', '/v1/payouts', admin, { submissionId: sid('x'), kind: 'OTHER', totalCents: 1000, note: 'gas cylinder', forShiftId: shift.shiftId, parts: [{ account: 'CASH', amountCents: 1000 }] });
  must(r.status < 300 && r.json.payout.businessDate === day && r.json.payout.addedLaterAt, 'late payout saved ' + day + ' ' + r.status);
  form = (await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin)).json;
  drawer = form.accounts.find((a) => a.key === 'DRAWER');
  must(drawer.expectedCents === expDrawer - 1000 && drawer.diffCents === -2500, 'expected includes the late payout ' + JSON.stringify(drawer));
  // Missing transfer: drawer → bank 0.000? (bank was counted 0) — late transfer bank → drawer is not possible; drawer → bank 0.500.
  r = await api('POST', '/v1/transfers', admin, { submissionId: sid('t'), from: { account: 'DRAWER' }, to: { account: 'BANK', bankAccountId: bank }, amountCents: 500, forShiftId: shift.shiftId });
  must(r.status < 300 && r.json.transfer.addedLaterAt && r.json.transfer.businessDate === day, 'late transfer saved ' + JSON.stringify(r.json));
  form = (await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin)).json;
  must(form.accounts.find((a) => a.key === 'DRAWER').diffCents === -2000 && form.accounts.find((a) => a.key === BANK).diffCents === -500, 'transfer moves both expected');
  pass('missing-payout-and-transfer');

  // 1. Correct the count: bank was really 0.500 (forgot to count).
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/correct`, admin, { lines: [{ key: BANK, cents: 500 }], reason: '' });
  must(r.status === 400 && r.json.code === 'REASON_REQUIRED', 'reason needed');
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/correct`, admin, { lines: [{ key: BANK, cents: 500 }], reason: 'Bank slip found' });
  must(r.status === 200 && r.json.changes.length === 1 && r.json.text.includes('Bank slip found') && r.json.text.includes('→'), 'count corrected ' + JSON.stringify(r.json));
  form = (await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin)).json;
  must(form.accounts.find((a) => a.key === BANK).diffCents === 0 && form.corrections.length === 1 && form.corrections[0].before.find((l) => l.key === BANK).cents === 0, 'history kept');
  pass('correct-count');

  // 3. Accept the remaining drawer difference (−2.000, lost).
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/accept`, admin, { items: [{ key: BANK, type: 'LOST', reason: 'x y z' }] });
  must(r.status === 409 && r.json.code === 'NO_DIFFERENCE', 'no difference → refused');
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/accept`, admin, { items: [{ key: 'DRAWER', type: 'LOST', reason: '' }] });
  must(r.status === 400, 'reason needed');
  r = await api('POST', `/v1/count-alerts/${shift.shiftId}/accept`, admin, { items: [{ key: 'DRAWER', type: 'LOST', reason: 'Change given twice' }] });
  must(r.status === 200 && r.json.items[0].cents === -2000, 'difference accepted ' + JSON.stringify(r.json));
  const e = exp();
  must(e.expected.DRAWER === counted && e.differences[0].type === 'LOST', 'counted = expected now');
  form = (await api('GET', `/v1/count-alerts/${shift.shiftId}/review`, admin)).json;
  must(form.accounts.every((a) => !a.diffCents) && form.accepted.length === 1, 'nothing left');
  pass('accept-difference');

  // Day file for the office: late entries marked, differences listed, expected matches.
  const file = buildDayFile(shop, day);
  const fs1 = JSON.stringify(file);
  must(fs1.includes('"addedLaterAt"') && fs1.includes('"differences"') && fs1.includes('Change given twice'), 'day file has late entries + differences');
  // Day queued to send again.
  must(db.prepare(`SELECT status FROM cloud_outbox WHERE kind = 'DAY' AND ref = ?`).get(day)?.status === 'PENDING', 'day queued again');
  pass('day-file-and-resend');

  // Not linked to Analytics here → answers wait in the outbox and show as waiting in the thread.
  const waiting = db.prepare(`SELECT COUNT(*) AS n FROM count_reply_outbox WHERE status = 'PENDING'`).get().n;
  must(waiting === 4, `4 answers waiting (${waiting})`);
  const al = (await api('GET', '/v1/count-alerts', admin)).json.alerts[0];
  must(al.thread.filter((t) => t.from === 'SHOP' && t.pending).length === 4, 'thread shows waiting answers');
  // Back online: sent in order; a closed alert is dropped.
  const sent = [];
  let fail = false;
  const post = async (url, h, body) => { if (fail) throw new Error('The office has closed this alert.'); sent.push(JSON.parse(body)); return {}; };
  await sendPendingCountReplies(config, { url: 'x', headers: {}, clientId: 'c1' }, { post, syncUrl: (u, a) => a });
  must(sent.length === 4 && sent[0].text.startsWith('Added later') && sent[3].text.startsWith('Accepted difference'), 'sent in order ' + JSON.stringify(sent.map((s) => s.text.slice(0, 20))));
  must(db.prepare(`SELECT COUNT(*) AS n FROM count_reply_outbox WHERE status = 'PENDING'`).get().n === 0, 'outbox empty');
  pass('answers-sent-when-online');

  // Audit trail.
  const acts = db.prepare(`SELECT action FROM audit_events WHERE action IN ('payout.create_later','transfer.create_later','count.correct','count.accept_difference')`).all().map((x) => x.action);
  must(acts.length === 4, 'audited ' + acts.join(','));
  pass('audited');
  console.log(JSON.stringify({ ok: true, passed }));
} finally {
  server?.close();
}
