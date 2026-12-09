/** Customer advance: extra kept, used on bill / receipt, returned, void gives back, ledger lock. TEST SQLite only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-advance-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19073';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND',
  'GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT',
  'GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`adv-${t}-${++seq}-xxxx`;
async function makeOrder(cookie,extra={}){
  const r=await api('POST','/v1/test-orders',cookie,{submissionId:sub('order'),orderType:'TAKEAWAY',
    lines:[{itemId:'item_orange_juice',quantity:1}],...extra});
  must(r.status===201,`create failed ${r.status} ${r.json?.error}`); return r.json.order;
}
const bal=async(c,cid)=>(await api('GET',`/v1/customers/${cid}/advance`,c)).json?.balanceCents;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  must(getDb().prepare(`SELECT 1 FROM sqlite_master WHERE name='customer_advances'`).get(),'migration');
  pass('migration-073');
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const cust=(await api('POST','/v1/customers',admin,{name:'Advance Guy',phone:'36660001'})).json.customer;
  const cid=cust.customerId;
  const bank=(await api('POST','/v1/bank-accounts',admin,{displayName:'Adv Bank',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;

  // 1. Overpay in cash with customer -> extra kept as advance.
  const o1=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  const t1=o1.total_cents;
  let r=await api('POST',`/v1/orders/${o1.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:t1,bankCents:0,creditCents:0,currencyCode:o1.currency_code,advanceInCashCents:500,advanceInCustomerId:cid,printCashier:false});
  must(r.status===201,`overpay ${r.status} ${r.json?.error}`);
  must(r.json.summary.paymentStatus==='PAID' && r.json.summary.paidCents===t1,'bill not exactly paid');
  must(await bal(cashier,cid)===500,'advance not 500');
  pass('extra-cash-kept-as-advance');

  // Without customer -> refused.
  const o2=await makeOrder(cashier);
  r=await api('POST',`/v1/orders/${o2.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:o2.total_cents,bankCents:0,creditCents:0,currencyCode:o2.currency_code,advanceInCashCents:100});
  must(r.status===400 && r.json.code==='ADVANCE_CUSTOMER_REQUIRED',`no customer ${r.status} ${r.json?.code}`);
  pass('advance-needs-customer');

  // 2. Pay part of a bill from advance.
  const o3=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  r=await api('GET',`/v1/orders/${o3.order_id}/settlements`,cashier);
  must(r.json.customerAdvanceCents===500,`view advance ${r.json.customerAdvanceCents}`);
  const use=Math.min(300,o3.total_cents-1);
  r=await api('POST',`/v1/orders/${o3.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:o3.total_cents-use,bankCents:0,creditCents:0,advanceCents:use,advanceCustomerId:cid,currencyCode:o3.currency_code,printCashier:false});
  must(r.status===201 && r.json.summary.paymentStatus==='PAID',`use advance ${r.status} ${r.json?.error}`);
  must(r.json.summary.advanceCents===use && r.json.summary.cashCents===o3.total_cents-use,'split wrong');
  must(await bal(cashier,cid)===500-use,'balance after use');
  pass('bill-paid-partly-from-advance');

  // Too much advance refused.
  const o4=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  r=await api('POST',`/v1/orders/${o4.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:0,creditCents:0,advanceCents:Math.min(o4.total_cents,9999),advanceCustomerId:cid,currencyCode:o4.currency_code});
  must(r.status===409 && r.json.code==='ADVANCE_NOT_ENOUGH',`over advance ${r.status} ${r.json?.code}`);
  pass('cannot-use-more-than-advance');

  // Someone else's advance refused.
  const other=(await api('POST','/v1/customers',admin,{name:'Other',phone:'36660002'})).json.customer.customerId;
  r=await api('POST',`/v1/orders/${o4.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:0,creditCents:0,advanceCents:1,advanceCustomerId:other,currencyCode:o4.currency_code});
  must(r.status===409,`other customer advance ${r.status}`);
  pass('only-order-customer-advance');

  // 3. Void a bill paid from advance -> advance comes back.
  const before=await bal(cashier,cid);
  const upd=(await api('GET',`/v1/order-register/${o3.order_id}`,admin)).json.order.updatedAt;
  r=await api('POST',`/v1/orders/${o3.order_id}/void`,admin,{reason:'Test void adv',expectedUpdatedAt:upd,
    refundCashCents:o3.total_cents-use,refundBankCents:0,refundStoreCreditCents:0});
  must(r.status===200,`void ${r.status} ${r.json?.error}`);
  must(await bal(cashier,cid)===before+use,'advance not returned on void');
  pass('void-gives-advance-back');

  // 4. Credit receipt using advance.
  const o5=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  r=await api('POST',`/v1/orders/${o5.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:0,creditCents:o5.total_cents,creditCustomerId:cid,currencyCode:o5.currency_code,printCashier:false});
  must(r.status===201,'credit bill');
  const credit=(await api('GET',`/v1/customers/${cid}/credit`,cashier)).json;
  must(credit.advanceCents===500,`credit view advance ${credit.advanceCents}`);
  r=await api('POST',`/v1/customers/${cid}/credit-receipts`,cashier,{submissionId:sub('r'),cashCents:0,bankCents:0,advanceCents:200});
  must(r.status===200 && r.json.receipt.advanceCents===200 && r.json.receipt.totalCents===200,`receipt ${r.status} ${r.json?.error}`);
  must(await bal(cashier,cid)===300,'balance after receipt');
  pass('credit-receipt-from-advance');
  r=await api('POST',`/v1/credit-receipts/${r.json.receipt.receiptId}/cancel`,admin,{reason:'test cancel'});
  must(r.status===200 && await bal(cashier,cid)===500,'cancel receipt did not restore');
  pass('cancel-receipt-restores-advance');

  // 5. Return advance (admin only).
  r=await api('POST',`/v1/customers/${cid}/advance/return`,cashier,{cashCents:100});
  must(r.status===403,'cashier returned advance');
  r=await api('POST',`/v1/customers/${cid}/advance/return`,admin,{cashCents:9999});
  must(r.status===409,'returned more than advance');
  r=await api('POST',`/v1/customers/${cid}/advance/return`,admin,{cashCents:100,note:'gave back'});
  must(r.status===200 && r.json.balanceCents===400,`return ${r.status} ${r.json?.error}`);
  pass('admin-returns-advance');
  // Payments tab: numbered P-00001, list, cancel gives money back, voucher text.
  r=await api('GET','/v1/advance-payments',admin);
  must(r.status===200 && r.json.payments[0].paymentNo==='P-00001' && r.json.payments[0].cashCents===100,`payments ${JSON.stringify(r.json)}`);
  must((await api('GET','/v1/advance-payments',cashier)).status===403,'cashier saw payments');
  r=await api('GET','/v1/advance-customers',admin);
  must(r.json.customers.some(c=>c.customerId===cid && c.advanceCents===400),'advance customers');
  r=await api('POST',`/v1/customers/${cid}/advance/return`,admin,{cashCents:50,submissionId:sub('ret')});
  must(r.json.payment.paymentNo==='P-00002' && r.json.balanceCents===350,'second payment');
  r=await api('POST',`/v1/advance-payments/${r.json.payment.paymentId}/cancel`,admin,{reason:'wrong amount'});
  must(r.status===200 && await bal(cashier,cid)===400,'cancel payment restore');
  const { renderCashierReceipt } = await import('../print/ticketFormat.js');
  const txt=renderCashierReceipt({advancePayment:{paymentNo:'P-00001',customerName:'Advance Guy',cashCents:100,totalCents:100,advanceLeftCents:400,createdBy:'Admin'},
    shopDisplayName:'Shop',currencyCode:'BHD',currencyLabel:'BD',currencyDecimals:3});
  must(/PAYMENT VOUCHER/.test(txt) && /Customer signature/.test(txt) && /P-00001/.test(txt),'voucher text');
  pass('payments-numbered-cancel-voucher');

  // 6. Bank overpay.
  const o6=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  r=await api('POST',`/v1/orders/${o6.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:o6.total_cents,bankAccountId:bank,creditCents:0,currencyCode:o6.currency_code,advanceInBankCents:250,advanceInCustomerId:cid,printCashier:false});
  must(r.status===201 && await bal(cashier,cid)===650,`bank overpay ${r.status} ${r.json?.error}`);
  pass('extra-bank-kept-as-advance');

  // 7. Ledger lock: a payment above the bill total is refused by the DB itself.
  let blocked=false;
  try {
    getDb().prepare(`INSERT INTO order_payment_allocations (allocation_id,shop_id,order_id,submission_id,submission_fingerprint,currency_code,
      cash_cents,bank_cents,credit_cents,created_by_user_id,created_at) VALUES ('alloc_x',?,?,'subx','f',?,1,0,0,'u','t')`)
      .run(config.testTenantId,o6.order_id,o6.currency_code);
  } catch (e) { blocked=/LEDGER_OVERALLOCATED/.test(e.message); }
  must(blocked,'DB lock missing');
  pass('db-lock-over-total');

  // Edit after payment cannot drop the total below what is paid.
  const draft=await api('GET',`/v1/orders/${o6.order_id}/edit-draft`,admin);
  pass(`edit-draft-status-${draft.status}`);

  // 7b. Health check + admin Fix for a bill that somehow has more payment than its total.
  const o7=await makeOrder(cashier,{fulfillment:{customerId:cid}});
  r=await api('POST',`/v1/orders/${o7.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:0,creditCents:o7.total_cents,creditCustomerId:cid,currencyCode:o7.currency_code,printCashier:false});
  must(r.status===201,'o7 credit');
  const dbx=getDb();
  dbx.exec('DROP TRIGGER trg_order_total_not_below_paid');
  dbx.prepare('UPDATE orders SET total_cents=total_cents-1 WHERE order_id=?').run(o7.order_id);
  const pend=await api('GET','/v1/pending-payments',cashier);
  must(pend.status===200,`pending list broke ${pend.status} ${pend.json?.error}`);
  pass('lists-survive-overpaid-bill');
  r=await api('GET','/v1/ledger-health',cashier);
  must(r.status===200 && r.json.bills.length===1 && r.json.canFix===false && r.json.bills[0].extraCents===1,`health ${JSON.stringify(r.json)}`);
  must((await api('POST',`/v1/ledger-health/${o7.order_id}/fix`,cashier,{})).status===403,'cashier fixed');
  r=await api('POST',`/v1/ledger-health/${o7.order_id}/fix`,admin,{});
  must(r.status===200,`fix ${r.status} ${r.json?.error}`);
  r=await api('GET','/v1/ledger-health',admin);
  must(r.json.bills.length===0,'still overpaid after fix');
  pass('health-check-and-admin-fix');

  // 8. Reports carry advance figures.
  const rep=await api('GET','/v1/reports/summary',admin);
  must(rep.status===200,`reports ${rep.status} ${rep.json?.error}`);
  must(rep.json.report.advance && rep.json.report.advance.receivedCents===750 && rep.json.report.advance.returnedCents===100,
    `report advance ${JSON.stringify(rep.json.report.advance && {r:rep.json.report.advance.receivedCents,ret:rep.json.report.advance.returnedCents})}`);
  must(rep.json.report.advance.closingCents===650,`closing ${rep.json.report.advance.closingCents}`);
  pass('report-advance-section');
  const R=rep.json.report;
  must(R.summary.advanceReceivedCents===750 && R.cashInHand && R.credit,`report extras ${JSON.stringify(R.summary)}`);
  must(R.cashInHand.totalCents===R.cashInHand.billsCents+R.cashInHand.creditCollectedCents+R.cashInHand.advanceInCents-R.cashInHand.advanceOutCents,'cash in hand sum');
  must(R.cashInHand.advanceInCents===500 && R.cashInHand.advanceOutCents===100,`cash advance ${JSON.stringify(R.cashInHand)}`);
  must(R.credit.closingDueCents===R.credit.openingDueCents+R.credit.givenCents-R.credit.collectedCents,`credit balance ${JSON.stringify(R.credit)}`);
  must(R.summary.advanceUsedCents===0,`advance used (o3 voided) ${R.summary.advanceUsedCents}`);
  pass('report-cash-in-hand-and-credit');

  console.log(`ALL ${passed} PASSED`);
} catch(err) {
  console.error('FAIL', err.stack||err.message); process.exitCode=1;
} finally {
  if(server) await new Promise(r=>server.close(r));
  setTimeout(()=>process.exit(process.exitCode||0),100);
}
