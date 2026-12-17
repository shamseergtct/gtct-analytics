/** Quick payout (Admin): several accounts, photo to Documents, cash in hand / bank / report / day summary, cancel. TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { applyOfficePull } from '../services/officeSync.js';
import { getShopReports } from '../services/reports.js';
import { buildDaySummary } from '../services/cloudDayClose.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-payout-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19093';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT','GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`qp-${t}-${++seq}-xxxx`;
const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,16,0x4a,0x46,0x49,0x46,0,1,1,0,0,1,0,1,0,0,0xff,0xd9]).toString('base64');
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const bank=(await api('POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
  const reserve=(await api('POST','/v1/bank-accounts',admin,{displayName:'Savings',bankName:'B',accountType:'RESERVE',isActive:true})).json.account.accountId;
  // A cash sale so cash in hand has money (and opens the shift).
  const o=(await api('POST','/v1/test-orders',admin,{submissionId:sub('o'),orderType:'TAKEAWAY',lines:[{itemId:'item_chicken_burger',quantity:3}]})).json.order;
  await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,admin,{submissionId:sub('p'),cashCents:o.total_cents,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:false});
  const before=getShopReports(shop,{});

  // Who / checks.
  const body=(over={})=>({submissionId:sub('q'),kind:'PURCHASE',totalCents:1250,note:'Vegetables',newSupplierName:'Al Noor Veg',
    parts:[{account:'CASH',amountCents:1000},{account:'BANK',bankAccountId:bank,amountCents:250}],pages:[{contentType:'image/jpeg',name:'bill.jpg',data:jpeg}],...over});
  let r=await api('POST','/v1/payouts',cashier,body());
  must(r.status===403,'cashier refused');
  r=await api('POST','/v1/payouts',admin,body({totalCents:1300}));
  must(r.status===400 && r.json.code==='PARTS_MISMATCH','parts must add up');
  r=await api('POST','/v1/payouts',admin,body({parts:[{account:'BANK',bankAccountId:reserve,amountCents:1250}]}));
  must(r.status===400 && r.json.code==='BAD_BANK','reserve account refused');
  r=await api('POST','/v1/payouts',admin,body({parts:[{account:'CASH',amountCents:625},{account:'CASH',amountCents:625}]}));
  must(r.status===400 && r.json.code==='DUPLICATE_ACCOUNT','same account twice refused');
  pass('admin-only-and-checks');


  // Admin: drawer cash 10.00 + bank 2.50, with a photo.
  const b1=body();
  r=await api('POST','/v1/payouts',admin,b1);
  must(r.status===201 && r.json.payout.payoutNo===1 && r.json.payout.parts.length===2 && r.json.payout.detailsStatus==='NEEDS_DETAILS',`create ${r.status} ${r.json?.error}`);
  const p1=r.json.payout;
  must(p1.docId && db.prepare(`SELECT type, note FROM pos_documents WHERE doc_id=?`).get(p1.docId)?.note.startsWith('Quick payout #1'),'photo sent to Documents');
  r=await api('POST','/v1/payouts',admin,b1);
  must(r.status===200 && r.json.replayed && r.json.payout.payoutId===p1.payoutId,'same submission saved once');
  // Petty cash only: not in cash in hand.
  r=await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'EXPENSE',totalCents:300,parts:[{account:'PETTY',amountCents:300}],note:'Tea'});
  must(r.status===201,'petty payout');
  pass('payout-saved-with-photo-once');

  // Report: cash in hand −10.00, bank row payout 2.50, petty separate, summary totals.
  const rep=getShopReports(shop,{});
  must(rep.cashInHand.totalCents===before.cashInHand.totalCents-1000,`cash in hand ${before.cashInHand.totalCents} -> ${rep.cashInHand.totalCents}`);
  must(rep.cashInHand.payoutsCents===1000,'drawer payouts shown');
  must(rep.bankAccounts.find(b=>b.accountId===bank)?.payoutCents===250,'bank payout shown');
  must(rep.summary.payoutsCents===1550 && rep.summary.payoutsPettyCents===300 && rep.summary.payoutsBankCents===250,'summary payouts');
  must(rep.summary.totalCents===before.summary.totalCents && rep.summary.cashCents===before.summary.cashCents,'sales untouched');
  pass('cash-in-hand-bank-and-report');

  // Day summary for Analytics: payouts with posRef, parts, photo id; no contact details.
  const ds=buildDaySummary(shop,rep.filters.from);
  const item=ds.payouts.find(x=>x.id===`PO:${p1.payoutId}`);
  must(item && item.totalCents===1250 && item.parts.length===2 && item.posDocId===p1.docId && item.parts[1].bankAccountId===bank,'payout in day summary');
  must(!JSON.stringify(ds.payouts).match(/phone|address/i),'no contact details');
  pass('day-summary-carries-payouts');

  // Cancel: reason required, kept as cancelled, money back in the drawer.
  r=await api('POST',`/v1/payouts/${p1.payoutId}/cancel`,admin,{reason:''});
  must(r.status===400,'reason required');
  r=await api('POST',`/v1/payouts/${p1.payoutId}/cancel`,cashier,{reason:'wrong amount'});
  must(r.status===403,'cashier cannot cancel');
  r=await api('POST',`/v1/payouts/${p1.payoutId}/cancel`,admin,{reason:'Wrong amount'});
  must(r.status===200 && r.json.payout.status==='CANCELLED','cancelled');
  const rep2=getShopReports(shop,{});
  must(rep2.cashInHand.totalCents===before.cashInHand.totalCents && rep2.summary.payoutsCents===300,'cancelled payout not counted');
  const list=(await api('GET','/v1/payouts',admin)).json.payouts;
  must(list.length===2 && list.some(p=>p.status==='CANCELLED' && p.cancelReason==='Wrong amount'),'still listed as cancelled');
  must(db.prepare(`SELECT COUNT(*) n FROM audit_events WHERE action IN ('payout.create','payout.cancel')`).get().n===3,'audited');
  pass('cancel-kept-and-audited');
  // Purchase needs the bill photo and a supplier; salary needs staff and month; expense / other optional.
  r=await api('POST','/v1/payouts',admin,body({pages:[]}));
  must(r.status===400 && r.json.code==='BILL_REQUIRED','purchase without photo refused');
  r=await api('POST','/v1/payouts',admin,body({newSupplierName:''}));
  must(r.status===400 && r.json.code==='PARTY_REQUIRED','purchase without supplier refused');
  applyOfficePull(shop,{from:'2000-01-01',dates:{},entries:[],dues:{version:1,asOf:'2026-12-16',
    suppliers:[{id:'s1',code:'S-1',name:'Gulf Poultry',balance:5}],staff:[{id:'e1',code:'E-1',name:'Rashid',balance:0}]}});
  r=await api('POST','/v1/payouts',admin,body({newSupplierName:'gulf poultry'}));
  must(r.status===409 && r.json.code==='SUPPLIER_ON_LIST','listed supplier typed as new refused');
  r=await api('POST','/v1/payouts',admin,body({newSupplierName:'',partyId:'e1'}));
  must(r.status===400,'staff is not a supplier');
  r=await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'SALARY',totalCents:500,parts:[{account:'CASH',amountCents:500}],partyId:'e1'});
  must(r.status===400 && r.json.code==='MONTH_REQUIRED','salary month required');
  r=await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'SALARY',totalCents:500,parts:[{account:'CASH',amountCents:500}],payMonth:'2026-11'});
  must(r.status===400 && r.json.code==='PARTY_REQUIRED','salary staff required');
  const sal=(await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'SALARY',totalCents:500,parts:[{account:'CASH',amountCents:500}],partyId:'e1',payMonth:'2026-11'})).json.payout;
  must(sal.payTo.name==='Rashid' && sal.payTo.code==='E-1' && sal.payMonth==='2026-11' && sal.payType==='','quick salary with staff and month');
  const gp=(await api('POST','/v1/payouts',admin,body({newSupplierName:'',partyId:'s1'}))).json.payout;
  must(gp.payTo.id==='s1' && gp.payTo.name==='Gulf Poultry' && !gp.payTo.isNew && gp.docId,'purchase from a listed supplier with photo');
  const ex=(await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'EXPENSE',totalCents:200,parts:[{account:'CASH',amountCents:200}],newSupplierName:'Gas Co'})).json.payout;
  must(ex.payTo.name==='Gas Co' && ex.payTo.isNew===true && !ex.docId,'expense: optional party, no photo needed');
  const ot=(await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'OTHER',totalCents:100,parts:[{account:'CASH',amountCents:100}]})).json.payout;
  must(ot.payTo===null,'other: nothing needed');
  // Edit: cannot turn an expense without supplier / photo into a purchase; salary keeps its staff.
  r=await api('POST',`/v1/payouts/${ot.payoutId}/edit`,admin,{kind:'PURCHASE',totalCents:100,parts:[{account:'CASH',amountCents:100}]});
  must(r.status===409 && r.json.code==='NEEDS_PARTY','other → purchase refused');
  r=await api('POST',`/v1/payouts/${sal.payoutId}/edit`,admin,{kind:'SALARY',payMonth:'2026-10',totalCents:600,parts:[{account:'CASH',amountCents:600}]});
  must(r.status===200 && r.json.payout.payMonth==='2026-10' && r.json.payout.totalCents===600,'quick salary month and amount edited');
  for (const x of [sal,gp,ex,ot]) await api('POST',`/v1/payouts/${x.payoutId}/cancel`,admin,{reason:'test rows'});
  // The day file carries who it was paid to for quick payouts too.
  const dayList=buildDaySummary(shop,sal.businessDate).payouts;
  const dSal=dayList.find(x=>x.id===`PO:${sal.payoutId}`), dGp=dayList.find(x=>x.id===`PO:${gp.payoutId}`), dEx=dayList.find(x=>x.id===`PO:${ex.payoutId}`);
  must(dSal.payTo.id==='e1' && dSal.payMonth==='2026-10' && dGp.payTo.id==='s1' && dEx.payTo.isNew===true && !dEx.payType,'quick payout party in the day file '+JSON.stringify(dSal));
  pass('purchase-needs-photo-and-supplier');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
