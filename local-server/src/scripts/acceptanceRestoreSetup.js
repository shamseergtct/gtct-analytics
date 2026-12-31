/**
 * New PC / replaced tablet: first-run setup restores a GTCT backup file (.sqlite) instead of starting empty.
 * And: a tablet queues one cloud backup per closed business day. TEST only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, closeDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { bootstrapPilotSetup, getPilotSetupStatus } from '../services/pilotSetup.js';
import { queueDailyBackup } from '../services/cloudDayClose.js';
import { markTestDatabaseIdentity } from '../operatingMode.js';

for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19151';
let passed = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }

function post(port, pathName, body, type = 'application/octet-stream') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'POST', headers: { 'Content-Type': type, 'Content-Length': body.length, Origin: `http://127.0.0.1:${port}`, Referer: `http://127.0.0.1:${port}/` } }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { let json = {}; try { json = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}

// ---- The old shop (A): set up, with an Admin and a menu; take its backup file.
const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-rsA-'));
process.env.GTCT_LOCAL_DATA_DIR = dirA;
process.env.GTCT_TEST_BACKUP_DIR = path.join(os.tmpdir(), `gtct-rsA-bk-${Date.now()}`);
const configA = loadConfig({ mode: 'http' });
ensureDataDirs(configA); initLogger(configA.logDir); openDatabase(configA.dbPath);
await runMigrations(getDb()); markTestDatabaseIdentity(getDb(), configA); seedSampleData(configA);
bootstrapPilotSetup(configA, { shopName: 'Old Cafe', fullName: 'Owner', username: 'owner', password: 'Harbor-Tide-77', confirmPassword: 'Harbor-Tide-77',
  currencyCode: 'BHD', currencyDecimals: 3 });
must(!getPilotSetupStatus(configA).needsSetup, 'A is set up');
const backupFile = path.join(os.tmpdir(), `gtct-rs-backup-${Date.now()}.sqlite`);
await getDb().backup(backupFile);
closeDatabase();
pass('old-shop-backup-made');

// ---- The new device (B): empty, setup needed.
const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-rsB-'));
process.env.GTCT_LOCAL_DATA_DIR = dirB;
process.env.GTCT_TEST_BACKUP_DIR = path.join(os.tmpdir(), `gtct-rsB-bk-${Date.now()}`);
const config = loadConfig({ mode: 'http' });
ensureDataDirs(config); openDatabase(config.dbPath); await runMigrations(getDb()); markTestDatabaseIdentity(getDb(), config); seedSampleData(config);
let server;
try {
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  must(getPilotSetupStatus(config).needsSetup, 'B needs setup');

  // A file that is not a POS database is refused, and B stays usable.
  let r = await post(config.port, '/v1/setup/restore', Buffer.from('not a database at all'));
  must(r.status >= 400 && r.status < 500, 'junk refused ' + JSON.stringify(r));
  must(getPilotSetupStatus(config).needsSetup, 'B still empty after junk');
  must(!fs.readdirSync(dirB).some((n) => n.startsWith('restore-upload-')), 'upload temp file removed');
  pass('wrong-file-refused');

  // The real backup.
  r = await post(config.port, '/v1/setup/restore', fs.readFileSync(backupFile));
  must(r.status === 200 && r.json.ok && r.json.shopName === 'Old Cafe', 'restored ' + JSON.stringify(r));
  must(!getPilotSetupStatus(config).needsSetup, 'B set up after restore');
  const rt = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'pilot-runtime.json'), 'utf8'));
  must(rt.restoredAt && rt.backupDir, 'runtime prefs written ' + JSON.stringify(rt));
  r = await post(config.port, '/v1/session/login', Buffer.from(JSON.stringify({ username: 'owner', password: 'Harbor-Tide-77' })), 'application/json');
  must(r.status === 200 && r.json.role === 'admin', 'old Admin can sign in ' + JSON.stringify(r));
  pass('restore-and-sign-in');

  // Once set up, restore on the setup page is closed (Admin → Backup → Import is the way).
  r = await post(config.port, '/v1/setup/restore', fs.readFileSync(backupFile));
  must(r.status === 409, 'second restore refused ' + JSON.stringify(r));
  pass('setup-restore-closed-after-setup');

  // ---- Tablet daily backup: queued once per closed business day, never while a shift is open.
  const db = getDb();
  const shop = config.testTenantId;
  db.prepare(`DELETE FROM shop_business_shifts`).run();
  db.prepare(`INSERT INTO shop_business_shifts (shift_id, shop_id, business_date, status, opened_at) VALUES ('bs_t1', ?, '2026-12-30', 'OPEN', '2026-12-30T05:00:00Z')`).run(shop);
  must(queueDailyBackup(shop) === null, 'not while a shift is open');
  db.prepare(`UPDATE shop_business_shifts SET status = 'CLOSED', closed_at = '2026-12-30T22:00:00Z' WHERE shift_id = 'bs_t1'`).run();
  must(queueDailyBackup(shop) === '2026-12-30', 'queued for the closed day');
  queueDailyBackup(shop);
  const rows = db.prepare(`SELECT ref, status FROM cloud_outbox WHERE kind = 'BACKUP'`).all();
  must(rows.length === 1 && rows[0].ref === '2026-12-30' && rows[0].status === 'PENDING', 'once only ' + JSON.stringify(rows));
  db.prepare(`UPDATE cloud_outbox SET status = 'DONE' WHERE kind = 'BACKUP'`).run();
  queueDailyBackup(shop);
  must(db.prepare(`SELECT status FROM cloud_outbox WHERE kind = 'BACKUP' AND ref = '2026-12-30'`).get().status === 'DONE', 'sent one is not sent again');
  pass('tablet-daily-backup-queue');
  console.log(JSON.stringify({ ok: true, passed }));
} finally {
  server?.close();
  try { fs.rmSync(backupFile, { force: true }); } catch { /* gone */ }
}
