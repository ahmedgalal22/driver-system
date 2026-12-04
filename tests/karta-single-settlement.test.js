import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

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
  // Don’t override an explicit Origin/Cookie/CSRF/Origin the caller already set (needed for the origin/csrf rejection test).
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD' && !opts.headers['Origin']) opts.headers['Origin']=jar?jar.origin: 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  // Avoid the caller passing a body+JSON double-stringify race: if body already string, leave it.
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-single-')); }
function withDB(dir, fn){
  const dbPath=path.join(dir,'karta.db');
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function getLedgerForRow(dir, rowId){
  return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
}
function getActiveLedgerForRow(dir, rowId){
  return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
}
function getReceiptRow(dir, rowId){
  return withDB(dir, db=> db.prepare(`SELECT * FROM receipt_rows WHERE row_id=?`).get(rowId));
}
function getDriver(dir, id){
  return withDB(dir, db=> db.prepare(`SELECT * FROM drivers WHERE id=?`).get(id));
}
function getVehicle(dir, id){
  return withDB(dir, db=> db.prepare(`SELECT * FROM vehicles WHERE id=?`).get(id));
}
function countLedger(dir, where='1=1'){
  return withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE ${where}`).get().c);
}
function insertLedgerLeg(dir, leg){
  withDB(dir, db=>{
    const cols=Object.keys(leg); const ph=cols.map(()=>'?').join(',');
    const sql=`INSERT INTO vehicle_ledger (${cols.map(c=>`"${c}"`).join(',')}) VALUES (${ph})`;
    db.prepare(sql).run(...cols.map(c=> leg[c]));
  });
}

async function setupAuth(dir, srv){
  const origin=srv._origin;
  let res=await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'single-karta-pw'})});
  assert.ok([200,201].includes(res.status), 'setup');
  res=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'single-karta-pw'})});
  assert.equal(res.status,200,'login');
  const lj=await res.json();
  const jar={ origin, cookies: (res.headers.get('set-cookie')?.match(/karta_sid=[^;]+/)||[])[0], csrf: lj.csrfToken };
  assert.ok(jar.cookies && jar.csrf);
  return jar;
}

// Helper to create owner/vehicle/driver via API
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

// Helper to create receipt with one row via POST /api/receipts (creates creation legs)
async function createReceiptWithRow(dir, srv, jar, {owner, vehicle, driver, price=null, amountOverride=null}){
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
    driver_settlement_price: price, // may be null or numeric
    loading:'طنطا', destination:'القاهرة',
    office:null,
    advance:0, weight:0, deficit:0, officeAmount:0, discount:0, add:0,
    net:10, sarf:0,
    kartano:'K-'+rowId.slice(0,4),
    date:'2026-10-10', type:'test', payment_status:'unpaid', row_order:0
  }];
  const total=10;
  const payload={ id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name||owner.vehicle_number, receipt_date:'2026-10-10', total, rows };
  let res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
  if(res.status!==201){
    const txt=await res.text().catch(()=> '');
    assert.equal(res.status,201, `create receipt ${receiptId}: ${txt.slice(0,500)}`);
  }
  return {rowId, receiptId, rows};
}

describe('POST /api/karta/settlements — single Karta creation (SQLite)', ()=>{

  it('1 successful single settlement creates exact two legs with correct fields', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      // verify pre-condition: no settlement yet, but creation legs exist
      let preActive=getActiveLedgerForRow(dir,rowId);
      assert.equal(preActive.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'pre: 1 creation vehicle_balance');
      assert.equal(preActive.filter(l=> l.type==='driver_karta_payment').length,0,'pre: 0 settlement');

      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id: rowId, driver_id: driver.id, amount: 75.50, date:'2026-10-15', note:'تسوية اختبار'}}, jar);
      if(res.status!==201){
        const txt=await res.text().catch(()=> '');
        assert.equal(res.status,201, `create settlement 201: ${txt.slice(0,800)}`);
      }
      let body=await res.json();
      assert.equal(body.success,true);
      assert.equal(body.row_id,rowId);
      assert.ok(body.settlement_group_id,'group id');
      assert.ok(body.driver_ledger_id,'driver ledger id');
      assert.ok(body.vehicle_ledger_id,'vehicle ledger id');
      assert.equal(body.amount_cents,7550);
      assert.equal(body.date,'2026-10-15');

      // verify ledger legs
      let ledger=getLedgerForRow(dir,rowId);
      let driverLeg=ledger.find(l=> String(l.id)===String(body.driver_ledger_id));
      let vehicleLeg=ledger.find(l=> String(l.id)===String(body.vehicle_ledger_id));
      assert.ok(driverLeg,'driver leg found');
      assert.ok(vehicleLeg,'vehicle leg found');

      assert.equal(driverLeg.type,'driver_karta_payment');
      assert.equal(driverLeg.effect,null);
      assert.equal(driverLeg.reference_type,'receipt_row');
      assert.equal(driverLeg.reference_id,rowId);
      assert.equal(driverLeg.amount,-7550,'driver negative');
      assert.equal(driverLeg.owner_id,driver.id);
      assert.equal(driverLeg.client_type,'driver');
      assert.equal(driverLeg.vehicle_id,vehicle.id);
      assert.equal(driverLeg.settlement_group_id,body.settlement_group_id);
      assert.equal(driverLeg.batch_id,null);
      assert.equal(driverLeg.is_reversed,0);
      assert.equal(driverLeg.date,'2026-10-15');
      assert.ok(driverLeg.applied_at,'applied_at exists');

      assert.equal(vehicleLeg.type,'withdraw');
      assert.equal(vehicleLeg.effect,'karta_settlement_charge');
      assert.equal(vehicleLeg.reference_type,'receipt_row');
      assert.equal(vehicleLeg.reference_id,rowId);
      assert.equal(vehicleLeg.amount,7550,'vehicle positive');
      assert.equal(vehicleLeg.owner_id,vehicle.owner_id);
      assert.equal(vehicleLeg.client_type,'owner');
      assert.equal(vehicleLeg.vehicle_id,vehicle.id);
      assert.equal(vehicleLeg.vehicle_plate,vehicle.plate);
      assert.equal(vehicleLeg.settlement_group_id,body.settlement_group_id);
      assert.equal(vehicleLeg.batch_id,null);
      assert.equal(vehicleLeg.is_reversed,0);

      // shared group id
      assert.equal(driverLeg.settlement_group_id,vehicleLeg.settlement_group_id);
      assert.equal(Math.abs(driverLeg.amount), vehicleLeg.amount);

      // creation legs unchanged
      let active=getActiveLedgerForRow(dir,rowId);
      assert.equal(active.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'creation still 1');
      assert.equal(active.filter(l=> l.effect==='receipt_row_company_charge').length,0,'no company (office null)');
      assert.equal(countLedger(dir,`is_reversed=0 AND deleted_at IS NULL AND reference_id='${rowId}'`),3,'3 active total (1 creation +2 settlement)');

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2a concurrent exactly-one-success (10 parallel requests)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const results=await Promise.all([...Array(10)].map(()=>
        fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:42}}, jar)
          .then(r=> ({status:r.status, _r:r})).catch(e=> ({status:0,error:e.message}))
      ));
      const successes=results.filter(r=> r.status===201).length;
      const conflicts=results.filter(r=> r.status===409).length;
      assert.equal(successes,1,`exactly 1 success, got ${successes} statuses=[${results.map(r=>r.status).join(',')}]`);
      assert.equal(conflicts,9,`exactly 9 conflicts, got ${conflicts}`);
      let active=getActiveLedgerForRow(dir,rowId);
      assert.equal(active.filter(l=> String(l.reference_id)===String(rowId) && String(l.type)==='driver_karta_payment').length,1,'exactly 1 driver leg');
      assert.equal(active.filter(l=> String(l.effect)==='karta_settlement_charge').length,1,'exactly 1 vehicle charge');
      assert.equal(countLedger(dir,`is_reversed=0 AND deleted_at IS NULL AND reference_id='${rowId}'`),3,'3 active total');
      // verify all conflicts have same group? second insert rollback leaves no extra legs
      let ledger=getLedgerForRow(dir,rowId);
      let groups=[...new Set(ledger.filter(l=> l.settlement_group_id).map(l=> String(l.settlement_group_id)))];
      // only 1 settlement group (creation has no group)
      assert.equal(groups.length,1,'single settlement_group_id');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2 settlement_group_id shared by exactly two legs, batch_id null', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      let ledger=getLedgerForRow(dir,rowId);
      let groupLegs=ledger.filter(l=> String(l.settlement_group_id)===String(body.settlement_group_id));
      assert.equal(groupLegs.length,2,'exactly 2 legs share group');
      assert.ok(groupLegs.every(l=> l.batch_id===null),'batch_id null');
      // ensure no other legs share this group
      let otherGroupCount=withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE settlement_group_id=? AND settlement_group_id IS NOT NULL`).get(body.settlement_group_id).c);
      assert.equal(otherGroupCount,2);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3 existing active settlement rejection (complete)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:20}}, jar);
      assert.equal(res.status,201);
      let beforeActive=getActiveLedgerForRow(dir,rowId);
      let beforeCount=countLedger(dir,`is_reversed=0 AND deleted_at IS NULL`);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:30}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.ok(body.code==='settlement_active' || body.code==='settlement_state_conflict' || body.message.includes('already has an active settlement') || body.message.includes('active settlement') || body.message.includes('تسوية نشطة') || body.message.includes('تسوية') );
      let afterActive=getActiveLedgerForRow(dir,rowId);
      assert.equal(afterActive.length,beforeActive.length,'no new legs');
      assert.equal(countLedger(dir,`is_reversed=0 AND deleted_at IS NULL`),beforeCount,'no global change');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('4 partial/orphaned settlement rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // manually insert partial: only driver leg
      const now=Date.now(); const iso=new Date().toISOString();
      const gid=crypto.randomUUID();
      insertLedgerLeg(dir,{
        owner_id:driver.id, owner_name:null, client_id:null, client_type:'driver', client_name:null,
        vehicle_id:vehicle.id, vehicle_plate:vehicle.plate, type:'driver_karta_payment', effect:null, amount:-5000, reference_type:'receipt_row', reference_id:rowId,
        date:'2026-10-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'partial', batch_id:null, settlement_group_id:gid,
        created_at:now, updated_at:now, deleted_at:null
      });
      assert.equal(getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment').length,1,'partial inserted');
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:20}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.ok(body.message.includes('partial') || body.code==='settlement_state_conflict' || body.message.includes('active settlement') || body.message.includes('غير مكتملة') || body.message.includes('تسوية'));
      // orphan vehicle-only
      // clean up partial first by reversing it to allow next test in same DB? Create new row for orphan
      const {rowId: rowId2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const gid2=crypto.randomUUID();
      insertLedgerLeg(dir,{
        owner_id:vehicle.owner_id, owner_name:vehicle.owner_name, client_id:vehicle.owner_id, client_type:'owner', client_name:vehicle.owner_name,
        vehicle_id:vehicle.id, vehicle_plate:vehicle.plate, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id:rowId2,
        date:'2026-10-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'orphan', batch_id:null, settlement_group_id:gid2,
        created_at:now, updated_at:now, deleted_at:null
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId2, driver_id:driver.id, amount:20}}, jar);
      assert.equal(res.status,409);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('5 duplicate/inconsistent settlement rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // duplicate: 2 driver legs + 1 vehicle leg (duplicate state)
      const now=Date.now(); const iso=new Date().toISOString();
      const gidA=crypto.randomUUID(); const gidB=crypto.randomUUID();
      insertLedgerLeg(dir,{
        owner_id:driver.id, client_type:'driver', type:'driver_karta_payment', amount:-5000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup1', batch_id:null, settlement_group_id:gidA, created_at:now, updated_at:now, deleted_at:null
      });
      insertLedgerLeg(dir,{
        owner_id:driver.id, client_type:'driver', type:'driver_karta_payment', amount:-6000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup2', batch_id:null, settlement_group_id:gidB, created_at:now, updated_at:now, deleted_at:null
      });
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:20}}, jar);
      assert.equal(res.status,409);
      // inconsistent: driver and vehicle legs different group_id
      const {rowId: rowId2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const gid1=crypto.randomUUID(); const gid2=crypto.randomUUID();
      insertLedgerLeg(dir,{
        owner_id:driver.id, client_type:'driver', type:'driver_karta_payment', amount:-4000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rowId2, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'inc1', batch_id:null, settlement_group_id:gid1, created_at:now, updated_at:now, deleted_at:null
      });
      insertLedgerLeg(dir,{
        owner_id:vehicle.owner_id, client_type:'owner', type:'withdraw', effect:'karta_settlement_charge',amount:4000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rowId2, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'inc2', batch_id:null, settlement_group_id:gid2, created_at:now, updated_at:now, deleted_at:null
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId2, driver_id:driver.id, amount:20}}, jar);
      assert.equal(res.status,409);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6 wrong driver rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // create another driver
      let res=await fetchWithCookies(`${srv._origin}/api/drivers`, {method:'POST', body:{name:'غريب'}}, jar);
      assert.equal(res.status,201);
      const otherDriver=await res.json();
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:otherDriver.id, amount:30}}, jar);
      assert.equal(res.status,400);
      let body=await res.json();
      assert.ok(body.message.includes('does not belong') || body.message.includes('السائق'));
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7 missing/deleted row rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // missing
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:'nonexistent-row-'+crypto.randomUUID(), driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,404);
      // deleted (soft-delete receipt row directly via DB)
      withDB(dir, db=>{
        db.prepare(`UPDATE receipt_rows SET deleted_at=?, updated_at=? WHERE row_id=?`).run(Date.now(), Date.now(), rowId);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,404);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('8 missing/inactive vehicle rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // missing vehicle_id mismatch
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10, vehicle_id: vehicle.id+'-wrong'}}, jar);
      assert.equal(res.status,400);
      // inactive vehicle (soft-delete)
      withDB(dir, db=>{
        db.prepare(`UPDATE vehicles SET deleted_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), vehicle.id);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,404);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('9 invalid, zero, negative, non-finite amount rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const cases=[
        {amount:0, label:'zero'},
        {amount:-5, label:'negative'},
        {amount:'', label:'empty string'},
        {amount:NaN, label:'NaN'},
        {amount:Infinity, label:'Infinity'},
        {amount:null, label:'null'},
        {amount:'abc', label:'abc'},
      ];
      for(const c of cases){
        let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:c.amount}}, jar);
        assert.equal(res.status,400, `reject ${c.label} amount ${c.amount}`);
        let body=await res.json();
        assert.ok(body.code==='validation' || body.message.includes('amount must be a finite value greater than zero') || body.message.includes('المبلغ') );
      }
      // verify no settlement created
      assert.equal(countLedger(dir, `reference_id='${rowId}' AND type='driver_karta_payment' AND is_reversed=0`),0,'no settlement after invalid amounts');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('10 invalid date rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10, date:'not-a-date'}}, jar);
      assert.equal(res.status,400);
      let body=await res.json();
      assert.ok(body.message.includes('date must be a valid ISO date') || body.message.includes('التاريخ غير صالح') || body.message.includes('التاريخ'));
      // valid date should succeed (test default date path)
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10, date:'2026-12-01'}}, jar);
      assert.equal(res.status,201);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('11 second ledger insert failure rolls back first (via trigger)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      const beforeCount=countLedger(dir,`reference_id='${rowId}' AND is_reversed=0 AND deleted_at IS NULL`);
      // Create trigger that aborts second insert (vehicle leg)
      withDB(dir, db=>{
        db.exec(`
          CREATE TRIGGER fail_second_insert BEFORE INSERT ON vehicle_ledger
          WHEN NEW.type='withdraw' AND NEW.effect='karta_settlement_charge' AND NEW.reference_id='${rowId}'
          BEGIN
            SELECT RAISE(ABORT, 'simulated second insert failure');
          END;
        `);
      });
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:25, date:'2026-10-20'}}, jar);
      // Should be 400 validation / 500 due to trigger abort -> caught as 400 with sanitized message
      assert.ok([400,500].includes(res.status), `trigger failure status ${res.status}`);
      let body=await res.json();
      assert.ok(body.message.includes('simulated second insert failure') || body.code==='validation' || body.code==='internal');
      // verify no partial: no driver leg inserted either (rolled back)
      let afterCount=countLedger(dir,`reference_id='${rowId}' AND is_reversed=0 AND deleted_at IS NULL`);
      assert.equal(afterCount,beforeCount,'no partial after trigger abort');
      let driverLegs=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND type='driver_karta_payment'`).all(rowId));
      // driver leg should not exist (rolled back)
      assert.equal(driverLegs.filter(l=> l.is_reversed===0 && l.deleted_at===null).length,0,'driver leg rolled back');
      // cleanup trigger
      withDB(dir, db=>{ db.exec(`DROP TRIGGER IF EXISTS fail_second_insert`); });
      // now without trigger, settlement should succeed
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:25}}, jar);
      assert.equal(res.status,201);
    }finally{ 
      try{ withDB(dir, db=>{ try{ db.exec(`DROP TRIGGER IF EXISTS fail_second_insert`);}catch{} }); }catch{}
      await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); 
    }
  });

  it('12 concurrent requests for same row produce exactly one success and one conflict', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // two concurrent POSTs
      const p1=fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:60, date:'2026-10-22'}}, jar);
      const p2=fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:60, date:'2026-10-22'}}, jar);
      const [r1,r2]=await Promise.all([p1,p2]);
      const statuses=[r1.status,r2.status].sort();
      assert.deepEqual(statuses,[201,409], `concurrent statuses ${r1.status},${r2.status}`);
      // verify exactly 2 legs total (one successful settlement)
      let active=getActiveLedgerForRow(dir,rowId);
      let settlements=active.filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(settlements.length,2,'exactly 2 settlement legs after concurrent');
      assert.equal(settlements.filter(l=> l.type==='driver_karta_payment').length,1);
      assert.equal(settlements.filter(l=> l.effect==='karta_settlement_charge').length,1);
      // ensure only one group
      let groups=new Set(settlements.map(l=> l.settlement_group_id));
      assert.equal(groups.size,1);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('13 unrelated receipt creation legs and balances remain unchanged', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // capture creation balances before settlement
      let beforeLedger=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      let beforeVehicle=beforeLedger.find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(beforeVehicle,'creation vehicle exists');
      let beforeAmount=beforeVehicle.amount;
      // also create another receipt with different row (unrelated)
      const {rowId: otherRowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      let otherBefore=getActiveLedgerForRow(dir,otherRowId);
      // perform settlement on first row
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:45}}, jar);
      assert.equal(res.status,201);
      // verify creation leg unchanged
      let afterLedger=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      let afterVehicle=afterLedger.find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(afterVehicle,'still exists');
      assert.equal(afterVehicle.id,beforeVehicle.id,'same id');
      assert.equal(afterVehicle.amount,beforeAmount,'same amount');
      // verify other row untouched
      let otherAfter=getActiveLedgerForRow(dir,otherRowId);
      assert.equal(otherAfter.length,otherBefore.length,'unrelated row unchanged');
      assert.equal(otherAfter[0].id,otherBefore[0].id);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('14 vehicle_id exact match validation', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // correct vehicle_id should succeed
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:10, vehicle_id:vehicle.id}}, jar);
      assert.equal(res.status,201);
      // create another row for mismatch test
      const {rowId: rowId2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId2, driver_id:driver.id, amount:10, vehicle_id:'wrong-vehicle-id'}}, jar);
      assert.equal(res.status,400);
      let body=await res.json();
      assert.ok(body.message.includes('caller vehicle_id does not match') || body.message.includes('لا يطابق'));
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('15 auth/origin/csrf protection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver});
      // without auth (no cookie)
      let res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin}, body: JSON.stringify({row_id:rowId, driver_id:driver.id, amount:10})});
      assert.equal(res.status,401);
      // with auth but without CSRF
      res=await fetch(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin, 'Cookie':jar.cookies}, body: JSON.stringify({row_id:rowId, driver_id:driver.id, amount:10})});
      assert.equal(res.status,403);
      // with auth+csrf but wrong Origin
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', headers:{'Origin':'http://evil.com'}, body:{row_id:rowId, driver_id:driver.id, amount:10}}, jar);
      assert.equal(res.status,403);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
