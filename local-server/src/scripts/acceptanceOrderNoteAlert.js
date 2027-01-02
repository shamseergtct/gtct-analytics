/**
 * Order note: several lines (Enter = new line, 300 max). The BILL prints it as a big bold
 * "!!! DELIVERY NOTE !!!" block for the rider; the kitchen ticket keeps one small line. TEST only.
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
import { normalizeOrderNote } from '../services/orders.js';
import { renderTicketText } from '../print/ticketFormat.js';
import { renderMj330Raster } from '../print/mj330Raster.js';

process.env.GTCT_LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-note-'));
process.env.GTCT_LOCAL_HOST = '127.0.0.1';
process.env.GTCT_LOCAL_PORT = '19164';
for (const key of ['GTCT_TLS_CERT_FILE', 'GTCT_TLS_KEY_FILE', 'GTCT_ALLOW_LAN_BIND', 'GTCT_ENABLE_LAN_LISTENER', 'GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT', 'GTCT_LOCAL_OPERATING_MODE', 'GTCT_TEST_BACKUP_DIR', 'GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config = loadConfig({ mode: 'http' });
let server; let passed = 0;
function must(ok, msg) { if (!ok) throw Error(msg); }
function pass(name) { console.log('PASS ' + name); passed++; }
const api = (m, e, c, b) => httpJson(config.port, m, e, c, b);
// Count tall (large + bold) bands in an MJ330 raster: GS v 0 header byte 6 = line height.
function tallBands(buf) {
  let n = 0;
  for (let i = 0; i + 7 < buf.length; i++) {
    if (buf[i] === 0x1d && buf[i + 1] === 0x76 && buf[i + 2] === 0x30 && buf[i + 3] === 0 && buf[i + 4] === 72 && buf[i + 6] === 41) n++;
  }
  return n;
}
try {
  // ---- Rules
  must(normalizeOrderNote('  Call on arrival \r\n\n  gate  at back\n') === 'Call on arrival\ngate at back', 'keeps lines, trims');
  must(normalizeOrderNote('a\tb\u0007c') === 'a b c', 'control characters removed');
  must(normalizeOrderNote('x'.repeat(400)).length === 300, '300 max');
  must(normalizeOrderNote(Array.from({ length: 12 }, (_, i) => `L${i}`).join('\n')).split('\n').length === 8, '8 lines max');
  pass('note rules');

  // ---- Saved with its lines
  ensureDataDirs(config); initLogger(config.logDir); openDatabase(config.dbPath);
  await runMigrations(getDb()); seedSampleData(config);
  server = createServer(config);
  await new Promise((y, n) => { server.once('error', n); server.listen(config.port, config.host, y); });
  const { admin } = await openRoleSessions(config.port, config.testTenantId);
  const r = await api('POST', '/v1/test-orders', admin, { submissionId: 'note-multi-1-xxxx', orderType: 'TAKEAWAY',
    orderNote: 'Call on arrival\nGate is at the back', lines: [{ itemId: 'item_chicken_burger', quantity: 1 }] });
  must(r.status < 300, 'order ' + JSON.stringify(r.json));
  const saved = getDb().prepare(`SELECT order_note FROM orders WHERE order_id = ?`).get(r.json.order.order_id).order_note;
  must(saved === 'Call on arrival\nGate is at the back', 'saved with lines ' + JSON.stringify(saved));
  pass('saved with lines');

  // ---- Bill (compact and full): alert block, capitals, one line per note line, wrapped to 30.
  const base = { orderNumber: '101', lines: [], items: [{ name: 'Malgoom Wrap', quantity: 1, lineTotalCents: 750 }], totalCents: 850,
    currencyCode: 'BHD', currencyDecimals: 3, orderType: 'DELIVERY', fulfillmentBehavior: 'DELIVERY', customerName: 'shamseer',
    blockNumber: '363', roadNumber: '1930', flatNumber: '22', deliveryChargeCents: 100,
    orderNote: 'Call on arrival\nGate is at the back of the building near the blue door\nCash change for 20 BD' };
  for (const [label, receipt] of [['compact', { compact: true }], ['full', { compact: false }]]) {
    const text = renderTicketText('CASHIER', { ...base, receipt });
    const rows = text.split('\n');
    const at = rows.findIndex((l) => l.trim() === '!!! DELIVERY NOTE !!!');
    must(at > 0, `${label}: banner\n${text}`);
    must(/^=+$/.test(rows[at - 1].trim()), `${label}: ==== above`);
    const block = []; for (let i = at + 1; !/^=+$/.test(rows[i].trim()); i++) block.push(rows[i]);
    must(block[0] === 'Call on arrival' && block.includes('Cash change for 20 BD'), `${label}: lines as typed ` + JSON.stringify(block));
    must(block.every((l) => l.length <= 42) && block.length >= 3, `${label}: wrapped to the paper ` + JSON.stringify(block));
    must(!/Note: /i.test(text), `${label}: old small note gone`);
    // Large + bold on the MJ330: only the heading (one tall band); the note lines stay normal size.
    const extra = tallBands(renderMj330Raster(text)) - tallBands(renderMj330Raster(renderTicketText('CASHIER', { ...base, receipt, orderNote: '' })));
    must(extra === 1, `${label}: only the heading is big ${extra}`);
  }
  const takeaway = renderTicketText('CASHIER', { ...base, orderType: 'TAKEAWAY', fulfillmentBehavior: 'TAKEAWAY', receipt: { compact: true } });
  must(takeaway.includes('!!! ORDER NOTE !!!') && !takeaway.includes('DELIVERY NOTE'), 'takeaway says ORDER NOTE');
  must(!renderTicketText('CASHIER', { ...base, orderNote: '', receipt: { compact: true } }).includes('!!!'), 'no note, no block');
  pass('bill alert block (big + bold)');

  // ---- Kitchen ticket: unchanged small note, lines joined with " / ".
  const kt = renderTicketText('KITCHEN', { ...base, stationName: 'Grill', items: [{ name: 'Malgoom Wrap', quantity: 1 }] });
  must(!kt.includes('!!!') && /NOTE: CALL ON ARRIVAL \/ GATE/.test(kt), 'kitchen keeps one small note\n' + kt);
  pass('kitchen ticket unchanged');
  console.log(`acceptanceOrderNoteAlert: ${passed}/4 PASS`);
} catch (err) {
  console.error('FAIL', err.message); process.exitCode = 1;
} finally {
  server?.close();
}
