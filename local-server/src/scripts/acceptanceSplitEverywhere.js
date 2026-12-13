/** Split payment everywhere: Take payment, Edit payment, Delivered + pay, credit receipt, advance; reports / day summary / bill print. TEST only. */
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
import { buildDaySummary } from '../services/cloudDayClose.js';
import { getShopReports } from '../services/reports.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtct-split-all-'));
  process.env.GTCT_LOCAL_DATA_DIR = dir;
  process.env.GTCT_LOCAL_HOST = '127.0.0.1';
  process.env.GTCT_LOCAL_PORT = '19088';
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
    for (const n of ['A','B','C','D','E','F']) {
      const o = await httpJson(config.port,'POST','/v1/test-orders',cashier,{ orderNumber:`SPL-${n}`,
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
    pass('setup');
    const bank = (await httpJson(config.port,'POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
    let seq = 0; const sub = (t) => `spl-${t}-${++seq}-xxxx`;
    const takeaway = async (qty=3) => (await httpJson(config.port,'POST','/v1/test-orders',cashier,{ submissionId:sub('o'), orderType:'TAKEAWAY',
      fulfillment:{ customerId }, lines:[{ itemId:'item_chicken_burger', quantity:qty }] })).json.order;
    const pay = (o, b) => httpJson(config.port,'POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,
      { submissionId:sub('p'), cashCents:0, bankCents:0, creditCents:0, currencyCode:o.currency_code, printCashier:true, ...b });
    const sum = (id) => readAllocationSummary(db, shopId, id, totalOf(id), { lenient:true });
    const expect = { cash:0, bank:0, credit:0, advance:0 };

    // Advance for the customer first (extra cash kept).
    const a0 = await takeaway(1);
    let r = await pay(a0, { cashCents:a0.total_cents, advanceInCashCents:20000, advanceInCustomerId:customerId });
    must(r.status === 201, `advance in: ${r.json?.error}`); expect.cash += a0.total_cents;

    const cases = [
      ['cash+bank', (t) => ({ cashCents:t-1000, bankCents:1000, bankAccountId:bank })],
      ['cash+credit', (t) => ({ cashCents:t-1000, creditCents:1000, creditCustomerId:customerId })],
      ['bank+credit', (t) => ({ bankCents:t-1000, bankAccountId:bank, creditCents:1000, creditCustomerId:customerId })],
      ['cash+bank+credit', (t) => ({ cashCents:t-2000, bankCents:1000, bankAccountId:bank, creditCents:1000, creditCustomerId:customerId })],
      ['cash+advance', (t) => ({ cashCents:t-1000, advanceCents:1000, advanceCustomerId:customerId })],
      ['bank+advance', (t) => ({ bankCents:t-1000, bankAccountId:bank, advanceCents:1000, advanceCustomerId:customerId })],
      ['advance only', (t) => ({ advanceCents:t, advanceCustomerId:customerId })],
      ['credit+advance', (t) => ({ creditCents:t-1000, creditCustomerId:customerId, advanceCents:1000, advanceCustomerId:customerId })],
    ];
    const paid = {};
    const fails = [];
    for (const [name, f] of cases) {
      const o = await takeaway(); const b = f(o.total_cents);
      r = await pay(o, b);
      if (r.status !== 201) { fails.push(`${name}: ${r.status} ${r.json?.error}`); continue; }
      const s = sum(o.order_id);
      const ok = s.cashCents === (b.cashCents||0) && s.bankCents === (b.bankCents||0) && s.creditCents === (b.creditCents||0)
        && s.advanceCents === (b.advanceCents||0) && s.unallocatedCents === 0;
      if (!ok) { fails.push(`${name}: recorded ${JSON.stringify(s)}`); continue; }
      expect.cash += b.cashCents||0; expect.bank += b.bankCents||0; expect.credit += b.creditCents||0; expect.advance += b.advanceCents||0;
      paid[name] = o;
    }
    must(!fails.length, `take payment splits: ${JSON.stringify(fails)}`);
    pass('take-payment-every-split');

    // Bill print: a bill paid in parts with credit prints its receipt, showing every part.
    const { renderTicketText } = await import('../print/ticketFormat.js');
    for (const name of ['cash+credit','cash+bank+credit','credit+advance']) {
      const jobs = db.prepare(`SELECT payload_snapshot p FROM print_jobs WHERE order_id=? AND job_type='CASHIER'`).all(paid[name].order_id).map((j) => JSON.parse(j.p));
      const conf = jobs.find((j) => j.paymentConfirmed && j.paymentSummary);
      must(conf, `${name}: no receipt printed after payment`);
      const text = renderTicketText('CASHIER', conf, { paperWidthMm:80 });
      must(/PAID \+ CREDIT/.test(text) && /Credit/.test(text), `${name}: receipt text missing the parts`);
    }
    r = await httpJson(config.port,'POST',`/v1/orders/${paid['cash+credit'].order_id}/print-now`,cashier,{ bill:true });
    const pn = JSON.parse(db.prepare(`SELECT payload_snapshot p FROM print_jobs WHERE job_id=?`).get(r.json.jobs[0]).p);
    must(pn.paymentConfirmed && pn.paymentSummary && pn.paymentSummary.creditCents === 1000, 'Print bill shows the payment');
    pass('bill-prints-with-every-part');

    // Order list (register) shows each part.
    const reg = await httpJson(config.port,'GET','/v1/order-register?pageSize=100',admin);
    const row = (reg.json?.orders || reg.json?.rows || []).find((x) => x.orderId === paid['cash+bank+credit'].order_id);
    must(row && row.cashCents === totalOf(paid['cash+bank+credit'].order_id) - 2000 && row.creditCents === 1000 && row.bankCents === 1000 && row.unallocatedCents === 0, `register row ${JSON.stringify(row && {c:row.cashCents,b:row.bankCents,cr:row.creditCents})}`);

    // Edit payment: split -> other split, split -> single, single -> split.
    const edit = async (o, b, label) => {
      const info = (await httpJson(config.port,'GET',`/v1/orders/${o.order_id}/payment-edit`,cashier)).json;
      const res = await httpJson(config.port,'POST',`/v1/orders/${o.order_id}/payment-edit`,cashier,
        { version:info.version, reason:'test edit', currencyCode:o.currency_code, submissionId:sub('e'), cashCents:0, bankCents:0, creditCents:0, ...b });
      if (res.status !== 200) return `${label}: ${res.status} ${res.json?.error}`;
      const s = sum(o.order_id);
      if (s.cashCents !== (b.cashCents||0) || s.bankCents !== (b.bankCents||0) || s.creditCents !== (b.creditCents||0) || (s.advanceCents||0) !== (b.advanceCents||0) || s.unallocatedCents !== 0)
        return `${label}: recorded ${JSON.stringify(s)}`;
      return '';
    };
    const e1 = paid['cash+bank']; const t1 = totalOf(e1.order_id);
    const e2 = paid['cash+credit']; const t2 = totalOf(e2.order_id);
    const e3 = paid['cash+advance']; const t3 = totalOf(e3.order_id);
    const efails = [
      await edit(e1, { bankCents:t1-500, bankAccountId:bank, creditCents:500, creditCustomerId:customerId }, 'cash+bank -> bank+credit'),
      await edit(e2, { cashCents:t2 }, 'cash+credit -> cash'),
      await edit(e2, { cashCents:t2-700, creditCents:700, creditCustomerId:customerId }, 'cash -> cash+credit'),
      await edit(e3, { cashCents:t3 }, 'cash+advance -> cash'),
      await edit(e3, { bankCents:t3-300, bankAccountId:bank, advanceCents:300, advanceCustomerId:customerId }, 'cash -> bank+advance'),
    ].filter(Boolean);
    must(!efails.length, `edit payment: ${JSON.stringify(efails)}`);
    pass('edit-payment-between-splits');

    // Delivered + pay with a split (shop marks delivered on the order card / rider cash screen).
    const dmode = async (id, payment, label) => {
      const life = db.prepare(`SELECT version FROM delivery_order_lifecycle WHERE order_id=?`).get(id);
      const opts = await httpJson(config.port,'GET',`/v1/delivery-review/${id}/payment-options`,cashier);
      const res = await httpJson(config.port,'POST',`/v1/delivery-review/${id}/delivered`,cashier,
        { expectedVersion: opts.json?.deliveryVersion ?? Number(life?.version || 0), payment });
      if (res.status !== 200) return `${label}: ${res.status} ${res.json?.error}`;
      const s = sum(id); const rv = readSplitReview(db, shopId, id);
      const chip = rv && (rv.shopPaid?.state === 'PENDING' || rv.credit?.state === 'PENDING') ? 'Needs approval' : '';
      if (chip) return `${label}: shows Needs approval`;
      if (s.cashCents !== (payment.shopCashMinor||0) || s.bankCents !== (payment.bankMinor||0) || s.creditCents !== (payment.creditMinor||0))
        return `${label}: recorded ${JSON.stringify(s)}`;
      return '';
    };
    const T = (i) => totalOf(ids[i]);
    const dfails = [
      await dmode(ids[0], { mode:'SPLIT', shopCashMinor:T(0)-1000, bankMinor:1000, bankAccountId:bank }, 'shop cash + bank'),
      await dmode(ids[1], { mode:'SPLIT', riderCashMinor:T(1)-1000, creditMinor:1000 }, 'rider cash + credit'),
      await dmode(ids[2], { mode:'SPLIT', riderCashMinor:T(2)-1500, shopCashMinor:500, bankMinor:500, bankAccountId:bank, creditMinor:500 }, 'rider + shop cash + bank + credit'),
      await dmode(ids[3], { mode:'SPLIT', bankMinor:T(3)-1000, bankAccountId:bank, creditMinor:1000 }, 'bank + credit'),
    ].filter(Boolean);
    must(!dfails.length, `delivered + pay: ${JSON.stringify(dfails)}`);
    // Rider part shows as rider cash with him.
    const rc2 = db.prepare(`SELECT report_type, cash_cents, amount_cents FROM delivery_order_payment_reports WHERE order_id=?`).get(ids[2]);
    must(rc2 && rc2.report_type === 'PARTIAL_SHOP' && Number(rc2.cash_cents) === T(2)-1500, `rider part ${JSON.stringify(rc2)}`);
    pass('delivered-and-pay-every-split');

    // Credit receipt in parts: cash + bank + advance.
    const owed = (await httpJson(config.port,'GET',`/v1/customers/${customerId}/credit`,cashier)).json;
    const advNow = (await httpJson(config.port,'GET',`/v1/customers/${customerId}/advance`,cashier)).json.balanceCents;
    must(owed.totalOpenCents >= 1500 && advNow >= 300, `owed ${owed.totalOpenCents} adv ${advNow}`);
    r = await httpJson(config.port,'POST',`/v1/customers/${customerId}/credit-receipts`,cashier,
      { submissionId:sub('r'), cashCents:700, bankCents:500, bankAccountId:bank, advanceCents:300 });
    must(r.status === 200 && r.json.receipt.totalCents === 1500 && r.json.receipt.cashCents === 700 && r.json.receipt.bankCents === 500 && r.json.receipt.advanceCents === 300,
      `receipt ${r.status} ${r.json?.error} ${JSON.stringify(r.json?.receipt||{}).slice(0,200)}`);
    const owed2 = (await httpJson(config.port,'GET',`/v1/customers/${customerId}/credit`,cashier)).json;
    must(owed2.totalOpenCents === owed.totalOpenCents - 1500, 'receipt reduced the due');
    pass('credit-receipt-cash-bank-advance');

    // Board: a table bill finished in the kitchen and settled as cash + credit moves to Done (not stuck in Ready);
    // the order list carries the advance part for the chip.
    const tbl = (await httpJson(config.port,'POST','/v1/test-orders',cashier,{ submissionId:sub('o'), orderType:'DINE_IN', tableNumber:'7',
      fulfillment:{ customerId, tableNumber:'7' }, lines:[{ itemId:'item_orange_juice', quantity:2 }] }));
    must(tbl.status === 201, `table order: ${tbl.json?.error}`);
    const to = tbl.json.order;
    let pb = await httpJson(config.port,'GET','/v1/prep-board?stationId=station_juice',cashier);
    let tk = pb.json.tickets.find((x) => x.orderId === to.order_id);
    await httpJson(config.port,'POST','/v1/prep-board/accept',cashier,{ orderId:to.order_id, stationId:'station_juice', expectedStatus:tk.status, expectedRevision:tk.revision });
    pb = await httpJson(config.port,'GET','/v1/prep-board?stationId=station_juice',cashier);
    tk = pb.json.tickets.find((x) => x.orderId === to.order_id);
    await httpJson(config.port,'POST','/v1/prep-board/finish',cashier,{ orderId:to.order_id, stationId:'station_juice', expectedStatus:tk.status, expectedRevision:tk.revision });
    r = await pay(to, { cashCents:to.total_cents-500, creditCents:500, creditCustomerId:customerId });
    must(r.status === 201, `table pay: ${r.json?.error}`);
    const mon = await httpJson(config.port,'GET','/v1/order-monitor?summary=1&pageSize=80',admin);
    const mrow = (mon.json.orders || []).find((x) => x.orderId === to.order_id);
    must(mrow && mrow.boardLane === 'done', `table bill lane ${mrow?.boardLane} status ${mrow?.paymentStatus}`);
    const reg2 = await httpJson(config.port,'GET','/v1/order-register?pageSize=200',admin);
    const advRow = (reg2.json.orders || []).find((x) => x.orderId === paid['bank+advance'].order_id);
    must(advRow && advRow.advanceCents === 1000 && advRow.hasAllocations && advRow.unallocatedCents === 0, `advance on list ${JSON.stringify(advRow && {a:advRow.advanceCents})}`);
    pass('board-done-when-settled-with-credit-and-list-shows-advance');

    // Report + day summary agree with every part.
    const rep2 = getShopReports(shopId, {});
    const day = rep2.filters?.from;
    const ds = buildDaySummary(shopId, day);
    const all = db.prepare(`SELECT SUM(a.cash_cents) c, SUM(a.bank_cents) b, SUM(a.credit_cents) cr, SUM(a.advance_cents) ad
      FROM order_payment_allocations a JOIN orders o ON o.order_id=a.order_id WHERE o.status='OPEN'`).get();
    must(rep2.summary.cashCents === Number(all.c) && rep2.summary.bankCents === Number(all.b) && rep2.summary.creditCents === Number(all.cr) && rep2.summary.advanceUsedCents === Number(all.ad), 'report totals');
    must(ds.cashCents === Number(all.c) && ds.bankCents === Number(all.b) && ds.creditSalesCents === Number(all.cr) && ds.advanceUsedCents === Number(all.ad), 'day summary totals');
    pass('report-and-day-summary-match-every-part');
    console.log(`\n${passed} passed`);
    console.log('  report', JSON.stringify({cash:rep2.summary.cashCents, bank:rep2.summary.bankCents, credit:rep2.summary.creditCents, adv:rep2.summary.advanceUsedCents, collected:rep2.summary.creditCollectedCents}));
    console.log('  ledger', JSON.stringify(all));
    console.log('  day', JSON.stringify({cash:ds.cashCents, bank:ds.bankCents, credit:ds.creditSalesCents, adv:ds.advanceUsedCents, banks:ds.banks, money:(ds.money||[]).length}));
  } finally {
    server?.close(); cloud?.close();
    try { closeDatabase(); } catch { /* closed */ }
  }
}
main().catch((e) => { console.error('FAIL', e.stack || e); process.exitCode = 1; });
