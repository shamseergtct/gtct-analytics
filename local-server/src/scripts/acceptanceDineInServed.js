/**
 * Dine in on the Orders board: "Served" (like Collected for takeaway).
 * Served + paid → Done; served + unpaid → Ready until paid; To pending undoes it;
 * adding items after serving puts it back to Pending. TEST only.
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

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-dine-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19166';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `dine-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const dine = async () => {
    const r = await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'DINE_IN', fulfillment: { tableNumber: '1' }, lines: [{ itemId: 'item_chicken_burger', quantity: 1 }] });
    must(r.status === 201, 'dine order ' + JSON.stringify(r.json));
    return r.json.order;
  };
  const mon = async (o) => (await api('GET', `/v1/order-monitor/${o.order_id}`, admin)).json.order;
  const lane = async (o) => {
    const b = (await api('GET', `/v1/order-monitor?period=shift&summary=1&pageSize=80`, admin)).json;
    return b.orders.find((x) => x.orderId === o.order_id)?.boardLane;
  };
  const pay = (o) => api('POST', `/v1/orders/${o.order_id}/payment-allocations`, admin, { submissionId: sid('p'), creditCents: 0, currencyCode: o.currency_code, printCashier: false, cashCents: o.total_cents, bankCents: 0 });

  // Unpaid table: Served → Ready (served · unpaid), then paid → Done.
  const a = await dine();
  let m = await mon(a);
  must(m.dispatch.canMarkReady && m.dispatch.status === 'AWAITING_SERVICE', 'can mark served ' + JSON.stringify(m.dispatch));
  must(await lane(a) === 'pending', 'starts pending');
  let r = await api('POST', `/v1/order-monitor/${a.order_id}/ready`, admin, { expectedRevision: m.dispatch.revision });
  must(r.status < 300 && r.json.status === 'SERVED', 'served ' + JSON.stringify(r.json));
  m = await mon(a);
  must(m.dispatch.ready && m.dispatch.status === 'SERVED' && m.operationalStatus === 'SERVED', 'stored as served');
  must(await lane(a) === 'ready', 'served + unpaid = Ready');
  must((await pay(a)).status < 300, 'pay');
  must(await lane(a) === 'done', 'served + paid = Done');
  pass('served unpaid → Ready, paid → Done');

  // Paid first, then Served → Done straight away. Cashier allowed.
  const b = await dine();
  must((await pay(b)).status < 300, 'pay b');
  must(await lane(b) === 'pending', 'paid but not served stays Pending');
  m = await mon(b);
  r = await api('POST', `/v1/order-monitor/${b.order_id}/ready`, cashier, { expectedRevision: m.dispatch.revision });
  must(r.status < 300, 'cashier marks served ' + JSON.stringify(r.json));
  must(await lane(b) === 'done', 'paid + served = Done');
  pass('paid then served → Done (cashier)');

  // Undo: To pending.
  m = await mon(b);
  must(m.dispatch.canUnmarkReady, 'can undo');
  r = await api('POST', `/v1/order-monitor/${b.order_id}/unready`, admin, { expectedRevision: m.dispatch.revision });
  must(r.status < 300 && r.json.status === 'AWAITING_SERVICE', 'undo ' + JSON.stringify(r.json));
  must(await lane(b) === 'pending', 'back to pending');
  pass('To pending undoes Served');

  // Adding an item after serving puts the table back to Pending (new food to serve).
  const c = await dine();
  m = await mon(c);
  await api('POST', `/v1/order-monitor/${c.order_id}/ready`, admin, { expectedRevision: m.dispatch.revision });
  must(await lane(c) === 'ready', 'served');
  const before = getDb().prepare('SELECT updated_at FROM orders WHERE order_id = ?').get(c.order_id).updated_at;
  getDb().prepare('UPDATE orders SET updated_at = ? WHERE order_id = ?').run(new Date(Date.parse(before) + 1000).toISOString(), c.order_id);
  must(await lane(c) === 'pending', 'edited after serving → Pending again');
  pass('edit after Served → Pending again');

  const audits = getDb().prepare(`SELECT action FROM audit_events WHERE action IN ('order.dispatch.served','order.dispatch.unserved')`).all().map((x) => x.action);
  must(audits.filter((x) => x === 'order.dispatch.served').length === 3 && audits.includes('order.dispatch.unserved'), 'audited ' + audits);
  pass('audited');
  console.log(`acceptanceDineInServed: ${passed}/5 PASS`);
} catch (err) {
  console.error('FAIL', err.message); process.exitCode = 1;
} finally {
  server?.close();
}
