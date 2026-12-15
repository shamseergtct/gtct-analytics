/**
 * Token 100 (shop, 14 Dec): items added by Edit order, bill printed without the kitchen,
 * order saved again → the kitchen never got the new items; kitchen reprint printed the
 * first copy only. TEST only.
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-kedit-'));
process.env.GTCT_LOCAL_DATA_DIR = root;
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19096';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0; let seq = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
const sid = (t) => `ke-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin } = await openRoleSessions(config.port, config.testTenantId);
  const db = getDb();
  const L = (q) => ({ itemId: 'item_chicken_burger', quantity: q });
  const o = (await api('POST', '/v1/test-orders', admin, { submissionId: sid('o'), orderType: 'TAKEAWAY', lines: [L(4)] })).json.order;
  const kitchen = () => db.prepare(`SELECT job_id, ticket_revision rev, is_reprint, payload_snapshot FROM print_jobs WHERE order_id = ? AND job_type = 'KITCHEN' ORDER BY created_at, rowid`).all(o.order_id)
    .map((j) => ({ id: j.job_id, rev: j.rev, reprint: j.is_reprint, items: JSON.parse(j.payload_snapshot).items.map((i) => `${i.name}x${i.quantity}`).join(',') }));
  const edit = (lines) => api('POST', '/v1/test-orders', admin, { submissionId: sid('e'), orderId: o.order_id, orderNumber: o.order_number, orderType: 'TAKEAWAY', lines, deferPrint: true });
  must(kitchen().length === 1, 'first kitchen ticket');
  const first = kitchen()[0];

  // Edit order: add ×5, ×4, ×2 — "Print now?" → Bill only (as at the shop).
  let r = await edit([L(4), L(5), L(4), L(2)]);
  must(r.status === 200, 'edit saved');
  r = await api('POST', `/v1/orders/${o.order_id}/print-now`, admin, { bill: true });
  must(r.status === 200 && kitchen().length === 1, 'bill only: no kitchen yet');

  // Kitchen reprint from details: the order as it is now, not the first copy.
  db.prepare(`UPDATE print_jobs SET status = 'DISPATCHED' WHERE order_id = ?`).run(o.order_id); // printed, as at the shop
  r = await api('POST', `/v1/print-jobs/${first.id}/reprint`, admin, {});
  must(r.status === 200 || r.status === 201, 'reprint ' + r.status + ' ' + JSON.stringify(r.json));
  const re = kitchen().find((k) => k.reprint === 1);
  const burger = (q) => `Chicken Burgerx${q}`;
  must(re && re.items.split(',').length === 4 && re.items.includes(burger(5)) && re.items.includes(burger(2)), 'reprint has all current items: ' + JSON.stringify(re));
  pass('kitchen-reprint-is-current-order');

  // Saved again (nothing new) → "Print now?" Kitchen + Bill: the waiting ×5, ×4, ×2 must reach the kitchen.
  r = await edit([L(4), L(5), L(4), L(2)]);
  must(r.status === 200, 'second save');
  r = await api('POST', `/v1/orders/${o.order_id}/print-now`, admin, { kitchen: true, bill: true });
  const change = kitchen().filter((k) => !k.reprint && k.rev > 1);
  must(change.length === 1, 'one kitchen change ticket ' + JSON.stringify(kitchen()));
  const ch = change[0].items.split(',').sort().join(',');
  must(ch === [burger(2), burger(4), burger(5)].sort().join(','), 'change ticket has the waiting items: ' + change[0].items);
  must(!r.json.kitchenNote, 'no "nothing new" note');
  pass('second-save-keeps-waiting-kitchen-changes');

  // After the kitchen printed, the base moves on: a new add prints only the new item.
  r = await edit([L(4), L(5), L(4), L(2), L(1)]);
  r = await api('POST', `/v1/orders/${o.order_id}/print-now`, admin, { kitchen: true });
  const last = kitchen().filter((k) => !k.reprint).pop();
  must(last.items === burger(1), 'only the newest item: ' + last.items);
  pass('base-moves-after-kitchen-print');

  // Nothing new for the kitchen: said, not silent.
  r = await edit([L(4), L(5), L(4), L(2), L(1)]);
  const n = kitchen().length;
  r = await api('POST', `/v1/orders/${o.order_id}/print-now`, admin, { kitchen: true });
  must(kitchen().length === n && /No new items/.test(r.json.kitchenNote || ''), 'nothing new note: ' + JSON.stringify(r.json));
  pass('nothing-new-is-said');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack || e); process.exitCode = 1; }
finally { server?.close(); }
