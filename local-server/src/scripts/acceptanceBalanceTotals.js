/** Payment row (order_payment_balances) follows the bill total after an edit. TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-bal-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19097';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `bt-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb();
  const L = (q) => ({ itemId: 'item_chicken_burger', quantity: q });
  const o = (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [L(2)] })).json.order;
  await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), cashCents: o.total_cents, bankCents: 0, creditCents: 0, currencyCode: o.currency_code, printCashier: false });
  const row = () => db.prepare(`SELECT order_total_cents t, paid_cents p, balance_cents b, payment_status s FROM order_payment_balances WHERE order_id = ?`).get(o.order_id);
  must(row().t === o.total_cents && row().s === 'PAID', 'paid row ' + JSON.stringify(row()));

  // Edit: one more burger → the row follows the new total (part paid now).
  const r = await api('POST', '/v1/test-orders', admin, { submissionId: sid('e'), orderId: o.order_id, orderNumber: o.order_number, orderType: 'TAKEAWAY', lines: [L(3)] });
  must(r.status === 200, 'edit ' + r.status + ' ' + JSON.stringify(r.json));
  const t3 = db.prepare(`SELECT total_cents FROM orders WHERE order_id = ?`).get(o.order_id).total_cents;
  must(row().t === t3 && row().b === t3 - o.total_cents && row().s === 'UNPAID', 'after edit ' + JSON.stringify(row()) + ' total ' + t3);
  pass('edit-updates-payment-row');

  // Paying the rest: total stays the bill's.
  await api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), cashCents: t3 - o.total_cents, bankCents: 0, creditCents: 0, currencyCode: o.currency_code, printCashier: false });
  must(row().t === t3 && row().b === 0 && row().s === 'PAID', 'after paying the rest ' + JSON.stringify(row()));
  pass('payment-keeps-bill-total');

  // Repair of an old stale row (as found in the shop data).
  db.prepare(`UPDATE order_payment_balances SET order_total_cents = 1 WHERE order_id = ?`).run(o.order_id);
  const { up } = await import('../db/migrations/087_payment_balance_totals.js');
  up(db);
  must(row().t === t3 && row().s === 'PAID', 'repaired ' + JSON.stringify(row()));
  pass('repair-old-rows');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack || e); process.exitCode = 1; }
finally { server?.close(); }
