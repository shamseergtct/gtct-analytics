/**
 * Print queue: tickets start at once, a busy / slow kitchen printer never holds
 * up the bill printer (bill before payment and after payment), and each printer
 * still prints its tickets in order. Uses local fake network printers. TEST only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { startDispatchLoop } from '../print/dispatcher.js';
import { httpJson, openRoleSessions } from './testHttp.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-pq-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19086';
process.env.GTCT_ENABLE_PHYSICAL_PRINT='true';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER',
  'GTCT_LAN_BIND_ADDRESS','GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server, loop; let passed=0; let seq=0;
const fake=[];
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`pq-${t}-${++seq}-xxxx`;
const sleep=(ms)=>new Promise(y=>setTimeout(y,ms));

// A fake network printer: records each ticket's arrival time.
function fakePrinter(name){
  const got=[];
  const srv=net.createServer((sock)=>{ const chunks=[]; sock.on('data',c=>chunks.push(c)); sock.on('end',()=>{ got.push({at:Date.now(), bytes:Buffer.concat(chunks)}); sock.end(); }); sock.on('error',()=>{}); });
  fake.push(srv);
  return new Promise(y=>srv.listen(0,'127.0.0.1',()=>y({name, port:srv.address().port, got})));
}
// Slow printer: every connection to this port takes SLOW_MS before it opens (like a printer that is slow to answer).
const SLOW_MS=3000;
let slowPort=0;
const origConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
  const opts=typeof args[0]==='object'?args[0]:{port:args[0]};
  if (slowPort && Number(opts.port)===slowPort) { const self=this; setTimeout(()=>origConnect.apply(self,args),SLOW_MS); return this; }
  return origConnect.apply(this,args);
};

try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  const db=getDb();
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const order=async()=>(await api('POST','/v1/test-orders',cashier,{submissionId:sub('o'),orderType:'TAKEAWAY',
    lines:[{itemId:'item_chicken_burger',quantity:1},{itemId:'item_chicken_shawarma',quantity:1},{itemId:'item_orange_juice',quantity:1}]})).json.order;

  // Find the bill printer: pay one order and look at its CASHIER job (queue not running yet).
  const w=await order();
  await api('POST',`/v1/orders/${w.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:w.total_cents,bankCents:0,creditCents:0,currencyCode:w.currency_code,printCashier:true});
  const billPrinter=db.prepare(`SELECT printer_id FROM print_jobs WHERE order_id=? AND job_type='CASHIER' LIMIT 1`).get(w.order_id).printer_id;
  const kitchenPrinters=db.prepare(`SELECT DISTINCT printer_id FROM print_jobs WHERE order_id=? AND job_type='KITCHEN'`).all(w.order_id).map(r=>r.printer_id);
  must(billPrinter && kitchenPrinters.length && !kitchenPrinters.includes(billPrinter),'printer layout');
  db.prepare(`UPDATE print_jobs SET status='CONFIRMED' WHERE status='PENDING'`).run();

  const bill=await fakePrinter('bill'), kitchen=await fakePrinter('kitchen');
  slowPort=kitchen.port;
  const caps=JSON.stringify({physicalDispatchEnabled:true});
  db.prepare(`UPDATE printers SET connection_type='NETWORK_TCP', host='127.0.0.1', port=?, capabilities_json=?, is_active=1 WHERE printer_id=?`).run(bill.port,caps,billPrinter);
  for (const p of kitchenPrinters) db.prepare(`UPDATE printers SET connection_type='NETWORK_TCP', host='127.0.0.1', port=?, capabilities_json=?, is_active=1 WHERE printer_id=?`).run(kitchen.port,caps,p);
  loop=startDispatchLoop({...config, dispatchIntervalMs:60000}); // backup check far away: only the instant wake can be fast
  await sleep(50);

  // 1. Order (3 kitchen tickets to the slow kitchen printer), then bill BEFORE payment.
  const t0=Date.now();
  const o=await order();
  const kitchenJobs=db.prepare(`SELECT job_id FROM print_jobs WHERE order_id=? AND job_type='KITCHEN' ORDER BY created_at`).all(o.order_id).map(r=>r.job_id);
  must(kitchenJobs.length>=2,'kitchen jobs');
  let r=await api('POST',`/v1/orders/${o.order_id}/print-now`,cashier,{bill:true});
  must(r.status===200,`print bill ${r.status} ${r.json?.error}`);
  const tBill=Date.now();
  while(!bill.got.length && Date.now()-tBill<5000) await sleep(5);
  must(bill.got.length===1,'bill before payment not printed');
  const billWait=bill.got[0].at-tBill;
  console.log(`  bill before payment printed after ${billWait} ms (kitchen printer busy: ${kitchen.got.length} of ${kitchenJobs.length} done)`);
  must(billWait<500 && kitchen.got.length===0,'bill waited for the kitchen printer');
  pass('bill-before-payment-not-held-by-kitchen');

  // 2. Take payment with receipt: also at once.
  const tPay=Date.now();
  r=await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:o.total_cents,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:true});
  must(r.status===201,'pay');
  while(bill.got.length<2 && Date.now()-tPay<5000) await sleep(5);
  must(bill.got.length>=2,'receipt after payment not printed');
  console.log(`  receipt after payment printed after ${bill.got[1].at-tPay} ms`);
  must(bill.got[1].at-tPay<500,'receipt slow');
  pass('receipt-after-payment-at-once');

  // 3. Kitchen tickets all arrive, one at a time, oldest first.
  while(kitchen.got.length<kitchenJobs.length && Date.now()-t0<kitchenJobs.length*SLOW_MS+8000) await sleep(20);
  must(kitchen.got.length===kitchenJobs.length,`kitchen got ${kitchen.got.length}/${kitchenJobs.length}`);
  const ev=db.prepare(`SELECT job_id, created_at FROM print_job_events WHERE to_status='DISPATCHED' AND job_id IN (${kitchenJobs.map(()=>'?').join(',')}) ORDER BY created_at, rowid`).all(...kitchenJobs).map(e=>e.job_id);
  must(JSON.stringify(ev)===JSON.stringify(kitchenJobs),`kitchen order ${JSON.stringify(ev)} vs ${JSON.stringify(kitchenJobs)}`);
  for (let i=1;i<kitchen.got.length;i++) must(kitchen.got[i].at-kitchen.got[i-1].at>=SLOW_MS-200,'same printer got two tickets at once');
  pass('kitchen-tickets-in-order-one-at-a-time');

  // 4. Every job finished, none stuck.
  const left=db.prepare(`SELECT status, COUNT(*) n FROM print_jobs WHERE order_id=? GROUP BY status`).all(o.order_id);
  must(left.every(s=>s.status==='DISPATCHED'),`statuses ${JSON.stringify(left)}`);
  pass('all-dispatched');

  // 5. Busy evening: 10 quick orders, each paid at once — every receipt prints within 0.5 s of payment.
  slowPort=0;
  const before=bill.got.length; let worst=0;
  for (let i=0;i<10;i++){
    const x=await order(); const t=Date.now();
    await api('POST',`/v1/orders/${x.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:x.total_cents,bankCents:0,creditCents:0,currencyCode:x.currency_code,printCashier:true});
    while(bill.got.length<before+i+1 && Date.now()-t<5000) await sleep(3);
    worst=Math.max(worst,bill.got[before+i].at-t);
  }
  console.log(`  10 quick orders: slowest receipt ${worst} ms after payment`);
  must(worst<500,'busy evening slow');
  pass('busy-evening-receipts-fast');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { loop?.stop(); server?.close(); for (const s of fake) s.close(); setTimeout(()=>process.exit(process.exitCode||0),200); }
