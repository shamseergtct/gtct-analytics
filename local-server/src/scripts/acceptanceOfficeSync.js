/** Step 1c: office entries back from Analytics — payout completions, office money in reports. TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { getShopReports } from '../services/reports.js';
import { applyOfficePull, pullOfficeEntries, officePullDue } from '../services/officeSync.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-office-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19094';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT','GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`of-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const dec=Number(db.prepare(`SELECT currency_decimals FROM shop_settings LIMIT 1`).get()?.currency_decimals ?? 2);
  const major=(c)=>c/10**dec;
  const bank=(await api('POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
  const o=(await api('POST','/v1/test-orders',admin,{submissionId:sub('o'),orderType:'TAKEAWAY',lines:[{itemId:'item_chicken_burger',quantity:3}]})).json.order;
  await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,admin,{submissionId:sub('p'),cashCents:o.total_cents,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:false});
  const p1=(await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'PURCHASE',totalCents:1250,note:'Veg',newSupplierName:'Al Noor',
    pages:[{contentType:'image/jpeg',name:'b.jpg',data:Buffer.from([0xff,0xd8,0xff,0xe0,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,0xff,0xd9]).toString('base64')}],
    parts:[{account:'CASH',amountCents:1000},{account:'BANK',bankAccountId:bank,amountCents:250}]})).json.payout;
  const day=p1.businessDate;
  const before=getShopReports(shop,{});
  const pid=`PO:${p1.payoutId}`;
  const posted=(extra=[])=>({ from:'2000-01-01', dates:{[day]:1}, entries:[
    { id:'R:a1', entryType:'payment', category:'SETTLEMENT', partyName:'Al Noor', amount:major(1000), mode:'CASH', businessDate:day, posRef:`${pid}:CASH`, posPayoutId:pid, billNo:'INV-9', status:'POSTED' },
    { id:'R:a2', entryType:'payment', category:'SETTLEMENT', partyName:'Al Noor', amount:major(250), mode:'BANK', bankAccountId:'AB1', posBankAccountId:bank, businessDate:day, posRef:`${pid}:BANK:${bank}`, posPayoutId:pid, billNo:'INV-9', status:'POSTED' },
    ...extra ]});

  // Only one part posted: still needs details.
  let r=applyOfficePull(shop,{ from:'2000-01-01', dates:{[day]:1}, entries:[posted().entries[0]] });
  let pay=(await api('GET','/v1/payouts',admin)).json.payouts.find(p=>p.payoutId===p1.payoutId);
  must(pay.detailsStatus==='NEEDS_DETAILS','half posted stays needs-details');
  // Both parts: complete with party and "Payment to vendor".
  r=applyOfficePull(shop,posted());
  pay=(await api('GET','/v1/payouts',admin)).json.payouts.find(p=>p.payoutId===p1.payoutId);
  must(pay.detailsStatus==='COMPLETE' && pay.partyName==='Al Noor' && pay.category==='Payment to vendor' && pay.billNo==='INV-9',`complete ${JSON.stringify(pay)}`);
  pass('payout-completed-by-office');

  // POS-made payout entries are not counted again.
  let rep=getShopReports(shop,{});
  must(rep.cashInHand.totalCents===before.cashInHand.totalCents && (rep.office?.list||[]).length===0,'payout posting not counted twice');
  pass('no-double-count');

  // Office records money for the shop: cash vendor payment, bank payment (linked), cash receipt, credit purchase, unlinked bank.
  applyOfficePull(shop,posted([
    { id:'R:b1', entryType:'payment', category:'SETTLEMENT', partyName:'Dasma', amount:major(400), mode:'CASH', businessDate:day, status:'POSTED' },
    { id:'P:b2', entryType:'expense', category:'UTILITY BILL', partyName:'EWA', amount:major(300), mode:'BANK', posBankAccountId:bank, bankName:'Benefit Op', businessDate:day, status:'POSTED' },
    { id:'R:b3', entryType:'receipt', category:'SETTLEMENT', partyName:'Ali', amount:major(150), mode:'CASH', businessDate:day, status:'POSTED' },
    { id:'P:b4', entryType:'purchase', category:'COMMODITY', partyName:'Dasma', amount:major(900), mode:'CREDIT', businessDate:day, status:'POSTED' },
    { id:'R:b5', entryType:'payment', category:'SETTLEMENT', partyName:'Old', amount:major(77), mode:'PETTY_CASH', businessDate:day, status:'POSTED' },
  ]));
  rep=getShopReports(shop,{});
  must(rep.cashInHand.officeCents===-250 && rep.cashInHand.totalCents===before.cashInHand.totalCents-250,`cash in hand office ${rep.cashInHand.officeCents}`);
  must(rep.bankAccounts.find(b=>b.accountId===bank)?.officeCents===-300,'bank office column');
  must(rep.summary.officePettyCents===-77 && rep.office.list.length===5,'petty + list (credit listed, no cash effect)');
  must(rep.office.list.find(x=>x.id==='P:b4').signedCents===0,'credit purchase moves no money');
  pass('office-money-in-reports');

  // Older than the sync start day: never counted.
  db.prepare(`INSERT INTO office_entries (entry_id, shop_id, entry_type, amount_cents, mode, business_date, synced_at) VALUES ('R:old', ?, 'payment', 999, 'CASH', '2020-01-01', 'x')`).run(shop);
  rep=getShopReports(shop,{from:'2020-01-01',to:day});
  must(!rep.office.list.some(x=>x.id==='R:old'),'old office history ignored');
  pass('history-before-start-ignored');

  // The office deletes the bank part: payout back to needs details; the day is replaced as a whole.
  applyOfficePull(shop,{ from:'2000-01-01', dates:{[day]:2}, entries:[posted().entries[0]] });
  pay=(await api('GET','/v1/payouts',admin)).json.payouts.find(p=>p.payoutId===p1.payoutId);
  must(pay.detailsStatus==='NEEDS_DETAILS' && pay.partyName==='','back to needs details');
  must(db.prepare(`SELECT COUNT(*) n FROM office_entries WHERE business_date = ?`).get(day).n===1,'day replaced');
  pass('office-change-replaces-day');

  // Pull loop: sends what it saw, follows "more", quiet on an older cloud.
  const calls=[];
  const fakePost=async(url,h,body)=>{ calls.push(JSON.parse(body)); return calls.length===1 ? { from:'2000-01-01', dates:{'2026-01-01':5}, entries:[], more:true } : { from:'2000-01-01', dates:{}, entries:[] }; };
  const t={url:'https://x/restaurantPosCloudSync',headers:{},clientId:'C1'};
  const out=await pullOfficeEntries(shop,t,{post:fakePost,syncUrl:(u,a)=>`${u}?action=${a}`});
  must(calls.length===2 && calls[1].seen['2026-01-01']===5 && calls[0].seen[day]===2,`seen sent ${JSON.stringify(calls)}`);
  const quiet=await pullOfficeEntries(shop,t,{post:async()=>{throw Error('Unknown action.');},syncUrl:(u)=>u});
  must(quiet.error && out.days===1,'older cloud handled');
  pass('pull-loop');

  // When the POS checks: not every few minutes — on demand (Admin), and every 3 hours while a shift is open.
  db.prepare(`UPDATE office_sync_state SET last_pull_at = ? WHERE shop_id = ?`).run(new Date().toISOString(), shop);
  must(officePullDue(shop)===false,'just checked: not due');
  db.prepare(`UPDATE office_sync_state SET last_pull_at = ? WHERE shop_id = ?`).run(new Date(Date.now()-4*3600e3).toISOString(), shop);
  must(officePullDue(shop)===true,'4 hours, shift open: due');
  db.prepare(`UPDATE shop_business_shifts SET status = 'CLOSED' WHERE shop_id = ?`).run(shop);
  must(officePullDue(shop)===false,'no open shift: never');
  db.prepare(`UPDATE shop_business_shifts SET status = 'OPEN' WHERE shop_id = ? AND rowid = (SELECT MAX(rowid) FROM shop_business_shifts WHERE shop_id = ?)`).run(shop, shop);
  let rr=await api('POST','/v1/office-sync',cashier,{});
  must(rr.status===403,'cashier cannot');
  rr=await api('POST','/v1/office-sync',admin,{});
  must(rr.status===200 && rr.json.skipped===true,`admin check (not linked here): ${JSON.stringify(rr.json)}`);
  pass('check-schedule');

  // Office alerts about a money count: saved from the office check, listed for the Admin, cleared when resolved.
  applyOfficePull(shop,{ from:'2000-01-01', dates:{}, entries:[], alerts:[{ shiftId:'shift_x1', businessDate:day, status:'ASKED',
    lines:['Closing · Drawer cash: −BD 2.000 (counted 184.250, expected 186.250)'], thread:[{from:'OFFICE',text:'Where is BD 2?',at:1,byName:'Office'}] }] });
  rr=await api('GET','/v1/count-alerts',cashier); must(rr.status===403,'cashier cannot see alerts');
  rr=await api('GET','/v1/count-alerts',admin);
  must(rr.json.alerts.length===1 && rr.json.alerts[0].waiting===true && rr.json.alerts[0].lines[0].includes('Drawer'),'alert listed '+JSON.stringify(rr.json));
  rr=await api('POST','/v1/count-alerts/shift_x1/reply',admin,{text:'Rider fuel'});
  must(rr.status===409 && /not linked/i.test(rr.json.error),'reply needs the Analytics link here');
  rr=await api('POST','/v1/count-alerts/shift_x1/reply',admin,{text:''});
  must(rr.status===400,'empty answer refused');
  applyOfficePull(shop,{ from:'2000-01-01', dates:{}, entries:[], alerts:[] });
  must((await api('GET','/v1/count-alerts',admin)).json.alerts.length===0,'resolved alert gone');
  pass('count-alerts');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
