/**
 * orders.payment_settled (order board pre-filter) stays right through every
 * payment path, and the order board matches the old full check. TEST SQLite only.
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
import { readAllocationSummary } from '../services/paymentAllocations.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-settled-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19085';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND',
  'GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT',
  'GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`stl-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const cust=(await api('POST','/v1/customers',admin,{name:'Marker Cust',phone:'36690001'})).json.customer.customerId;
  const flag=(id)=>db.prepare(`SELECT payment_settled f FROM orders WHERE order_id=?`).get(id).f;
  // The old full check (no marker), as the board did before.
  const oracle=()=>db.prepare(`SELECT o.order_id, o.total_cents FROM orders o LEFT JOIN order_payment_balances b ON b.shop_id=o.tenant_id AND b.order_id=o.order_id
      WHERE o.tenant_id=? AND o.is_test=1 AND o.status='OPEN' AND (b.order_id IS NULL OR (b.payment_status!='PAID' AND b.balance_cents>0))
      ORDER BY o.created_at ASC, o.order_number ASC`).all(shop)
    .filter(r=>readAllocationSummary(db,shop,r.order_id,r.total_cents,{lenient:true}).unallocatedCents>0).map(r=>r.order_id);
  const board=async()=>(await api('GET','/v1/pending-payments',cashier)).json.orders?.map(o=>o.orderId)
    ?? (await api('GET','/v1/pending-payments',cashier)).json.pending?.map(o=>o.orderId);
  const same=async(label)=>{ const b=await board(); const o=oracle(); must(JSON.stringify(b)===JSON.stringify(o),`${label}: board ${JSON.stringify(b)} vs full check ${JSON.stringify(o)}`); return b; };
  const order=async(qty=1)=>(await api('POST','/v1/test-orders',cashier,{submissionId:sub('o'),orderType:'TAKEAWAY',lines:[{itemId:'item_chicken_burger',quantity:qty}]})).json.order;
  const pay=(o,body)=>api('POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:0,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:false,...body});

  const r0=await api('GET','/v1/pending-payments',cashier);
  must(r0.status===200,'board route');
  const A=await order(), B=await order(), C=await order(2), D=await order();
  let b=await same('new orders');
  must([A,B,C,D].every(o=>b.includes(o.order_id)) && [A,B,C,D].every(o=>flag(o.order_id)===0),'new orders on board');
  pass('unpaid-orders-on-board');

  must((await pay(A,{cashCents:A.total_cents})).status===201,'pay A');
  must((await pay(B,{creditCents:B.total_cents,creditCustomerId:cust})).status===201,'credit B');
  must((await pay(C,{cashCents:Math.floor(C.total_cents/2)})).status===201,'part C');
  b=await same('after payments');
  must(flag(A.order_id)===1 && flag(B.order_id)===1 && flag(C.order_id)===0,'flags after pay');
  must(!b.includes(A.order_id) && !b.includes(B.order_id) && b.includes(C.order_id),'board after pay');
  pass('paid-and-credit-off-board-part-paid-stays');

  // Payment edit: credit -> cash (allocations deleted, balance reset, paid again).
  let info=(await api('GET',`/v1/orders/${B.order_id}/payment-edit`,cashier)).json;
  let r=await api('POST',`/v1/orders/${B.order_id}/payment-edit`,cashier,{version:info.version,reason:'customer paid cash',cashCents:B.total_cents,bankCents:0,creditCents:0,currencyCode:B.currency_code,submissionId:sub('e')});
  must(r.status===200,`payment edit ${r.status} ${r.json?.error}`);
  await same('after payment edit');
  must(flag(B.order_id)===1,'B settled after edit');
  pass('payment-edit-keeps-marker');

  // Bill total up (quick add) on the part-paid bill, then discount down to what was paid.
  r=await api('POST',`/v1/orders/${C.order_id}/quick-add`,cashier,{submissionId:sub('q'),items:[{itemId:'item_orange_juice',quantity:1}]});
  if (r.status===200) { await same('after quick add'); must(flag(C.order_id)===0,'C still open'); pass('total-up-keeps-marker'); }
  else console.log('  (quick add not allowed here:',r.json?.error,')');
  const paidC=readAllocationSummary(db,shop,C.order_id,db.prepare('select total_cents t from orders where order_id=?').get(C.order_id).t,{lenient:true}).paidCents;
  const totalC=db.prepare('select total_cents t from orders where order_id=?').get(C.order_id).t;
  r=await api('POST',`/v1/orders/${C.order_id}/discount`,admin,{submissionId:sub('d'),type:'AMOUNT',value:totalC-paidC,reason:'Manager'});
  if (r.status===200) {
    await same('after discount');
    must(flag(C.order_id)===1 && !(await board()).includes(C.order_id),`C settled after discount (total ${db.prepare('select total_cents t from orders where order_id=?').get(C.order_id).t}, paid ${paidC})`);
    pass('discount-to-paid-settles');
  } else console.log('  (discount refused:',r.json?.error,')');

  // Void an unpaid bill: off the board.
  r=await api('POST',`/v1/orders/${D.order_id}/void`,admin,{reason:'test void',confirm:true,submissionId:sub('v')});
  await same(`after void (${r.status})`);
  pass('void-matches');

  // Whole table: every marker equals the rule.
  for (const o of db.prepare(`SELECT order_id, tenant_id, total_cents, payment_settled FROM orders`).all()) {
    const bal=db.prepare(`SELECT payment_status, balance_cents FROM order_payment_balances WHERE shop_id=? AND order_id=?`).get(o.tenant_id,o.order_id);
    const exp=((bal && !(bal.payment_status!=='PAID' && bal.balance_cents>0)) || readAllocationSummary(db,o.tenant_id,o.order_id,o.total_cents,{lenient:true}).unallocatedCents<=0)?1:0;
    must(o.payment_settled===exp,`marker wrong for ${o.order_id}`);
  }
  pass('all-markers-right');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
