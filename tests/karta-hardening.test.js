import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeError } from '../server/utils/errors.js';

// Reuse harness from karta-single tests
function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h,0x01000193);} return h>>>0; }
function normalizedDataDir(p){ let n=path.resolve(p).replace(/\\/g,'\\\\'); n=n.replace(/\\+$/,''); return n.toLowerCase(); }
function getPort(dataDir){ return 33100 + (fnv1a(normalizedDataDir(dataDir)) % 10000); }
async function startServer(dataDir){
  const port=getPort(dataDir);
  const origin=`http://127.0.0.1:${port}`;
  const cwd = process.cwd().endsWith('driver-system') ? process.cwd() : path.resolve(process.cwd(),'driver-system');
  const child=spawn(process.execPath, ['server/index.js'], { env:{...process.env, DATA_DIR:dataDir, PORT:String(port)}, cwd, stdio:['ignore','pipe','pipe'] });
  child._origin=origin; child._port=port;
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=> reject(new Error('server start timeout '+origin)), 10000);
    let out=''; const onData=(d)=>{ out+=String(d); if(out.includes('Karta server listening')||out.includes(origin)){ clearTimeout(timeout); setTimeout(resolve,400); } };
    child.stdout.on('data',onData); child.stderr.on('data',onData);
    child.on('error',(e)=>{ clearTimeout(timeout); reject(e); });
    child.on('exit',(code)=>{ if(code!==0 && code!==null){ clearTimeout(timeout); reject(new Error('server exit '+code+' out='+out)); }});
  });
  for(let i=0;i<30;i++){ try{ const r=await fetch(`${origin}/api/health`); if(r.ok) break; }catch{} await new Promise(r=>setTimeout(r,120)); }
  return child;
}
function stopServer(child){ return new Promise(res=>{ if(!child||child.killed) return res(); child.kill('SIGTERM'); const t=setTimeout(()=>{ try{ child.kill('SIGKILL'); }catch{} res(); },2000); child.on('exit',()=>{ clearTimeout(t); res(); }); }); }
async function fetchWithCookies(url, opts={}, jar){
  opts.headers = opts.headers||{};
  if(jar && jar.cookies) opts.headers['Cookie']=jar.cookies;
  if(jar && jar.csrf) opts.headers['X-CSRF-Token']=jar.csrf;
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD' && !opts.headers['Origin']) opts.headers['Origin']=jar?jar.origin: 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-hard-')); }
function withDB(dir, fn){
  const dbPath=path.join(dir,'karta.db');
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function countLedger(dir, where='1=1'){
  return withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE ${where}`).get().c);
}
function getActiveLedgerForRow(dir, rowId){
  return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
}
async function setupAuthClean(dir, srv, pwd='hardening-pw'){
  const origin=srv._origin;
  let res=await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:pwd})});
  assert.ok([200,201].includes(res.status), 'setup '+res.status);
  res=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:pwd})});
  assert.equal(res.status,200,'login');
  const lj=await res.json();
  const jar={ origin, cookies: (res.headers.get('set-cookie')?.match(/karta_sid=[^;]+/)||[])[0], csrf: lj.csrfToken };
  assert.ok(jar.cookies && jar.csrf);
  return jar;
}
async function createFixtures(dir, srv, jar){
  const origin=srv._origin;
  let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'OWN-'+crypto.randomUUID().slice(0,6)}}, jar);
  assert.equal(res.status,201);
  const owner=await res.json();
  res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'PL-'+crypto.randomUUID().slice(0,6), owner_id: owner.id}}, jar);
  assert.equal(res.status,201);
  const vehicle=await res.json();
  res=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'سائق-'+crypto.randomUUID().slice(0,6)}}, jar);
  assert.equal(res.status,201);
  const driver=await res.json();
  return {owner, vehicle, driver};
}
async function createReceiptWithRow(dir, srv, jar, {owner, vehicle, driver}){
  const origin=srv._origin;
  const rowId=crypto.randomUUID();
  const receiptId=crypto.randomUUID();
  const rows=[{
    row_id: rowId,
    driver_id: driver.id,
    driver_name: driver.name,
    vehicle_id: vehicle.id,
    vehicle_plate: vehicle.plate,
    driver_price: 10,
    driver_settlement_price: null,
    loading:'طنطا', destination:'القاهرة',
    office:null,
    advance:0, weight:0, deficit:0, officeAmount:0, discount:0, add:0,
    net:10, sarf:0,
    kartano:'K-'+rowId.slice(0,4),
    date:'2026-10-10', type:'test', payment_status:'unpaid', row_order:0
  }];
  const payload={ id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name||owner.vehicle_number, receipt_date:'2026-10-10', total:10, rows };
  let res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
  if(res.status!==201){ const txt=await res.text().catch(()=> ''); assert.equal(res.status,201, `create receipt ${txt.slice(0,500)}`); }
  return {rowId, receiptId};
}

describe('Karta hardening — Arabic messages, 600-char limit, rate limiting', ()=>{

  // 1. Arabic error messages - representative
  it('1a Arabic validation/missing/ownership/already-settled messages', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='hard-pwd-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});

      // missing row_id — use distinct IP to avoid rate-limit interference in this multi-check test
      let ipCounter=1;
      const nextIp=()=> `10.1.1.${ipCounter++}`;
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,400);
      let b=await res.json(); assert.ok(b.message.includes('معرّف سطر الكارتة مطلوب') || b.message.includes('سطر الكارتة'));

      // missing driver_id
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, amount:10}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('معرّف السائق مطلوب'));

      // amount invalid
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:driver.id, amount:0}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('المبلغ') && b.message.includes('أكبر من صفر'));

      // date invalid
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:driver.id, amount:10, date:'not-a-date'}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('التاريخ'));

      // missing record 404
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:'no-such-'+crypto.randomUUID(), driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,404); b=await res.json(); assert.ok(b.message.includes('غير موجود') || b.message.includes('محذوف'));

      // wrong driver ownership
      let res2=await fetchWithCookies(`${srv._origin}/api/drivers`, {method:'POST', body:{name:'غريب'}}, jar);
      const otherDriver=await res2.json();
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:otherDriver.id, amount:10}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('لا يتبع') || b.message.includes('السائق'));

      // vehicle mismatch
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:driver.id, amount:10, vehicle_id:'wrong-id'}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('لا يطابق') || b.message.includes('المركبة'));

      // already settled 409
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:driver.id, amount:15}}, jar);
      assert.equal(res.status,201);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId, driver_id:driver.id, amount:15}}, jar);
      assert.equal(res.status,409); b=await res.json(); assert.ok(b.message.includes('تسوية نشطة') || b.message.includes('تسوية'));

      // inconsistent pair 409 (partial)
      const {rowId: rowId2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const now=Date.now(); const iso=new Date().toISOString(); const gid=crypto.randomUUID();
      withDB(dir, db=>{
        db.prepare(`INSERT INTO vehicle_ledger ("owner_id","client_type","type","amount","reference_type","reference_id","date","applied_at","is_reversed","note","batch_id","settlement_group_id","created_at","updated_at","deleted_at","vehicle_id") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(driver.id,'driver','driver_karta_payment',-5000,'receipt_row',rowId2,'2026-10-10',iso,0,'partial',null,gid,now,now,null,vehicle.id);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId2, driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,409); b=await res.json(); assert.ok(b.message.includes('غير مكتملة') || b.message.includes('مكررة') || b.message.includes('تسوية'));

      // internal details not leaked for SQL trigger
      const {rowId: rowId3}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      withDB(dir, db=>{
        db.exec(`CREATE TRIGGER fail_test BEFORE INSERT ON vehicle_ledger WHEN NEW.reference_id='${rowId3}' AND NEW.type='withdraw' BEGIN SELECT RAISE(ABORT, '/tmp/some/karta.db leaked path should be hidden'); END;`);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':nextIp()}, body:{row_id:rowId3, driver_id:driver.id, amount:10}}, jar);
      assert.ok([400,500].includes(res.status));
      b=await res.json();
      // must not leak raw path or stack
      assert.ok(!b.message.includes('/tmp/') && !b.message.includes('karta.db') && !b.message.includes('at ') , 'no leak raw path');
      assert.ok(b.message.includes('حدث خطأ داخلي') || b.message.includes('خطأ'), 'Arabic generic');
      withDB(dir, db=>{ try{ db.exec(`DROP TRIGGER fail_test`);}catch{} });

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('1b Arabic auth/csrf/origin and unexpected server error', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='hard-pwd2-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});

      // auth required 401 Arabic
      let res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin}, body: JSON.stringify({row_id:rowId, driver_id:driver.id, amount:10})});
      assert.equal(res.status,401); let b=await res.json(); assert.ok(b.message.includes('المصادقة') && b.code==='auth');

      // csrf missing 403 Arabic
      res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin, 'Cookie':jar.cookies}, body: JSON.stringify({row_id:rowId, driver_id:driver.id, amount:10})});
      assert.equal(res.status,403); b=await res.json(); assert.ok(b.message.includes('CSRF') && b.code==='csrf');

      // origin missing 403 Arabic
      res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Cookie':jar.cookies, 'X-CSRF-Token':jar.csrf}, body: JSON.stringify({row_id:rowId, driver_id:driver.id, amount:10})});
      assert.equal(res.status,403); b=await res.json(); assert.ok((b.message.includes('Origin') || b.message.includes('أصل')) && b.code==='origin');

      // unexpected error hidden: trigger that throws SQLite syntax
      const {rowId: rowId2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      withDB(dir, db=>{
        db.exec(`CREATE TRIGGER fail_internal BEFORE INSERT ON vehicle_ledger WHEN NEW.reference_id='${rowId2}' BEGIN SELECT RAISE(ABORT, 'SQLITE_ERROR: leaked internal'); END;`);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId2, driver_id:driver.id, amount:10}}, jar);
      assert.ok([400,500].includes(res.status));
      b=await res.json();
      assert.ok(!b.message.toLowerCase().includes('sqlite'), 'SQL not leaked');
      assert.ok(b.message.includes('حدث خطأ داخلي') || b.message.includes('خطأ'));
      withDB(dir, db=>{ try{ db.exec(`DROP TRIGGER fail_internal`);}catch{} });

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  // 2. Document and test 600-char limit
  it('2 sanitizeError 600-char limit documented and Arabic readable', async ()=>{
    // direct unit test of sanitizeError
    const { sanitizeError } = await import('../server/utils/errors.js');
    // Check file contains documentation comment
    const errorsContent=fs.readFileSync(path.resolve('server/utils/errors.js'),'utf8');
    assert.ok(errorsContent.includes('600-character') || errorsContent.includes('600'), 'documentation of 600 limit exists');
    assert.ok(errorsContent.includes('intentional') || errorsContent.includes('safety limit') || errorsContent.includes('response-length'), 'explanation exists');

    // Create extremely long message (2000 chars) with Arabic prefix + leaked paths
    const longMsg = 'أ'.repeat(100) + ' /tmp/karta.db leak '.repeat(200) + ' b'.repeat(1000);
    const sanitized = sanitizeError(new Error(longMsg));
    assert.ok(sanitized.length <= 600, `sanitized never exceeds 600 got ${sanitized.length}`);
    assert.ok(sanitized.length === 600 || sanitized.length < 600 && sanitized.length>0);
    // Arabic readable: should still contain Arabic char
    assert.ok(sanitized.includes('أ'), 'Arabic still readable after sanitization');
    // Should not contain raw leaked path
    assert.ok(!sanitized.includes('/tmp/karta.db'), 'leaked path stripped');
    assert.ok(!sanitized.includes('/home'), 'home path stripped');

    // Short Arabic message should be unchanged (not truncated)
    const shortArabic = 'المبلغ يجب أن يكون رقمًا صالحًا أكبر من صفر';
    const shortSan = sanitizeError(new Error(shortArabic));
    assert.equal(shortSan, shortArabic, 'short Arabic not truncated');

    // 600 exactly: ensure slice is correct
    const exact600 = 'x'.repeat(600);
    assert.equal(sanitizeError(new Error(exact600)).length, 600);
    const over600 = 'y'.repeat(601);
    assert.equal(sanitizeError(new Error(over600)).length, 600);

    // Also verify via API: create settlement with amount that triggers Arabic error and check length <=600
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='hard-pwd3-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:0}}, jar);
      assert.equal(res.status,400); let b=await res.json(); assert.ok(b.message.length <= 600); assert.ok(b.message.includes('المبلغ'));
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  // 3. Rate limiting tests
  it('3a ten requests same IP not 429, eleventh is 429 Arabic', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='rate-pwd-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // create 11 rows for 11 requests (same IP)
      const rows=[];
      for(let i=0;i<11;i++){
        const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
        rows.push(rowId);
      }
      const results=[];
      for(let i=0;i<10;i++){
        let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rows[i], driver_id:driver.id, amount:10}}, jar);
        results.push(res.status);
        assert.notEqual(res.status,429, `request ${i} should not be 429 got ${res.status}`);
        // consume body
        await res.json().catch(()=>res.text());
      }
      // eleventh should be 429
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rows[10], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,429, `eleventh should be 429 got ${res.status}`);
      let b=await res.json();
      assert.equal(b.code,'rate_limited');
      assert.ok(b.message.includes('تجاوز الحد') || b.message.includes('المسموح'), 'Arabic 429');
      assert.ok(!b.message.includes('karta.db') && !b.message.includes('/tmp'), 'no leak');

      // verify first ten transactions actually succeeded (201) - first 10 rows should have settlements
      // Since we already consumed them, check DB: first 10 rows should have 2 settlement legs each (unless some 409 due to duplicate? but they were distinct rows)
      // Count should be 10*2 + creation legs (11) = 21 active? Check that 429 row has no settlement
      let activeForEleventh = getActiveLedgerForRow(dir, rows[10]);
      // should only have creation leg, no settlement
      assert.equal(activeForEleventh.filter(l=> l.type==='driver_karta_payment').length,0, ' eleventh row no settlement due to rate limit');
      assert.equal(activeForEleventh.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1, 'creation still exists');

      // ensure first row did get settlement
      assert.equal(getActiveLedgerForRow(dir, rows[0]).filter(l=> l.type==='driver_karta_payment').length,1, 'first row settled');

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3b different client IP has independent quota', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='rate-pwd-b-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rowsA=[]; const rowsB=[];
      for(let i=0;i<11;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver}); rowsA.push(rowId); }
      for(let i=0;i<5;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver}); rowsB.push(rowId); }

      // Exhaust quota for IP-A (10 requests)
      for(let i=0;i<10;i++){
        let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':'10.0.0.1'}, body:{row_id:rowsA[i], driver_id:driver.id, amount:10}}, jar);
        assert.notEqual(res.status,429);
        await res.text().catch(()=>{});
      }
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':'10.0.0.1'}, body:{row_id:rowsA[10], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,429, 'IP-A eleventh should be 429');

      // Different IP-B should still be allowed (independent quota)
      // Use distinct X-Forwarded-For (trust proxy =1, req.ip will be this)
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':'10.0.0.2'}, body:{row_id:rowsB[0], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,201, 'different IP should be allowed '+res.status+' '+await res.text().catch(()=>''));
      // second request from B also allowed
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'X-Forwarded-For':'10.0.0.2'}, body:{row_id:rowsB[1], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,201);

      // Verify DB: rowsB[0] has settlement, rowsA[10] does not
      assert.equal(getActiveLedgerForRow(dir, rowsB[0]).filter(l=> l.type==='driver_karta_payment').length,1);
      assert.equal(getActiveLedgerForRow(dir, rowsA[10]).filter(l=> l.type==='driver_karta_payment').length,0);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3c rate-limited requests cause no DB mutation and auth/origin/csrf still before limiter', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='rate-pwd-c-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rows=[];
      for(let i=0;i<12;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver}); rows.push(rowId); }

      // Fill quota 10
      for(let i=0;i<10;i++){
        let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rows[i], driver_id:driver.id, amount:10}}, jar);
        assert.equal(res.status,201);
      }
      const beforeCount = countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`);
      const beforeFor11 = getActiveLedgerForRow(dir, rows[10]).length;

      // 11th is rate limited - should be 429, no DB mutation
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rows[10], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,429);
      assert.equal(countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`), beforeCount, 'no global mutation on 429');
      assert.equal(getActiveLedgerForRow(dir, rows[10]).length, beforeFor11, 'no ledger rows added for 429');

      // Auth check still before rate limit: unauthenticated should be 401, not 429, and not consume quota
      // Even though quota exhausted for this IP, unauthenticated request should still be 401 (limiter after auth)
      res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin}, body: JSON.stringify({row_id:rows[11], driver_id:driver.id, amount:10})});
      assert.equal(res.status,401, 'auth before limiter: should be 401 not 429');
      let b=await res.json(); assert.ok(b.message.includes('المصادقة'));

      // Origin check before limiter: wrong origin should be 403, not 429
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Origin':'http://evil.com'}, body:{row_id:rows[11], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,403, 'origin before limiter');
      b=await res.json(); assert.ok(b.message.includes('أصل') || b.code==='origin');

      // CSRF check before limiter: missing CSRF should be 403, not 429
      res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin, 'Cookie':jar.cookies}, body: JSON.stringify({row_id:rows[11], driver_id:driver.id, amount:10})});
      assert.equal(res.status,403, 'csrf before limiter');
      b=await res.json(); assert.ok(b.code==='csrf');

      // Ensure after those 403s, authenticated request still correctly 429 (quota not consumed by unauth)
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rows[11], driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,429, 'still rate limited after invalid-origin/csrf not consuming quota');

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3d concurrent 10-parallel still exactly one 201 nine 409 within quota', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const pwd='rate-conc-'+crypto.randomUUID().slice(0,6);
      const jar=await setupAuthClean(dir,srv,pwd);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const results=await Promise.all([...Array(10)].map(()=>
        fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:42}}, jar)
          .then(r=> ({status:r.status})).catch(e=> ({status:0,error:e.message}))
      ));
      const s201=results.filter(r=> r.status===201).length;
      const s409=results.filter(r=> r.status===409).length;
      const s429=results.filter(r=> r.status===429).length;
      assert.equal(s429,0, `10 parallel should not trigger rate limit, got 429 ${results.map(r=>r.status)}`);
      assert.equal(s201,1, `exactly 1 success got ${s201}`);
      assert.equal(s409,9, `exactly 9 conflicts got ${s409}`);
      let active=getActiveLedgerForRow(dir,rowId);
      assert.equal(active.filter(l=> String(l.type)==='driver_karta_payment').length,1);
      assert.equal(active.filter(l=> l.effect==='karta_settlement_charge').length,1);
      assert.equal(countLedger(dir,`is_reversed=0 AND deleted_at IS NULL AND reference_id='${rowId}'`),3);
      let ledger=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
      let groups=[...new Set(ledger.filter(l=> l.settlement_group_id).map(l=> String(l.settlement_group_id)))];
      assert.equal(groups.length,1,'single group within quota');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
