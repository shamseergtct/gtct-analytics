/**
 * Shop admin arranges the kitchen lists (What change? / More of what? / Quick notes);
 * the sales screen gets the same order. New options go to the end. TEST only.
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

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-kord-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19163';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
try {
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin, device: cashier } = await openRoleSessions(config.port, config.testTenantId);
  const lib = async () => (await api('GET', '/v1/kitchen-library?includeInactive=1', admin)).json.library;

  // Make sure each list has a few options.
  for (const n of ['Kali', 'Roll', 'Spicy', 'Well Done']) await api('PUT', '/v1/kitchen-standalone', admin, { name: n });
  for (const n of ['Cheese', 'Onion', 'Tomato']) await api('PUT', '/v1/kitchen-targets', admin, { name: n });
  let L = await lib();
  must(L.standalone.length >= 4 && L.targets.length >= 3 && L.modifiers.length >= 3, 'lists filled');

  // Quick notes: reverse the order.
  const want = L.standalone.map((s) => s.standaloneId).reverse();
  let r = await api('POST', '/v1/kitchen-library/order', cashier, { kind: 'standalone', ids: want });
  must(r.status === 403, 'cashier cannot arrange ' + r.status);
  r = await api('POST', '/v1/kitchen-library/order', admin, { kind: 'standalone', ids: ['nope'] });
  must(r.status === 400, 'unknown id refused');
  r = await api('POST', '/v1/kitchen-library/order', admin, { kind: 'bad', ids: want });
  must(r.status === 400, 'unknown list refused');
  r = await api('POST', '/v1/kitchen-library/order', admin, { kind: 'standalone', ids: want });
  must(r.status === 200, 'admin arranges ' + JSON.stringify(r.json));
  L = await lib();
  must(JSON.stringify(L.standalone.map((s) => s.standaloneId)) === JSON.stringify(want), 'library keeps the new order');
  pass('quick notes arranged (admin only)');

  // Partial list: the moved one goes first, the rest keep their order.
  const last = want[want.length - 1];
  await api('POST', '/v1/kitchen-library/order', admin, { kind: 'standalone', ids: [last] });
  L = await lib();
  must(JSON.stringify(L.standalone.map((s) => s.standaloneId)) === JSON.stringify([last, ...want.slice(0, -1)]), 'partial order');
  pass('partial list keeps the rest');

  // Targets + modifiers: move the last one to the top; the sales menu follows.
  const tIds = L.targets.map((t) => t.targetId);
  const tWant = [tIds[tIds.length - 1], ...tIds.slice(0, -1)];
  must((await api('POST', '/v1/kitchen-library/order', admin, { kind: 'targets', ids: tWant })).status === 200, 'targets saved');
  const mIds = L.modifiers.map((m) => m.modifierId);
  const mWant = [...mIds].reverse();
  must((await api('POST', '/v1/kitchen-library/order', admin, { kind: 'modifiers', ids: mWant })).status === 200, 'modifiers saved');
  L = await lib();
  const tNames = L.targets.filter((t) => t.isActive).map((t) => t.name);
  const mNames = L.modifiers.filter((m) => m.isActive).map((m) => m.name);
  const items = (await api('GET', '/v1/menu-items?includeInactive=0', cashier)).json.menuItems || [];
  const it = items.find((i) => !i.instructionCustomized) || items[0];
  must(it, 'a menu item');
  const iT = it.instructionTargets || []; const iM = it.instructionModifiers || [];
  must(JSON.stringify(iT) === JSON.stringify(tNames), 'sales item targets follow the order ' + JSON.stringify([iT, tNames]));
  must(JSON.stringify(iM) === JSON.stringify(mNames), 'sales item modifiers follow the order ' + JSON.stringify([iM, mNames]));
  pass('sales screen gets the same order');

  // New option goes to the end.
  await api('PUT', '/v1/kitchen-standalone', admin, { name: 'Extra crispy' });
  L = await lib();
  must(L.standalone[L.standalone.length - 1].name === 'Extra crispy', 'new note at the end ' + L.standalone.map((s) => s.name));
  pass('new option goes to the end');

  // Icons: set, kept on rename, cleared, letters refused, cashier refused.
  const spicy = L.standalone.find((x) => x.name === 'Spicy');
  let ir = await api('PUT', '/v1/kitchen-standalone', admin, { standaloneId: spicy.standaloneId, name: 'Spicy', icon: '🌶️' });
  must(ir.status === 200 && ir.json.standalone.icon === '🌶️', 'icon saved ' + JSON.stringify(ir.json));
  ir = await api('PUT', '/v1/kitchen-standalone', admin, { standaloneId: spicy.standaloneId, name: 'Very Spicy' });
  must(ir.json.standalone.icon === '🌶️', 'icon kept on rename');
  ir = await api('PUT', '/v1/kitchen-standalone', admin, { standaloneId: spicy.standaloneId, name: 'Very Spicy', icon: 'hot' });
  must(ir.status === 400, 'letters refused');
  ir = await api('PUT', '/v1/kitchen-targets', cashier, { targetId: L.targets[0].targetId, name: L.targets[0].name, icon: '🧀' });
  must(ir.status === 403, 'cashier cannot set icons');
  ir = await api('PUT', '/v1/kitchen-modifiers', admin, { modifierId: L.modifiers[0].modifierId, name: L.modifiers[0].name, icon: '➖' });
  must(ir.json.modifier.icon === '➖', 'modifier icon');
  L = await lib();
  must(L.standalone.find((x) => x.standaloneId === spicy.standaloneId).icon === '🌶️', 'library returns icon');
  ir = await api('PUT', '/v1/kitchen-standalone', admin, { standaloneId: spicy.standaloneId, name: 'Very Spicy', icon: '' });
  must(ir.json.standalone.icon === '', 'icon cleared');
  pass('icons');

  const audit = getDb().prepare(`SELECT COUNT(*) n FROM audit_events WHERE action = 'kitchen.library.reorder'`).get().n;
  must(audit >= 4, 'reorders audited ' + audit);
  pass('audited');
  console.log(`acceptanceKitchenOrder: ${passed}/6 PASS`);
} catch (err) {
  console.error('FAIL', err.message); process.exitCode = 1;
} finally {
  server?.close();
}
