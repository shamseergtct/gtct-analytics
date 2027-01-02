/**
 * Orders list / board: Payment filter (tick one or more). A split bill shows under each way
 * it was paid (Cash + Benefit → Cash, Bank, Benefit, Multiple). TEST only.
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

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-payf-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19165';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `payf-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb();
  const mkBank = async (n) => (await api('POST', '/v1/bank-accounts', admin, { displayName: n, bankName: n, accountType: 'OPERATIONAL', isActive: true })).json.account.accountId;
  const benefit = await mkBank('Benefit'); const bbk = await mkBank('BBK');
  const newOrder = async () => (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [{ itemId: 'item_chicken_burger', quantity: 1 }] })).json.order;
  const pay = async (o, body) => {
    const r = await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), creditCents: 0, currencyCode: o.currency_code, printCashier: false, ...body });
    must(r.status < 300, 'pay ' + JSON.stringify(r.json));
  };
  const unpaid = await newOrder();
  const cash = await newOrder(); await pay(cash, { cashCents: cash.total_cents, bankCents: 0 });
  const ben = await newOrder(); await pay(ben, { cashCents: 0, bankCents: ben.total_cents, bankAccountId: benefit });
  const bb = await newOrder(); await pay(bb, { cashCents: 0, bankCents: bb.total_cents, bankAccountId: bbk });
  const split = await newOrder(); await pay(split, { cashCents: 500, bankCents: split.total_cents - 500, bankAccountId: benefit });
  const part = await newOrder();
  const pr = await api('POST', `/v1/orders/${part.order_id}/payment-allocations`, admin, { submissionId: sid('p'), creditCents: 0, currencyCode: part.currency_code, printCashier: false, cashCents: 300, bankCents: 0 });
  const partialWorks = pr.status < 300;
  const gone = await newOrder();
  const upd = db.prepare('SELECT updated_at FROM orders WHERE order_id = ?').get(gone.order_id).updated_at;
  const vr = await api('POST', `/v1/orders/${gone.order_id}/void`, admin, { reason: 'Customer cancelled', confirmWord: 'VOID', expectedUpdatedAt: upd, refundCashCents: 0, refundBankCents: 0, refundStoreCreditCents: 0 });
  must(vr.status < 300, 'void ' + JSON.stringify(vr.json));

  const list = async (pay, extra = '') => (await api('GET', `/v1/order-register?period=shift${extra.includes('pageSize') ? '' : '&pageSize=40'}${pay ? `&pay=${encodeURIComponent(pay)}` : ''}${extra}`, admin)).json;
  const ids = (r) => new Set(r.orders.map((o) => o.orderId));
  const same = (r, want) => { const got = ids(r); return got.size === want.length && want.every((o) => got.has(o.order_id)); };

  let r = await list('CASH');
  must(same(r, [cash, split, ...(partialWorks ? [part] : [])]), 'CASH = cash + split (+ part-paid cash) ' + [...ids(r)]);
  r = await list(`BANK:${benefit}`);
  must(same(r, [ben, split]), 'Benefit = benefit + split');
  r = await list('BANK');
  must(same(r, [ben, bb, split]), 'Bank (any)');
  r = await list('MULTI');
  must(same(r, [split]), 'Multiple = split only');
  pass('split bill under each way it was paid');

  r = await list('UNPAID');
  must(same(r, [unpaid]), 'Unpaid only the unpaid one ' + [...ids(r)]);
  r = await list('VOID');
  must(same(r, [gone]), 'Void');
  if (partialWorks) {
    r = await list('PARTIAL');
    must(same(r, [part]), 'Partial');
  }
  pass('unpaid / partial / void' + (partialWorks ? '' : ' (partial pay not allowed here — skipped)'));

  r = await list(`UNPAID,BANK:${bbk}`);
  must(same(r, [unpaid, bb]), 'several ticked = any of them');
  must(r.total === 2 && r.payTotals.orders === 2, 'total matches');
  must(r.payTotals.billCents === unpaid.total_cents + bb.total_cents, 'bill total');
  must(r.payTotals.wayCents === bb.total_cents, 'received by BBK');
  r = await list(`CASH,BANK:${benefit}`);
  must(r.payTotals.wayCents === cash.total_cents + ben.total_cents + split.total_cents + (partialWorks ? 300 : 0), 'cash + Benefit received, split counted once in money ' + r.payTotals.wayCents);
  pass('tick several + totals');

  // Paging with a filter: 1 per page.
  const p1 = await list('BANK', '&pageSize=1&page=1'); const p3 = await list('BANK', '&pageSize=1&page=3');
  must(p1.total === 3 && p1.orders.length === 1 && p3.orders.length === 1 && p1.orders[0].orderId !== p3.orders[0].orderId, 'paging');
  // Counts for the dropdown, plus bank names.
  const c = await list('', '&payCounts=1&pageSize=1');
  must(c.payCounts.CASH >= 2 && c.payCounts.MULTI === 1 && c.payCounts[`BANK:${benefit}`] === 2 && c.payCounts.VOID === 1 && c.payCounts.UNPAID === 1, 'counts ' + JSON.stringify(c.payCounts));
  must(c.bankAccounts.some((b) => b.accountId === benefit && b.name === 'Benefit'), 'bank names for the dropdown');
  must((await list('')).total >= 7 && (await list('nonsense')).total >= 7, 'no/unknown filter = everything');
  // Board (summary mode) honours the filter too.
  const b = (await api('GET', `/v1/order-monitor?period=shift&summary=1&pay=MULTI`, admin)).json;
  must(b.total === 1 && b.orders[0].orderId === split.order_id && b.payTotals.orders === 1, 'board filtered ' + JSON.stringify([b.total, b.payTotals]));
  pass('paging, counts, board');
  console.log(`acceptanceOrderPayFilter: ${passed}/4 PASS`);
} catch (err) {
  console.error('FAIL', err.message); process.exitCode = 1;
} finally {
  server?.close();
}
