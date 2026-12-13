/** Customer opening balance: to collect (credit due, receipts settle it first) and to pay (advance). TEST SQLite only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-ob-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19083';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND',
  'GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS','GTCT_ENABLE_PHYSICAL_PRINT',
  'GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`ob-${t}-${++seq}-xxxx`;
async function makeOrder(cookie,extra={}){
  const r=await api('POST','/v1/test-orders',cookie,{submissionId:sub('order'),orderType:'TAKEAWAY',
    lines:[{itemId:'item_orange_juice',quantity:1}],...extra});
  must(r.status===201,`create failed ${r.status} ${r.json?.error}`); return r.json.order;
}
const today=new Date().toISOString().slice(0,10);
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  must(getDb().prepare(`SELECT 1 FROM sqlite_master WHERE name='customer_opening_balances'`).get(),'migration');
  pass('migration-078');
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const A=(await api('POST','/v1/customers',admin,{name:'Old Debtor',phone:'36670001'})).json.customer.customerId;
  const B=(await api('POST','/v1/customers',admin,{name:'Old Creditor',phone:'36670002'})).json.customer.customerId;
  const url=(c)=>`/v1/customers/${c}/opening-balance`;

  // Admin only to set; cashier can read.
  let r=await api('PUT',url(A),cashier,{side:'COLLECT',amountCents:5000,asOfDate:'2026-01-01'});
  must(r.status===403,`cashier set ${r.status}`);
  r=await api('PUT',url(A),admin,{side:'COLLECT',amountCents:5000,asOfDate:'2026-01-01'});
  must(r.status===200 && r.json.amountCents===5000 && r.json.side==='COLLECT',`set ${r.status} ${r.json?.error}`);
  r=await api('GET',url(A),cashier);
  must(r.status===200 && r.json.amountCents===5000,'cashier read');
  must(getDb().prepare(`SELECT COUNT(*) n FROM audit_events WHERE action='customer.opening_balance.set'`).get().n===1,'audit');
  pass('admin-sets-collect-audited');

  // Shows as credit due + oldest bill; in credit customer list.
  let credit=(await api('GET',`/v1/customers/${A}/credit`,cashier)).json;
  const obBill=credit.openBills.find(b=>b.orderId===`OB:${A}`);
  must(obBill && obBill.orderNumber==='Opening balance' && credit.totalOpenCents===5000,`credit view ${JSON.stringify(credit).slice(0,400)}`);
  r=await api('GET','/v1/credit-customers',cashier);
  must(r.json.customers.some(c=>c.customerId===A && c.openCents===5000),`credit customers ${JSON.stringify(r.json).slice(0,300)}`);
  pass('collect-shows-as-credit-due');

  // A normal credit bill today; receipt settles the opening balance first.
  const o=await makeOrder(cashier,{fulfillment:{customerId:A}});
  r=await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:0,bankCents:0,creditCents:o.total_cents,creditCustomerId:A,currencyCode:o.currency_code,printCashier:false});
  must(r.status===201,'credit bill');
  r=await api('POST',`/v1/customers/${A}/credit-receipts`,cashier,{submissionId:sub('r'),cashCents:3000,bankCents:0});
  must(r.status===200,`receipt ${r.status} ${r.json?.error}`);
  const lines=r.json.receipt.lines;
  must(lines[0].orderId===`OB:${A}` && lines[0].amountCents===3000 && lines[0].orderNumber==='Opening balance',`lines ${JSON.stringify(lines)}`);
  credit=(await api('GET',`/v1/customers/${A}/credit`,cashier)).json;
  must(credit.totalOpenCents===2000+o.total_cents,`open after ${credit.totalOpenCents}`);
  pass('receipt-collects-opening-first');

  // Cannot go below collected, cannot switch side.
  r=await api('PUT',url(A),admin,{side:'COLLECT',amountCents:2500,asOfDate:'2026-01-01'});
  must(r.status===409 && r.json.code==='BELOW_COLLECTED',`below ${r.status}`);
  r=await api('PUT',url(A),admin,{side:'PAY',amountCents:5000,asOfDate:'2026-01-01'});
  must(r.status===409 && r.json.code==='ALREADY_COLLECTED',`switch ${r.status}`);
  r=await api('PUT',url(A),admin,{side:'COLLECT',amountCents:3000,asOfDate:'2026-01-01'});
  must(r.status===200 && r.json.collectedCents===3000,'reduce to collected');
  credit=(await api('GET',`/v1/customers/${A}/credit`,cashier)).json;
  must(credit.totalOpenCents===o.total_cents && !credit.openBills.some(b=>b.orderId===`OB:${A}`),`fully collected hidden ${credit.totalOpenCents}`);
  pass('guards-collect');

  // Credit report: opening outside range counts in opening; sales untouched.
  // Statement: opening balance before the period, receipt shows what it collected on it.
  r=await api('GET',`/v1/reports/customer-statement?customerId=${A}&from=${today}&to=${today}`,admin);
  must(r.status===200,`statement ${r.status} ${r.json?.error}`);
  const rc=r.json.entries.find(e=>e.kind==='RECEIPT');
  must(r.json.openingCents===3000 && rc && rc.receiptCents===3000,`statement opening ${r.json.openingCents} receipt ${rc?.receiptCents}`);
  must(r.json.closingCents===o.total_cents,`statement closing ${r.json.closingCents}`);
  r=await api('GET',`/v1/reports/customer-statement?customerId=${A}&from=2026-01-01&to=${today}`,admin);
  must(r.json.openingCents===0 && r.json.entries.some(e=>e.kind==='OPENING' && e.creditCents===3000) && r.json.closingCents===o.total_cents,`statement with opening row ${JSON.stringify(r.json.entries.map(e=>e.kind))}`);
  // Report summary: credit section includes it; sales do not.
  r=await api('GET',`/v1/reports/summary?from=${today}&to=${today}`,admin);
  must(r.status===200,`summary ${r.status} ${r.json?.error}`);
  const cr=r.json.report.credit||{};
  const sm=r.json.report.summary||{};
  console.log('credit', JSON.stringify({opening:cr.openingDueCents,given:cr.givenCents,collected:cr.collectedCents,closing:cr.closingDueCents}));
  must(cr.openingDueCents===3000 && cr.closingDueCents===o.total_cents,`credit report opening ${cr.openingDueCents} closing ${cr.closingDueCents}`);
  must(Number(sm.receivedCashCents??0)<=3000 && !JSON.stringify(sm).includes('5000'),`sales include opening ${JSON.stringify(sm).slice(0,200)}`);
  pass('reports');

  // PAY side → advance, usable on a bill, can't reduce below used.
  r=await api('PUT',url(B),admin,{side:'PAY',amountCents:1000,asOfDate:'2026-01-01'});
  must(r.status===200,'set pay');
  let adv=(await api('GET',`/v1/customers/${B}/advance`,cashier)).json;
  must(adv.balanceCents===1000,`advance ${adv.balanceCents}`);
  const o2=await makeOrder(cashier,{fulfillment:{customerId:B}});
  const use=Math.min(500,o2.total_cents-1);
  r=await api('POST',`/v1/orders/${o2.order_id}/payment-allocations`,cashier,{submissionId:sub('p'),
    cashCents:o2.total_cents-use,bankCents:0,creditCents:0,advanceCents:use,advanceCustomerId:B,currencyCode:o2.currency_code,printCashier:false});
  must(r.status===201,`use advance ${r.status} ${JSON.stringify(r.json)} total ${o2.total_cents}`);
  r=await api('PUT',url(B),admin,{side:'PAY',amountCents:use-1,asOfDate:'2026-01-01'});
  must(r.status===409 && r.json.code==='ADVANCE_USED',`reduce used ${r.status}`);
  r=await api('PUT',url(B),admin,{side:'PAY',amountCents:use,asOfDate:'2026-01-01'});
  must(r.status===200,'reduce to used ok');
  adv=(await api('GET',`/v1/customers/${B}/advance`,cashier)).json;
  must(adv.balanceCents===0,`advance after ${adv.balanceCents}`);
  r=await api('GET','/v1/advance-customers',admin);
  must(r.status===200,'advance customers');
  pass('pay-side-is-advance');

  // Not cash: daily cash in hand unaffected by opening balances.
  r=await api('PUT',url(A),admin,{side:'COLLECT',amountCents:-1,asOfDate:'2026-01-01'});
  must(r.status===400,'negative refused');
  r=await api('PUT',url(A),admin,{side:'COLLECT',amountCents:100,asOfDate:'bad'});
  must(r.status===400,'bad date refused');
  pass('validation');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
