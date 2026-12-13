/** Admin "Mark as unpaid": every payment off the bill, back to Pending payments; advance back, credit off; history + audit; same blocks as Edit payment. TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { readAllocationSummary } from '../services/paymentAllocations.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-unpaid-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19089';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT','GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`mu-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const cid=(await api('POST','/v1/customers',admin,{name:'Unpaid Cust',phone:'36710001'})).json.customer.customerId;
  const bank=(await api('POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
  const order=async()=>(await api('POST','/v1/test-orders',cashier,{submissionId:sub('o'),orderType:'TAKEAWAY',fulfillment:{customerId:cid},lines:[{itemId:'item_chicken_burger',quantity:3}]})).json.order;
  const pay=(o,b)=>api('POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:0,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:false,...b});
  const info=async(o,who=admin)=>(await api('GET',`/v1/orders/${o.order_id}/payment-edit`,who)).json;
  const unpaid=async(o,body,who=admin)=>api('POST',`/v1/orders/${o.order_id}/mark-unpaid`,who,body);
  const board=async()=>(await api('GET','/v1/pending-payments',cashier)).json.orders.map(x=>x.orderId);
  const advance=async()=>(await api('GET',`/v1/customers/${cid}/advance`,cashier)).json.balanceCents;
  const owed=async()=>(await api('GET',`/v1/customers/${cid}/credit`,cashier)).json.totalOpenCents;

  // Customer gets advance; bill paid cash + bank + credit + advance.
  const a0=await order();
  must((await pay(a0,{cashCents:a0.total_cents,advanceInCashCents:3000,advanceInCustomerId:cid})).status===201,'advance in');
  const o=await order(); const t=o.total_cents;
  must((await pay(o,{cashCents:t-3000,bankCents:1000,bankAccountId:bank,creditCents:1000,creditCustomerId:cid,advanceCents:1000,advanceCustomerId:cid})).status===201,'split pay');
  const adv0=await advance(), owe0=await owed();
  must(!(await board()).includes(o.order_id),'paid bill not on board');

  // Who can.
  must((await info(o,admin)).canMarkUnpaid===true && (await info(o,cashier)).canMarkUnpaid===false,'button only for admin');
  let r=await unpaid(o,{version:(await info(o)).version,reason:'Wrong bill paid'},cashier);
  must(r.status===403,`cashier ${r.status}`);
  r=await unpaid(o,{version:(await info(o)).version,reason:''});
  must(r.status===400 && r.json.code==='REASON_REQUIRED','reason required');
  r=await unpaid(o,{version:'old',reason:'Wrong bill paid'});
  must(r.status===409 && r.json.code==='PAYMENT_CHANGED','stale version refused');
  pass('admin-only-reason-and-version');

  // Admin marks it unpaid.
  r=await unpaid(o,{version:(await info(o)).version,reason:'Wrong bill paid'});
  must(r.status===200 && r.json.unpaid===true,`mark unpaid ${r.status} ${r.json?.error}`);
  const s=readAllocationSummary(db,shop,o.order_id,t,{lenient:true});
  must(s.paidCents===0 && s.creditCents===0 && s.unallocatedCents===t && s.paymentStatus==='UNPAID','all payments off');
  must((await board()).includes(o.order_id),'back in Pending payments');
  must(await advance()===adv0+1000,'advance back to customer');
  must(await owed()===owe0-1000,'credit off the customer');
  const i2=await info(o);
  must(i2.history.length===1 && i2.history[0].newParts.length===0 && i2.history[0].reason==='Wrong bill paid','in Changes history');
  must(db.prepare(`SELECT COUNT(*) n FROM audit_events WHERE action='payment.mark_unpaid' AND entity_id=?`).get(o.order_id).n===1,'audited');
  must(db.prepare(`SELECT payment_settled f FROM orders WHERE order_id=?`).get(o.order_id).f===0,'board marker unpaid');
  pass('bill-unpaid-advance-back-credit-off-history-audit');

  // Nothing to remove now (Edit payment rule): refused.
  r=await unpaid(o,{version:'',reason:'again'});
  must(r.status===409,'unpaid bill cannot be unpaid again');
  // Take payment works again.
  must((await pay(o,{cashCents:t})).status===201 && readAllocationSummary(db,shop,o.order_id,t,{lenient:true}).paymentStatus==='PAID','paid again');
  pass('take-payment-again-after-unpaid');

  // Blocked once credit on the bill was collected by a receipt.
  const c=await order();
  must((await pay(c,{creditCents:c.total_cents,creditCustomerId:cid})).status===201,'credit bill');
  r=await api('POST',`/v1/customers/${cid}/credit-receipts`,cashier,{submissionId:sub('r'),cashCents:await owed(),bankCents:0});
  must(r.status===200,`receipt ${r.json?.error}`);
  r=await unpaid(c,{version:(await info(c)).version,reason:'Wrong bill paid'});
  must(r.status===409 && /receipt/i.test(r.json.error),'blocked after receipt');
  pass('blocked-when-credit-collected');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
