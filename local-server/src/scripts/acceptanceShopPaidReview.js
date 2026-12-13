/** Rider says "paid at shop": already paid (any way, incl. split with credit) -> just Confirm; not paid -> Take payment
 *  (cash/bank/credit/split) confirms it in one step. TEST only. */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-shop-paid-'));
  process.env.GTCT_LOCAL_DATA_DIR = dir;
  process.env.GTCT_LOCAL_HOST = '127.0.0.1';
  process.env.GTCT_LOCAL_PORT = '19092';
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
      const o = await httpJson(config.port,'POST','/v1/test-orders',cashier,{ orderNumber:`SPD-${n}`,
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
    const bank = (await httpJson(config.port,'POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
    const review = (id) => readSplitReview(db, shopId, id);
    const requests = async () => (await httpJson(config.port,'GET','/v1/rider-requests',cashier)).json?.requests || [];
    const reportShopPaid = async (id, v=0) => {
      const r = await httpJson(config.port,'POST',`/v1/delivery-pool/${id}/payment-report`,rider,{ reportType:'SHOP_PAID_REPORTED', expectedVersion:v });
      return r; };
    const pay = (id, b) => httpJson(config.port,'POST',`/v1/orders/${id}/payment-allocations`,cashier,
      { submissionId:`spd-${id.slice(-8)}-${Math.random().toString(36).slice(2,8)}`, cashCents:0, bankCents:0, creditCents:0, currencyCode:'BHD', printCashier:false, ...b });
    const cur = db.prepare('SELECT currency_code c FROM orders WHERE order_id=?').get(ids[0]).c;

    // 1. Bill already paid (cash + bank + credit) before the rider's "paid at shop" reached the shop
    //    (e.g. rider app offline queue) -> only Confirm, no second cash / bank.
    let T = totalOf(ids[0]);
    let r = await reportShopPaid(ids[0]);
    must(r.status === 200, `report: ${r.json?.error}`);
    r = await pay(ids[0], { currencyCode:cur, cashCents:T-300, bankCents:200, bankAccountId:bank, creditCents:100, creditCustomerId:customerId });
    must(r.status === 201, `split pay: ${r.json?.error}`);
    db.prepare(`UPDATE order_payment_allocations SET created_at='2000-01-01T00:00:00.000Z' WHERE order_id=?`).run(ids[0]); // paid before the report
    let rv = review(ids[0]);
    must(rv.shopPaid.state === 'PENDING' && rv.shopPaid.alreadySettled && rv.shopPaid.dueCents === 0, `already paid review ${JSON.stringify(rv.shopPaid)}`);
    let q = (await requests()).find((x) => x.orderId === ids[0]);
    must(q && q.alreadyPaid === true, 'request says already paid');
    r = await httpJson(config.port,'POST',`/v1/delivery-review/${ids[0]}/split`,cashier,{ action:'CONFIRM_SHOP_PAID', tender:'CASH', reportVersion:rv.reportVersion, submissionId:'spd-cash-should-fail-1' });
    must(r.status === 409, `no second cash on a paid bill (${r.status})`);
    r = await httpJson(config.port,'POST',`/v1/delivery-review/${ids[0]}/split`,cashier,{ action:'ACK_SHOP_PAID', reportVersion:rv.reportVersion });
    must(r.status === 200 && r.json.review.shopPaid.state === 'CONFIRMED', `ack ${r.status} ${r.json?.error}`);
    must(!(await requests()).some((x) => x.orderId === ids[0]), 'request gone');
    const s = readAllocationSummary(db, shopId, ids[0], T, { lenient:true });
    must(s.cashCents === T-300 && s.bankCents === 200 && s.creditCents === 100, 'payment unchanged by confirm');
    must(db.prepare(`SELECT COUNT(*) n FROM audit_events WHERE action='delivery.split.shop_paid.ack' AND entity_id=?`).get(ids[0]).n === 1, 'audited');
    pass('already-paid-split-just-confirm');

    // 2. Rider says paid at shop first; not paid -> Take payment (split with credit) confirms it, one step.
    r = await reportShopPaid(ids[1]);
    must(r.status === 200, `report: ${r.json?.error}`);
    rv = review(ids[1]);
    must(rv.shopPaid.state === 'PENDING' && !rv.shopPaid.alreadySettled, 'not paid yet');
    q = (await requests()).find((x) => x.orderId === ids[1]);
    must(q && q.alreadyPaid === false, 'request says take payment');
    r = await httpJson(config.port,'POST',`/v1/delivery-review/${ids[1]}/split`,cashier,{ action:'ACK_SHOP_PAID', reportVersion:rv.reportVersion });
    must(r.status === 409 && r.json.code === 'NOT_PAID_YET', 'cannot confirm an unpaid bill');
    T = totalOf(ids[1]);
    r = await pay(ids[1], { currencyCode:cur, cashCents:T-500, bankCents:300, bankAccountId:bank, creditCents:200, creditCustomerId:customerId });
    must(r.status === 201, `take payment after report: ${r.json?.error}`);
    rv = review(ids[1]);
    must(rv.shopPaid.state === 'CONFIRMED', `paying confirmed it: ${JSON.stringify(rv.shopPaid)}`);
    must(!(await requests()).some((x) => x.orderId === ids[1]), 'request gone after paying');
    pass('not-paid-take-payment-confirms-in-one-step');

    // 3. Plain cash payment after the report still confirms (as before).
    r = await reportShopPaid(ids[2]);
    must(r.status === 200, 'report 3');
    r = await pay(ids[2], { currencyCode:cur, cashCents:totalOf(ids[2]) });
    must(r.status === 201 && review(ids[2]).shopPaid.state === 'CONFIRMED', 'cash after report confirmed');
    pass('cash-after-report-confirmed');

    console.log(`\n${passed} passed`);
  } finally {
    server?.close(); cloud?.close();
    try { closeDatabase(); } catch { /* closed */ }
  }
}
main().catch((e) => { console.error('FAIL', e.stack || e); process.exitCode = 1; });
