/** Step 5a: closing count (blind) + opening amounts, expected per account for Analytics. TEST only. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { createServer } from '../http/server.js';
import { httpJson, openRoleSessions } from './testHttp.js';
import { buildDaySummary } from '../services/cloudDayClose.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-counts-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
process.env.GTCT_LOCAL_HOST='127.0.0.1';
process.env.GTCT_LOCAL_PORT='19095';
for (const key of ['GTCT_TLS_CERT_FILE','GTCT_TLS_KEY_FILE','GTCT_ALLOW_LAN_BIND','GTCT_ENABLE_LAN_LISTENER','GTCT_LAN_BIND_ADDRESS',
  'GTCT_ENABLE_PHYSICAL_PRINT','GTCT_LOCAL_OPERATING_MODE','GTCT_TEST_BACKUP_DIR','GTCT_ENABLE_TEST_AUTO_BACKUP']) delete process.env[key];
const config=loadConfig({mode:'http'});
let server; let passed=0; let seq=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const api=(m,e,c,b)=>httpJson(config.port,m,e,c,b);
const sub=(t)=>`sc-${t}-${++seq}-xxxx`;
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  server=createServer(config);
  await new Promise((y,n)=>{server.once('error',n);server.listen(config.port,config.host,y);});
  const {admin,device:cashier}=await openRoleSessions(config.port,config.testTenantId);
  const db=getDb(); const shop=config.testTenantId;
  const bank=(await api('POST','/v1/bank-accounts',admin,{displayName:'Benefit',bankName:'B',accountType:'OPERATIONAL',isActive:true})).json.account.accountId;
  const res=(await api('POST','/v1/bank-accounts',admin,{displayName:'NBB',bankName:'N',accountType:'RESERVE',isActive:true})).json.account.accountId;
  // A shift with a cash sale and a drawer + bank payout.
  const o=(await api('POST','/v1/test-orders',admin,{submissionId:sub('o'),orderType:'TAKEAWAY',lines:[{itemId:'item_chicken_burger',quantity:3}]})).json.order;
  await api('POST',`/v1/orders/${o.order_id}/payment-allocations`,admin,{submissionId:sub('p'),cashCents:o.total_cents,bankCents:0,creditCents:0,currencyCode:o.currency_code,printCashier:false});
  let shift=(await api('GET','/v1/business-shift',admin)).json.active;
  must(shift?.shiftId,'open shift '+JSON.stringify(shift));
  const day1=shift.businessDate;

  // Form: Admin only; CLOSE is blind.
  let r=await api('GET','/v1/shift-counts/form?kind=CLOSE',cashier); must(r.status===403,'cashier refused');
  r=await api('GET','/v1/shift-counts/form?kind=CLOSE',admin);
  must(r.status===200 && r.json.accounts.map(a=>a.key).join()===['DRAWER','PETTY',`BANK:${bank}`,`BANK:${res}`].join(),'accounts (no locker) '+JSON.stringify(r.json.accounts));
  must(r.json.locker?.key==='LOCKER' && r.json.locker.optional===true,'locker optional');
  must(!JSON.stringify(r.json).match(/expected|lastClose/i),'close form shows nothing expected');
  pass('close-form-admin-and-blind');

  // The shift has an AUTO opening (opened before counts existed → 0s); an Admin enters the real opening.
  r=await api('POST','/v1/shift-counts',admin,{kind:'OPEN',lines:[{key:'DRAWER',cents:5000},{key:'LOCKER',cents:20000},{key:'PETTY',cents:1000},{key:`BANK:${bank}`,cents:100000},{key:`BANK:${res}`,cents:300000}]});
  must(r.status===200,'opening saved '+JSON.stringify(r.json));
  await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'EXPENSE',totalCents:700,parts:[{account:'CASH',amountCents:500},{account:'BANK',bankAccountId:bank,amountCents:200}]});
  await api('POST','/v1/payouts',admin,{submissionId:sub('q'),kind:'OTHER',totalCents:100,parts:[{account:'PETTY',amountCents:100}]});
  const tr=(from,to,cents)=>api('POST','/v1/transfers',admin,{submissionId:sub('t'),from:{account:from},to:{account:to},amountCents:cents});
  must((await tr('DRAWER','LOCKER',3000)).status===201,'drawer to locker');

  // Closing count: every account needed.
  r=await api('POST','/v1/shift-counts',admin,{kind:'CLOSE',lines:[{key:'DRAWER',cents:1}]});
  must(r.status===400 && r.json.code==='MISSING_ACCOUNT','all accounts needed');
  const close=[{key:'DRAWER',cents:5000+o.total_cents-500-3000-200},{key:'PETTY',cents:900},{key:`BANK:${bank}`,cents:99800},{key:`BANK:${res}`,cents:300000}];
  r=await api('POST','/v1/shift-counts',admin,{kind:'CLOSE',note:'BD 2 to rider',lines:close});
  must(r.status===200 && r.json.count.kind==='CLOSE','close saved');
  const lk=r.json.count.lines.find(l=>l.key==='LOCKER');
  must(lk && lk.cents===23000 && lk.note==='Not counted (worked out)','locker worked out: 200 + 30 in '+JSON.stringify(lk));
  pass('closing-count-saved');

  // Expected per account (Analytics only): opening + the shift's movements.
  const sum=buildDaySummary(shop,day1);
  const c=sum.counts.find(x=>x.shiftId===shift.shiftId);
  must(c && c.close && c.open,'counts in day summary');
  must(c.expected.DRAWER===5000+o.total_cents-500-3000,`drawer expected ${c.expected.DRAWER}`);
  must(c.expected.PETTY===900 && c.expected.LOCKER===23000 && c.close.lines.find(l=>l.key==='LOCKER').cents===23000,'petty / locker expected');
  must(c.expected[`BANK:${bank}`]===99800 && c.expected[`BANK:${res}`]===300000,'bank expected');
  const diff=c.close.lines.find(l=>l.key==='DRAWER').cents-c.expected.DRAWER;
  must(diff===-200 && c.close.note==='BD 2 to rider','drawer short 2.00 visible to Analytics');
  pass('expected-for-analytics');

  // Close; a cashier opens the next day: opening = last close (AUTO), no screen.
  await api('POST','/v1/business-shift/close',admin,{shiftId:shift.shiftId,confirm:true});
  const day2=new Date(Date.parse(day1)+86400e3).toISOString().slice(0,10);
  r=await api('POST','/v1/business-shift/open',cashier,{businessDate:day2});
  must(r.status===201,'cashier opens '+JSON.stringify(r.json));
  const s2=r.json.shift.shiftId;
  const auto=db.prepare(`SELECT source FROM shift_counts WHERE shift_id = ? AND kind = 'OPEN'`).get(s2);
  const drawer2=db.prepare(`SELECT l.amount_cents, l.last_close_cents FROM shift_count_lines l JOIN shift_counts c ON c.count_id = l.count_id WHERE c.shift_id = ? AND c.kind='OPEN' AND l.account_key='DRAWER'`).get(s2);
  must(auto?.source==='AUTO' && drawer2.amount_cents===close[0].cents && drawer2.last_close_cents===close[0].cents,'auto opening from last close');
  const lk2=db.prepare(`SELECT l.amount_cents FROM shift_count_lines l JOIN shift_counts c ON c.count_id = l.count_id WHERE c.shift_id = ? AND c.kind='OPEN' AND l.account_key='LOCKER'`).get(s2);
  must(lk2?.amount_cents===23000,'next opening locker '+JSON.stringify(lk2));
  pass('cashier-open-copies-last-close');

  // Admin opening screen: filled from the last close; a change needs a note.
  r=await api('GET','/v1/shift-counts/form?kind=OPEN',admin);
  must(r.json.lastCloseDate===day1 && r.json.accounts.find(a=>a.key==='DRAWER').lastCloseCents===close[0].cents,'open form filled');
  const open2=close.map(l=>({...l}));
  open2[0].cents-=200;
  r=await api('POST','/v1/shift-counts',admin,{kind:'OPEN',lines:open2});
  must(r.status===400 && r.json.code==='NOTE_REQUIRED','note needed for a change');
  open2[0].note='BD 2 kept for coins';
  r=await api('POST','/v1/shift-counts',admin,{kind:'OPEN',lines:open2});
  const dl=r.json.count.lines.find(l=>l.key==='DRAWER');
  must(r.status===200 && r.json.count.source==='ADMIN' && dl.lastCloseCents===close[0].cents && dl.note==='BD 2 kept for coins','opening change saved with note');
  must(r.json.count.lines.filter(l=>l.note).length===1,'unchanged lines carry no note');
  const s2sum=buildDaySummary(shop,day2).counts.find(x=>x.shiftId===s2);
  must(s2sum.open.lines.find(l=>l.key==='DRAWER').lastCloseCents-s2sum.open.lines.find(l=>l.key==='DRAWER').cents===200,'opening difference for Analytics');
  pass('admin-opening-change-needs-note');

  // Locker not counted: a transfer after the closing count still shows in the report.
  const close2=close.map(l=>({...l})); close2[0].cents=open2[0].cents;
  r=await api('POST','/v1/shift-counts',admin,{kind:'CLOSE',lines:close2});
  must(r.status===200 && r.json.count.lines.find(l=>l.key==='LOCKER').cents===23000,'day 2 close locker');
  must((await tr('LOCKER','DRAWER',1000)).status===201,'locker to drawer after the count');
  let d2=buildDaySummary(shop,day2).counts.find(x=>x.shiftId===s2);
  must(d2.close.lines.find(l=>l.key==='LOCKER').cents===22000 && d2.expected.LOCKER===22000,'locker follows later transfer '+JSON.stringify(d2.close.lines));
  // Counted once in a while: the entered amount is kept.
  r=await api('POST','/v1/shift-counts',admin,{kind:'CLOSE',lines:[...close2,{key:'LOCKER',cents:21500,note:'counted'}]});
  must(r.status===200 && r.json.count.lines.find(l=>l.key==='LOCKER').cents===21500,'counted locker kept');
  d2=buildDaySummary(shop,day2).counts.find(x=>x.shiftId===s2);
  must(d2.close.lines.find(l=>l.key==='LOCKER').cents===21500 && d2.expected.LOCKER===22000,'counted locker vs expected for Analytics');
  pass('locker-worked-out-or-counted');
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
finally { server?.close(); }
