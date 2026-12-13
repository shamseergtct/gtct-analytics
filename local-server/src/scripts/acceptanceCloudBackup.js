/** Weekly encrypted backup: streamed (any size), same file format, opens with backup-decrypt.mjs, sent in parts. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, ensureDataDirs } from '../config.js';
import { openDatabase, runMigrations, getDb } from '../db/db.js';
import { seedSampleData } from '../seed/sampleData.js';
import { initLogger } from '../util/logger.js';
import { encryptBackup, encryptBackupFile, sendBackup } from '../services/cloudDayClose.js';

const here=path.dirname(fileURLToPath(import.meta.url));
const decryptScript=path.resolve(here,'../../scripts/backup-decrypt.mjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'gtct-cbk-'));
process.env.GTCT_LOCAL_DATA_DIR=root;
const config=loadConfig({mode:'http'});
let passed=0;
function must(ok,msg){if(!ok)throw Error(msg);}
function pass(name){console.log('PASS '+name);passed++;}
const sha=(f)=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const big=process.argv.includes('--big');
try {
  ensureDataDirs(config);initLogger(config.logDir);openDatabase(config.dbPath);
  await runMigrations(getDb());seedSampleData(config);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const pub=publicKey.export({type:'spki',format:'pem'});
  const keyFile=path.join(root,'test-private.pem');
  fs.writeFileSync(keyFile, privateKey.export({type:'pkcs8',format:'pem'}));

  // 1. Streamed file opens with the restore script and gives back the same database.
  const snap=path.join(root,'snap.sqlite');
  await getDb().backup(snap);
  const enc=path.join(root,'b.gtctbk');
  const size=await encryptBackupFile(snap,enc,pub,'test-key');
  must(size===fs.statSync(enc).size && fs.readFileSync(enc).subarray(0,8).toString()==='GTCTBK1\n','bad file');
  const out=path.join(root,'restored.sqlite');
  execFileSync(process.execPath,[decryptScript,enc,keyFile,out]);
  must(sha(out)===sha(snap),'restored database differs');
  pass('streamed-backup-restores-exactly');

  // 2. An old (in-memory) backup still opens with the new restore script.
  const old=path.join(root,'old.gtctbk');
  fs.writeFileSync(old, encryptBackup(zlib.gzipSync(fs.readFileSync(snap)), pub, 'test-key'));
  const out2=path.join(root,'restored-old.sqlite');
  execFileSync(process.execPath,[decryptScript,old,keyFile,out2]);
  must(sha(out2)===sha(snap),'old backup restore differs');
  pass('old-format-still-opens');

  // 3. Damaged file is refused and leaves nothing half-written.
  const bad=path.join(root,'bad.gtctbk');
  const b=fs.readFileSync(enc); b[b.length-5]^=0xff; fs.writeFileSync(bad,b);
  let refused=false;
  try { execFileSync(process.execPath,[decryptScript,bad,keyFile,path.join(root,'bad.sqlite')],{stdio:'pipe'}); } catch { refused=true; }
  must(refused && !fs.existsSync(path.join(root,'bad.sqlite')) && !fs.existsSync(path.join(root,'bad.sqlite.partial')),'damaged file accepted');
  pass('damaged-backup-refused');

  // 4. sendBackup: parts arrive in order, joined they equal the file; size + sha256 match; temp files removed.
  {
    if (big) {
      // Make the database bigger than one 8 MB part (and, with --big, past 2 GB).
      const db=getDb();
      db.exec(`CREATE TABLE IF NOT EXISTS _filler(x BLOB)`);
      const ins=db.prepare(`INSERT INTO _filler VALUES (?)`);
      const target=Number(process.env.FILL_MB||2300)*1048576; let n=0;
      while(n<target){ db.transaction(()=>{ for(let i=0;i<64;i++){ ins.run(crypto.randomBytes(1048576)); n+=1048576; } })(); }
    }
    const parts=[]; let done=null; const rx=crypto.createHash('sha256'); let rxBytes=0; let rxCount=0; let first=null;
    const server=http.createServer((req,res)=>{ const chunks=[]; req.on('data',c=>chunks.push(c)); req.on('end',()=>{
      const u=new URL(req.url,'http://x'); const body=Buffer.concat(chunks);
      if(u.searchParams.get('action')==='backup-part'){ const i=Number(u.searchParams.get('part')); if(i!==rxCount) throw new Error('part out of order'); rxCount++; rx.update(body); rxBytes+=body.length; if(i===0) first=body.subarray(0,8); if(!big) parts[i]=body; }
      else if(u.searchParams.get('action')==='backup-done'){ done=JSON.parse(body.toString()); }
      res.writeHead(200,{'Content-Type':'application/json'}); res.end('{"ok":true}'); }); });
    await new Promise(y=>server.listen(0,'127.0.0.1',y));
    const target={url:`http://127.0.0.1:${server.address().port}/restaurantDeliveryBridge`, clientId:'c1', headers:{}};
    const t0=Date.now();
    const r=await sendBackup(config.testTenantId,'2026-W50',target,config,{publicKeyPem:pub,keyId:'test-key'});
    // The parts joined are a backup that opens with the restore script.
    globalThis.joinedFile=path.join(root,'sent.gtctbk');
    server.close();
    must(done && done.parts===rxCount,`parts ${rxCount} done ${JSON.stringify(done)}`);
    must(rxBytes===done.bytes && done.bytes===r.bytes,'size mismatch');
    must(rx.digest('hex')===done.sha256,'sha mismatch');
    must(first.toString()==='GTCTBK1\n','not a backup file');
    must(!fs.readdirSync(root).some(f=>/^cloud-backup-/.test(f)),'temp files left');
    if (!big) {
    fs.writeFileSync(globalThis.joinedFile, Buffer.concat(parts));
    const out3=path.join(root,'sent.sqlite');
    execFileSync(process.execPath,[decryptScript,globalThis.joinedFile,keyFile,out3]);
    must(fs.statSync(out3).size>0,'sent backup did not open');
    fs.rmSync(out3); fs.rmSync(globalThis.joinedFile);
    }
    console.log(`  sent ${rxCount} parts, ${(done.bytes/1048576).toFixed(1)} MB in ${((Date.now()-t0)/1000).toFixed(1)} s`);
    pass('backup-sent-in-parts');
  }
  console.log(`\n${passed} passed`);
} catch (e) { console.error('FAIL', e.stack||e); process.exitCode=1; }
