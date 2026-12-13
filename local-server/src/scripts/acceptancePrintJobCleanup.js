/** Print jobs older than 7 days are deleted automatically (finished ones only). TEST SQLite only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { pruneOldPrintJobs } from '../services/printQueue.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-pjclean-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19084';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND',
  'GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT',
  'GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`pj-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const orders=[];
  for (let i=0;i<6;i++){
    const o=(await api('POST','/v1/test-orders',cashier,{submissionId:sub('o'),orderType:'TAKEAWAY',lines:[{itemId:'item_chicken_burger',quantity:1}]})).json.order;
    await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),cashCents:o.total_cents,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:true});
    orders.push(o);
  }
  const jobsOf=(id)=>db.prepare(`SELECT job_id, status FROM print_jobs WHERE order_id=?`).all(id);
  must(orders.every(o=>jobsOf(o.order_id).length>0),'no print jobs made');
  // Orders 0-3 are 10 days old; order 4 is 6 days old; order 5 is today.
  const ago=(d)=>new Date(Date.now()-d*86400000).toISOString();
  for (const [i,d] of [[0,10],[1,10],[2,10],[3,10],[4,6]]) db.prepare(`UPDATE print_jobs SET created_at=?, status=CASE WHEN status IN ('PENDING','DISPATCHING') THEN 'CONFIRMED' ELSE status END WHERE order_id=?`).run(ago(d),orders[i].order_id);
  for (const o of orders.slice(5)) db.prepare(`UPDATE print_jobs SET status='CONFIRMED' WHERE order_id=?`).run(o.order_id);
  // One old job still waiting to print must never be deleted.
  const stuck=jobsOf(orders[3].order_id)[0].job_id;
  db.prepare(`UPDATE print_jobs SET status='PENDING' WHERE job_id=?`).run(stuck);
  const oldEvents=db.prepare(`SELECT COUNT(*) n FROM print_job_events WHERE job_id IN (SELECT job_id FROM print_jobs WHERE order_id IN (?,?,?))`).get(orders[0].order_id,orders[1].order_id,orders[2].order_id).n;
  must(oldEvents>0,'no events to clean');

  // Small batches: backlog is cleared over several runs.
  let r=pruneOldPrintJobs(shop,{batch:2});
  must(r.deleted===2 && r.more===true,`batch 1 ${JSON.stringify(r)}`);
  let total=r.deleted;
  while (r.more) { r=pruneOldPrintJobs(shop,{batch:2}); total+=r.deleted; }
  for (const i of [0,1,2]) must(jobsOf(orders[i].order_id).length===0,`old order ${i} jobs left`);
  must(jobsOf(orders[3].order_id).map(j=>j.job_id).join()===stuck,'pending job deleted or others left');
  must(jobsOf(orders[4].order_id).length>0 && jobsOf(orders[5].order_id).length>0,'recent jobs deleted');
  must(db.prepare(`SELECT COUNT(*) n FROM print_job_events e WHERE NOT EXISTS (SELECT 1 FROM print_jobs j WHERE j.job_id=e.job_id)`).get().n===0,'orphan events left');
  pass('old-finished-jobs-deleted-recent-and-pending-kept');
  must(pruneOldPrintJobs(shop).deleted===0,'second run deleted more');
  pass('second-run-nothing');

  // Old bill still prints (rebuilt from the order).
  r=await api('POST',`/v1/orders/${orders[0].order_id}/print-now`,cashier,{bill:true});
  must(r.status===200 && r.json.jobs.length===1,`reprint old bill ${r.status} ${r.json?.error}`);
  const job=db.prepare(`SELECT payload_snapshot FROM print_jobs WHERE job_id=?`).get(r.json.jobs[0]);
  must(job && job.payload_snapshot.includes(orders[0].order_number),'bill payload missing order');
  pass('old-bill-reprints-from-order');

  // Order view still opens.
  r=await api('GET',`/v1/print-jobs?orderId=${orders[1].order_id}`,cashier);
  must(r.status===200,`print-jobs list ${r.status}`);
  pass('order-print-list-ok');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
