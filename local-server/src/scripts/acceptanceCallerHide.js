/**
 * Recent calls: ✕ on a line hides it from the list (the call is kept); a hidden ringing
 * call stops ringing. TEST only.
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

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-chide-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19167';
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
  const { admin } = await openRoleSessions(config.port, config.testTenantId);
  const a = (await api('POST', '/v1/caller-id/incoming', admin, { phone: '33450414', source: 'manual' })).json.call;
  const b = (await api('POST', '/v1/caller-id/incoming', admin, { phone: '36565963', source: 'manual' })).json.call;
  let list = (await api('GET', '/v1/caller-id/calls?recent=1', admin)).json;
  must(list.recent.length === 2 && list.recentCount === 2 && list.active.some((p) => p.call.callId === b.callId), 'two calls, b ringing');
  let r = await api('POST', '/v1/caller-id/clear', admin, { callId: b.callId, as: 'hidden' });
  must(r.status === 200, 'hide ' + JSON.stringify(r.json));
  list = (await api('GET', '/v1/caller-id/calls?recent=1', admin)).json;
  must(list.recent.length === 1 && list.recent[0].call.callId === a.callId && list.recentCount === 1, 'hidden from Recent');
  must(!list.active.some((p) => p.call.callId === b.callId), 'hidden ringing call stops ringing');
  pass('✕ hides a line from Recent calls');
  const kept = JSON.parse(getDb().prepare("SELECT value FROM meta WHERE key LIKE 'gtct.caller_id.calls.v1%' LIMIT 1").get()?.value || '[]');
  must(kept.some((c) => c.id === b.callId && c.hidden), 'call kept with hidden flag');
  pass('call itself is kept');
  r = await api('POST', '/v1/caller-id/clear', admin, { callId: a.callId, as: 'used' });
  list = (await api('GET', '/v1/caller-id/calls?recent=1', admin)).json;
  must(list.recent[0].call.status === 'used', 'used still works');
  pass('used / dismissed unchanged');
  console.log(`acceptanceCallerHide: ${passed}/3 PASS`);
} catch (err) {
  console.error('FAIL', err.message); process.exitCode = 1;
} finally {
  server?.close();
}
