/** Rider "customer pays later" (credit) from the rider requests popup: Approve puts the credit on the
 *  bill, Reject sends it back, no "Needs approval" left over; orders stuck by the old popup can be approved. TEST only. */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, getDb, closeDatabase, runMigrations } from '../db/db.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { seedSampleData } from '../seed/sampleData.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { markDeliveryPayment, readDeliveryPaymentReport } from '../services/deliveryPaymentReports.js';
import { readShopPaymentSnapshot, syncCloudDeliveryBridge } from '../services/cloudDeliveryBridge.js';
import { readAllocationSummary } from '../services/paymentAllocations.js';
import { updateShopSettings } from '../services/shopSettings.js';
import { readSplitReview } from '../services/deliverySplitReview.js';
import { getShopSettings } from '../services/shopSettings.js';
import { commissionPreview } from '../services/deliveryCommissionSettings.js';

let passed = 0;
function must(ok, message) { if (!ok) throw new Error(message); }
function pass(name) { console.log(`PASS ${name}`); passed++; }
function sessionCookie(response) {
  const raw = response.headers['set-cookie'];
  const str = Array.isArray(raw) ? raw.join(';') : String(raw || '');
  return decodeURIComponent(/gtct_ls_session=([^;]+)/.exec(str)?.[1] || '');
}
function codeOf(fn) { try { fn(); return 'OK'; } catch (e) { return e.code || e.message; } }

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-rider-credit-'));
  process.env.GTCT_LOCAL_DATA_DIR = dir;
  process.env.GTCT_LOCAL_HOST = '127.0.0.1';
  process.env.GTCT_LOCAL_PORT = '19087';
  for (const k of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER',
    'GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT','GTCT_LOCAL_OPERATING_MODE',
    'GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[k];
  const config = loadConfig({ mode:'http' });
  must(config.operatingMode === 'TEST' && config.loopback &&
    path.resolve(config.dbPath).startsWith(path.resolve(dir) + path.sep), 'temporary TEST isolation');
  ensureDataDirs(config); initLogger(config.logDir);
  let server; let cloud;
  try {
    openDatabase(config.dbPath);
    await runMigrations(getDb());
    seedSampleData(config);
    server = createServer(config);
    await new Promise((ok, err) => { server.once('error', err); server.listen(config.port, config.host, ok); });
    const shopId = config.testTenantId;
    const { admin, device:cashier } = await openRoleSessions(config.port, shopId);
    const created = await httpJson(config.port,'POST','/v1/staff-users',admin,{ fullName:'split.rider',
      username:'split.rider', password:'Split-Rider-246', confirmPassword:'Split-Rider-246',
      role:'delivery', isActive:true, stationIds:[], permissions:[] });
    must(created.status === 201, `rider: ${created.json?.error}`);
    const login = await httpJson(config.port,'POST','/v1/session/login',null,
      { username:'split.rider', password:'Split-Rider-246' }, { origin:true });
    const rider = sessionCookie(login);
    const cust = await httpJson(config.port,'POST','/v1/customers',admin,{ name:'Split QA', phone:'55000001',
      label:'Home', buildingNumber:'1', roadNumber:'2', blockNumber:'44', addressNote:'Not real' });
    const customerId = cust.json.customer.customerId;
    const addressId = cust.json.customer.addresses[0].addressId;
    await httpJson(config.port,'PUT','/v1/block-delivery-rates',admin,
      { blockNumber:'44', chargeCents:250, taxApplicable:false, isActive:true });
    const ids = [];
    for (const n of ['A','B','C','D']) {
      const o = await httpJson(config.port,'POST','/v1/test-orders',cashier,{ orderNumber:`RCR-${n}`,
        orderType:'DELIVERY', fulfillment:{ customerId, addressId, blockNumber:'44', roadNumber:'2',
          buildingNumber:'1', expectedBlockRateCents:250, deliveryChargeCents:250 },
        lines:[{ itemId:'item_orange_juice', quantity:2 }] });
      must(o.status === 201, `order ${n}: ${o.json?.error}`);
      ids.push(o.json.order.order_id);
    }
    for (const orderId of ids) {
      const board = await httpJson(config.port,'GET','/v1/prep-board?stationId=station_juice',cashier);
      const t = board.json.tickets.find((x) => x.orderId === orderId);
      const acc = await httpJson(config.port,'POST','/v1/prep-board/accept',cashier,
        { orderId, stationId:'station_juice', expectedStatus:t.status, expectedRevision:t.revision });
      must(acc.status === 200, 'ticket accept');
      const b2 = await httpJson(config.port,'GET','/v1/prep-board?stationId=station_juice',cashier);
      const t2 = b2.json.tickets.find((x) => x.orderId === orderId);
      await httpJson(config.port,'POST','/v1/prep-board/finish',cashier,
        { orderId, stationId:'station_juice', expectedStatus:t2.status, expectedRevision:t2.revision });
      const d = await httpJson(config.port,'GET',`/v1/order-monitor/${orderId}`,admin);
      const r = await httpJson(config.port,'POST',`/v1/order-monitor/${orderId}/ready`,cashier,
        { expectedRevision:d.json.order.dispatch.revision });
      must(r.status === 200, 'ready');
      const pool = await httpJson(config.port,'GET','/v1/delivery-pool',rider);
      const row = pool.json.orders.find((x) => x.orderId === orderId);
      const claim = await httpJson(config.port,'POST',`/v1/delivery-pool/${orderId}/accept`,rider,
        { expectedRevision:row.expectedRevision });
      must(claim.status === 200, `claim ${orderId}: ${claim.json?.error}`);
    }
    const db = getDb();
    const totalOf = (id) => Number(db.prepare('SELECT total_cents t FROM orders WHERE order_id=?').get(id).t);
    const riderId = db.prepare('SELECT driver_user_id d FROM order_delivery_claims WHERE order_id=?').get(ids[0]).d;
    const actor = { role:'delivery', userId:riderId,
      permissions:['delivery.pool.view','delivery.pool.accept','delivery.payment.report','delivery.status.update'] };
    pass('claimed-delivery-orders');
    const review = (id) => readSplitReview(db, shopId, id);
    const chip = (id) => { const r = review(id); return r && (r.shopPaid?.state === 'PENDING' || r.credit?.state === 'PENDING') ? 'Needs approval'
      : r?.credit?.state === 'REJECTED' ? 'Credit rejected' : ''; };
    const requests = async () => (await httpJson(config.port,'GET','/v1/rider-requests',cashier)).json?.requests || [];
    const reportCredit = async (id, v=0) => {
      const r = await httpJson(config.port,'POST',`/v1/delivery-pool/${id}/payment-report`,rider,{ reportType:'CREDIT_REPORTED', expectedVersion:v });
      must(r.status === 200, `credit report: ${r.json?.error}`); return r.json.version; };
    const popupApprove = (id, v) => httpJson(config.port,'POST',`/v1/delivery-review/${id}/split`,cashier,
      { action:'APPROVE_CREDIT', reportVersion:v, submissionId:`rcr-${id.slice(-6)}-${v}-x` });
    const popupReject = (id, v) => httpJson(config.port,'POST',`/v1/delivery-review/${id}/split`,cashier,
      { action:'REJECT_CREDIT', reportVersion:v, note:'Rejected by shop' });

    // 1. Approve from the popup: credit on the bill, request gone, no chip.
    let v = await reportCredit(ids[0]);
    must((await requests()).some((r) => r.type === 'CREDIT' && r.orderId === ids[0]), 'request shown');
    must(chip(ids[0]) === 'Needs approval', 'chip before');
    let r = await popupApprove(ids[0], v);
    must(r.status === 200, `approve: ${r.json?.error}`);
    const s0 = readAllocationSummary(db, shopId, ids[0], totalOf(ids[0]), { lenient:true });
    must(s0.creditCents === totalOf(ids[0]) && s0.unallocatedCents === 0, 'credit on the bill');
    must(db.prepare('SELECT credit_customer_id c FROM order_payment_allocations WHERE order_id=?').get(ids[0]).c === customerId, 'credit to the order customer');
    must(chip(ids[0]) === '' && !(await requests()).some((x) => x.orderId === ids[0]), `after approve chip="${chip(ids[0])}"`);
    const owed = await httpJson(config.port,'GET',`/v1/customers/${customerId}/credit`,cashier);
    must(owed.json.totalOpenCents >= totalOf(ids[0]), 'customer owes it');
    pass('popup-approve-puts-credit-on-bill-no-needs-approval');

    // 2. Reject from the popup: shows Credit rejected (not Needs approval), request gone, nothing on the bill.
    v = await reportCredit(ids[1]);
    r = await popupReject(ids[1], v);
    must(r.status === 200, `reject: ${r.json?.error}`);
    must(chip(ids[1]) === 'Credit rejected' && !(await requests()).some((x) => x.orderId === ids[1]), `after reject chip="${chip(ids[1])}"`);
    must(readAllocationSummary(db, shopId, ids[1], totalOf(ids[1]), { lenient:true }).creditCents === 0, 'no credit after reject');
    // Rider corrects (reports again): a fresh request, can be approved.
    v = await reportCredit(ids[1], v);
    must(chip(ids[1]) === 'Needs approval' && (await requests()).some((x) => x.orderId === ids[1]), 'rider corrected → asks again');
    must((await popupApprove(ids[1], v)).status === 200 && chip(ids[1]) === '', 'approve after correction');
    pass('popup-reject-shows-rejected-and-rider-can-correct');

    // 3. Orders stuck by the OLD popup (decision saved, nothing on the bill) can be approved now.
    v = await reportCredit(ids[2]);
    r = await httpJson(config.port,'POST',`/v1/delivery-review/${ids[2]}/credit`,cashier,{ reportVersion:v, decision:'CREDIT_APPROVED', note:'' });
    must(r.status === 200, `old approve: ${r.json?.error}`);
    must(chip(ids[2]) === 'Needs approval', 'old approve leaves the bill unposted');
    r = await popupApprove(ids[2], v);
    must(r.status === 200, `approve stuck order: ${r.json?.error}`);
    must(chip(ids[2]) === '' && readAllocationSummary(db, shopId, ids[2], totalOf(ids[2]), { lenient:true }).creditCents === totalOf(ids[2]), 'stuck order fixed');
    must(!db.prepare(`SELECT 1 FROM delivery_credit_reviews WHERE order_id=? AND decision='CREDIT_APPROVED'`).get(ids[2]), 'old decision replaced');
    pass('order-stuck-by-old-popup-can-be-approved');

    // 4. Old popup rejection shows Credit rejected (not Needs approval).
    v = await reportCredit(ids[3]);
    r = await httpJson(config.port,'POST',`/v1/delivery-review/${ids[3]}/credit`,cashier,{ reportVersion:v, decision:'CREDIT_REJECTED', note:'no' });
    must(r.status === 200, `old reject: ${r.json?.error}`);
    must(chip(ids[3]) === 'Credit rejected', `old reject chip="${chip(ids[3])}"`);
    pass('old-rejection-shows-rejected');

    console.log(`\n${passed} passed`);
  } finally {
    server?.close(); cloud?.close();
    try { closeDatabase(); } catch { /* closed */ }
  }
}
main().catch((e) => { console.error('FAIL', e.stack || e); process.exitCode = 1; });
