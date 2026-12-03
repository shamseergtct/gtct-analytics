/** P2-E2E: disposable TEST SQLite / 127.0.0.1 only; never touches operational data. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, closeDatabase, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-void-invoice-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19062';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND',
  'GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT',
  'GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server;
let passed=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(method,endpoint,cookie,body)=>httpJson(config.port,method,endpoint,cookie,body);
async function makeOrder(cookie,tag,extra={}) {
 const r=await api('POST','/v1/test-orders',cookie,{submissionId:`sub-void-${tag}-123`,orderType:'TAKEAWAY',
   lines:[{itemId:'item_orange_juice',quantity:1}],...extra});
 must(r.status===201,`create ${tag} failed: ${r.status} ${r.json?.error}`);
 return r.json.order;
}
async function versionOf(id,cookie){
 const r=await api('GET',`/v1/order-register/${id}`,cookie);
 must(r.status===200,'detail unavailable');
 return r.json.order.updatedAt;
}
async function payCash(id,cookie,total,currency,tag){
 const r=await api('POST',`/v1/orders/${id}/payment-allocations`,cookie,
  {submissionId:`void-pay-${tag}`,cashCents:total,bankCents:0,creditCents:0,currencyCode:currency});
 must(r.status===201,`cash pay ${tag} failed: ${r.status} ${r.json?.error}`);
 return r;
}
async function voidIt(id,cookie,body){
 return api('POST',`/v1/orders/${id}/void`,cookie,body);
}
try {
 must(config.operatingMode==='TEST' && config.loopback && !config.physicalPrintEnabled &&
  path.resolve(config.dbPath).startsWith(path.resolve(root)+path.sep),'TEST isolation guard');
 pass('isolated-temporary-TEST-only');
 ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
 await runMigrations(getDb());seedSampleData(config);
 must(!!getDb().prepare(`SELECT 1 FROM sqlite_master WHERE name='order_void_events'`).get(), 'void migration absent');
 must(!!getDb().prepare(`SELECT 1 FROM sqlite_master WHERE name='customer_store_credits'`).get(),
  'store credit migration absent');
 pass('void-audit-migration');
 server=createServer(config);
 await new Promise((yes,no)=>{server.once('error',no);server.listen(config.port,config.host,yes);});
 const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
 pass('admin-and-cashier-sessions');

 const bank=await api('POST','/v1/bank-accounts',admin,{
  displayName:'TEST Void Bank',bankName:'TEST Bank',accountType:'OPERATIONAL',isActive:true});
 must(bank.status===201 && bank.json?.account?.accountId,`bank create: ${bank.json?.error}`);
 const bankId=bank.json.account.accountId;
 pass('operational-bank-ready');

 const customer=await api('POST','/v1/customers',admin,{name:'Void Credit Customer',phone:'35550999'});
 must(customer.status===201 && customer.json?.customer?.customerId,`customer: ${customer.json?.error}`);
 const customerId=customer.json.customer.customerId;
 pass('store-credit-customer-ready');

 const order=await makeOrder(cashier,'one');
 const id=order.order_id;
 const initial=getDb().prepare(`SELECT total_cents,tax_cents,order_number,token_number FROM orders WHERE order_id=?`).get(id);
 const updatedAt=await versionOf(id,admin);
 pass('unpaid-order-created');
 must((await voidIt(id,null,{reason:'Wrong user',expectedUpdatedAt:updatedAt})).status===401,'anonymous void allowed');pass('anonymous-rejected');
 must((await voidIt(id,cashier,{reason:'Wrong user',expectedUpdatedAt:updatedAt})).status===403,'cashier void allowed');pass('cashier-rejected');
 must((await voidIt(id,admin,{reason:'bad',expectedUpdatedAt:updatedAt})).status===400,'short reason accepted');pass('reason-required');
 must((await voidIt(id,admin,{reason:'Void for TEST',expectedUpdatedAt:'old-version'})).status===409,'stale version accepted');pass('stale-request-rejected');
 const res=await voidIt(id,admin,{reason:'TEST wrong item',expectedUpdatedAt:updatedAt});
 must(res.status===200 && res.json?.status==='VOID',`void request failed ${res.status} ${res.json?.error}`);pass('admin-void-accepted');
 const db=getDb();
 const after=db.prepare(`SELECT status,updated_at,total_cents,tax_cents,order_number,token_number FROM orders WHERE order_id=?`).get(id);
 must(after.status==='VOID','void status not committed');pass('void-status-persistent');
 for(const key of ['total_cents','tax_cents','order_number','token_number']) must(after[key]===initial[key],`${key} changed`);
 pass('invoice-token-and-finance-snapshot-preserved');
 const audit=db.prepare(`SELECT * FROM order_void_events WHERE order_id=?`).get(id);
 must(audit?.reason==='TEST wrong item','missing immutable void reason');pass('void-reason-recorded');
 must(db.prepare(`SELECT COUNT(*) n FROM audit_events WHERE entity_id=? AND action='sales.invoice.void'`).get(id).n===1,
  'missing/duplicate audit');pass('audit-event-single');
 must((await voidIt(id,admin,{reason:'Try to void twice',expectedUpdatedAt:after.updated_at})).status===409,'second void allowed');pass('repeat-rejected');
 const detail=await api('GET',`/v1/order-register/${id}`,admin);
 must(detail.json.order.fulfillmentStatus==='VOID','register missing status');pass('void-in-history');
 must((await api('GET',`/v1/orders/${id}/edit-draft`,admin)).status!==200,'editing void allowed');pass('editing-void-rejected');
 must((await api('POST',`/v1/orders/${id}/payment-allocations`,cashier,
  {submissionId:'void-payment-123',cashCents:1,bankCents:0,creditCents:0,currencyCode:order.currency_code})).status!==201,
  'void got split payment');pass('split-payment-after-void-rejected');

 // Paid (legacy settlement): void with full cash refund.
 const second=await makeOrder(cashier,'two');
 const legacy=await api('POST',`/v1/orders/${second.order_id}/settlements`,cashier,
  {submissionId:'void-old-settlement-test',tender:'CASH',amountCents:second.total_cents,currencyCode:second.currency_code});
 must(legacy.status===201,'legacy settle failed');
 const paidCashVoid=await voidIt(second.order_id,admin,{
  reason:'Customer cancelled after cash pay',
  expectedUpdatedAt:await versionOf(second.order_id,admin),
  refundCashCents:second.total_cents,refundBankCents:0,refundStoreCreditCents:0});
 must(paidCashVoid.status===200 && paidCashVoid.json?.status==='VOID',
  `paid cash void failed ${paidCashVoid.status} ${paidCashVoid.json?.error}`);
 must(paidCashVoid.json?.refund?.cashCents===second.total_cents,'cash refund amount wrong');
 pass('paid-cash-refund-void');

 // Partial allocation: return only the shop money already taken.
 const third=await makeOrder(cashier,'three');
 const split=await api('POST',`/v1/orders/${third.order_id}/payment-allocations`,cashier,
  {submissionId:'void-partial-test-123',cashCents:1,bankCents:0,creditCents:0,currencyCode:third.currency_code});
 must(split.status===201,'split allocation setup failed');
 const partialMismatch=await voidIt(third.order_id,admin,{
  reason:'Partial refund mismatch',expectedUpdatedAt:await versionOf(third.order_id,admin),
  refundCashCents:0,refundBankCents:0,refundStoreCreditCents:0});
 must(partialMismatch.status===400,'zero refund on paid accepted');pass('paid-refund-required');
 const partialOk=await voidIt(third.order_id,admin,{
  reason:'Partial cash returned to guest',expectedUpdatedAt:await versionOf(third.order_id,admin),
  refundCashCents:1,refundBankCents:0,refundStoreCreditCents:0});
 must(partialOk.status===200 && partialOk.json?.refund?.cashCents===1,
  `partial void failed ${partialOk.status} ${partialOk.json?.error}`);
 pass('partial-payment-cash-refund-void');

 // Full bank refund needs an operational account.
 const fourth=await makeOrder(cashier,'four');
 await payCash(fourth.order_id,cashier,fourth.total_cents,fourth.currency_code,'bank-full');
 // Pay all cash then void back via bank (shop money is cash+bank total).
 const bankVoidBad=await voidIt(fourth.order_id,admin,{
  reason:'Bank refund without account',expectedUpdatedAt:await versionOf(fourth.order_id,admin),
  refundCashCents:0,refundBankCents:fourth.total_cents,refundStoreCreditCents:0});
 must(bankVoidBad.status===400,'bank without account accepted');pass('bank-account-required');
 const bankVoid=await voidIt(fourth.order_id,admin,{
  reason:'Return payment to customer bank',expectedUpdatedAt:await versionOf(fourth.order_id,admin),
  refundCashCents:0,refundBankCents:fourth.total_cents,refundBankAccountId:bankId,refundStoreCreditCents:0});
 must(bankVoid.status===200 && bankVoid.json?.refund?.bankCents===fourth.total_cents &&
  bankVoid.json?.refund?.bankAccountId===bankId,
  `bank void failed ${bankVoid.status} ${bankVoid.json?.error}`);
 pass('paid-bank-refund-void');

 // Cash + bank split refund.
 const fifth=await makeOrder(cashier,'five');
 await payCash(fifth.order_id,cashier,fifth.total_cents,fifth.currency_code,'both');
 const half=Math.floor(fifth.total_cents/2);
 const rest=fifth.total_cents-half;
 const bothVoid=await voidIt(fifth.order_id,admin,{
  reason:'Split cash and bank return',expectedUpdatedAt:await versionOf(fifth.order_id,admin),
  refundCashCents:half,refundBankCents:rest,refundBankAccountId:bankId,refundStoreCreditCents:0});
 must(bothVoid.status===200 && bothVoid.json?.refund?.cashCents===half &&
  bothVoid.json?.refund?.bankCents===rest,
  `both void failed ${bothVoid.status} ${bothVoid.json?.error}`);
 pass('paid-cash-and-bank-refund-void');

 // Store credit (balance to redeem later) requires a customer.
 const sixth=await makeOrder(cashier,'six',{customerId});
 await payCash(sixth.order_id,cashier,sixth.total_cents,sixth.currency_code,'credit');
 const creditNoCust=await makeOrder(cashier,'six-b');
 await payCash(creditNoCust.order_id,cashier,creditNoCust.total_cents,creditNoCust.currency_code,'credit-nocust');
 const noCustVoid=await voidIt(creditNoCust.order_id,admin,{
  reason:'Keep balance without customer',expectedUpdatedAt:await versionOf(creditNoCust.order_id,admin),
  refundCashCents:0,refundBankCents:0,refundStoreCreditCents:creditNoCust.total_cents});
 must(noCustVoid.status===400,'store credit without customer accepted');pass('store-credit-needs-customer');
 const creditVoid=await voidIt(sixth.order_id,admin,{
  reason:'Keep as customer balance',expectedUpdatedAt:await versionOf(sixth.order_id,admin),
  refundCashCents:0,refundBankCents:0,refundStoreCreditCents:sixth.total_cents,refundCustomerId:customerId});
 must(creditVoid.status===200 && creditVoid.json?.refund?.storeCreditCents===sixth.total_cents,
  `store credit void failed ${creditVoid.status} ${creditVoid.json?.error}`);
 const creditRow=db.prepare(
  `SELECT remaining_cents, source_type FROM customer_store_credits WHERE source_order_id=?`).get(sixth.order_id);
 must(creditRow?.source_type==='VOID_REFUND' && creditRow.remaining_cents===sixth.total_cents,
  'store credit row missing');
 pass('paid-store-credit-void');

 // Collected takeaway (dispatch ready) cannot void.
 const seventh=await makeOrder(cashier,'seven');
 const mon=await api('GET',`/v1/order-monitor/${seventh.order_id}`,admin);
 must(mon.status===200 && mon.json?.order?.dispatch?.revision,'monitor revision missing');
 const marked=await api('POST',`/v1/order-monitor/${seventh.order_id}/ready`,cashier,
  {expectedRevision:mon.json.order.dispatch.revision});
 must(marked.status===200,`mark collected failed ${marked.status} ${marked.json?.error}`);
 const collectedBlock=await voidIt(seventh.order_id,admin,{
  reason:'Too late already collected',expectedUpdatedAt:await versionOf(seventh.order_id,admin)});
 must(collectedBlock.status===409,'collected order void allowed');pass('collected-blocked');

 const eighth=await makeOrder(cashier,'eight');
 db.prepare(`UPDATE orders SET is_test=0 WHERE order_id=?`).run(eighth.order_id);
 must((await voidIt(eighth.order_id,admin,{reason:'Never production orders',
  expectedUpdatedAt:await versionOf(eighth.order_id,admin)})).status===403,
  'REAL order void allowed');pass('production-orders-blocked');
 const printRows=db.prepare(`SELECT COUNT(*) n FROM print_jobs WHERE order_id=? AND status='PENDING'`).get(id).n;
 must(printRows===0,'PENDING print jobs survived VOID');pass('pending-prints-not-dispatched');
 console.log(`Invoice void safety ${passed} passed (temporary TEST SQLite, no existing shop/Firebase writes)`);
} finally {
 if(server) await new Promise(ok=>server.close(ok));
 closeDatabase();
 fs.rmSync(root,{recursive:true,force:true});
}
