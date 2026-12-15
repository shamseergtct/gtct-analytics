/**
 * A second POS copy (double start / old launcher) must stop without calling the cloud,
 * and GTCT_CLOUD_SYNC=off keeps a POS away from the cloud. Real processes, fake cloud. TEST only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'index.js');
let passed = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }

let calls = 0;
const cloud = http.createServer((req, res) => { calls += 1; req.resume(); res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"fake cloud"}'); });
await new Promise((y) => cloud.listen(19199, '127.0.0.1', y));

const base = {
  ...process.env,
  GTCT_LOCAL_HOST: '127.0.0.1', GTCT_LOCAL_PORT: '19198',
  GTCT_CLOUD_BRIDGE_ENABLED: '1', GTCT_CLOUD_CLIENT_ID: 'C_TEST', GTCT_CLOUD_BRIDGE_SECRET: 'test-secret',
  GTCT_CLOUD_BRIDGE_URL: 'http://127.0.0.1:19199/restaurantDeliveryBridge',
};
for (const k of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_CLOUD_SYNC']) delete base[k];

function start(env) {
  const p = spawn(process.execPath, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.out = '';
  p.stdout.on('data', (d) => { p.out += d; });
  p.stderr.on('data', (d) => { p.out += d; });
  p.done = new Promise((y) => p.on('exit', (code) => y(code)));
  return p;
}
const wait = (ms) => new Promise((y) => setTimeout(y, ms));
async function up() {
  for (let i = 0; i < 60; i += 1) {
    try { const r = await fetch('http://127.0.0.1:19198/health'); if (r.ok) return true; } catch { /* starting */ }
    await wait(250);
  }
  return false;
}
const procs = [];
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-once-'));
  // 1) Cloud switched off: the POS serves, no cloud call at all.
  const a = start({ ...base, GTCT_LOCAL_DATA_DIR: dir, GTCT_CLOUD_SYNC: 'off' });
  procs.push(a);
  must(await up(), 'first copy serves: ' + a.out.slice(-400));
  await wait(2500);
  must(calls === 0, `cloud off: ${calls} calls`);
  pass('cloud-sync-off-no-calls');

  // 2) A second copy with the cloud ON finds the port taken: exits 3, no cloud call, no print loop.
  const b = start({ ...base, GTCT_LOCAL_DATA_DIR: dir });
  procs.push(b);
  const code = await Promise.race([b.done, wait(15000).then(() => 'timeout')]);
  must(code === 3, `second copy exit ${code}: ${b.out.slice(-3000)}`);
  await wait(500);
  must(calls === 0, `second copy called the cloud ${calls} times`);
  pass('second-copy-stops-without-cloud');

  // 3) The counter works: a single copy with the cloud on does call it.
  a.kill('SIGTERM');
  await a.done;
  const c = start({ ...base, GTCT_LOCAL_DATA_DIR: dir });
  procs.push(c);
  must(await up(), 'cloud-on copy serves');
  for (let i = 0; i < 20 && calls === 0; i += 1) await wait(250);
  must(calls > 0, 'a serving copy with the cloud on calls it');
  pass('serving-copy-calls-cloud');
  console.log(`\n${passed} passed`);
} catch (e) {
  console.error('FAIL', e.stack || e);
  process.exitCode = 1;
} finally {
  for (const p of procs) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  cloud.close();
}
