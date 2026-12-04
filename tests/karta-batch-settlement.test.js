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
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD' && !opts.headers['Origin']) opts.headers['Origin']=jar?jar.origin: 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-batch-')); }
function withDB(dir, fn){
  const dbPath=path.join(dir,'karta.db');
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function getLedgerForRow(dir, rowId){ return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId)); }
function getActiveLedgerForRow(dir, rowId){ return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId)); }
function countLedger(dir, where='1=1'){ return withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE ${where}`).get().c); }
function insertLedgerLeg(dir, leg){
  withDB(dir, db=>{
    const cols=Object.keys(leg); const ph=cols.map(()=>'?').join(',');
    const sql=`INSERT INTO vehicle_ledger (${cols.map(c=>`\"${c}\"`).join(',')}) VALUES (${ph})`;
    db.prepare(sql).run(...cols.map(c=> leg[c]));
  });
}
async function setupAuthClean(dir, srv, pwd='batch-pw'){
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
async function createReceiptWithRow(dir, srv, jar, {owner, vehicle, driver, price=null, office=null}){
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
    driver_settlement_price: price,
    loading:'طنطا', destination:'القاهرة',
    office: office,
    advance:0, weight:0, deficit:0, officeAmount:0, discount:0, add:0,
    net:10, sarf:0,
    kartano:'K-'+rowId.slice(0,4),
    date:'2026-10-10', type:'test', payment_status:'unpaid', row_order:0
  }];
  const total=10;
  const payload={ id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name||owner.vehicle_number, receipt_date:'2026-10-10', total, rows };
  let res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
  if(res.status!==201){ const txt=await res.text().catch(()=> ''); assert.equal(res.status,201, `create receipt ${txt.slice(0,500)}`); }
  return {rowId, receiptId};
}

describe('POST /api/karta/settlements/batch — batch Karta (SQLite)', ()=>{

  it('1 normal multi-row batch creates exactly two legs per settled row', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // need multiple vehicles for affected_vehicle_count verification, but single vehicle also works
      let res=await fetchWithCookies(`${srv._origin}/api/vehicles`, {method:'POST', body:{plate:'PL-'+crypto.randomUUID().slice(0,6), owner_id:owner.id}}, jar);
      const vehicle2=await res.json();
      const rows=[];
      for(let price of [100, 200, 300]){
        const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle: price===200?vehicle2:vehicle, driver, price});
        rows.push({rowId, price});
      }
      // batch
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids: rows.map(r=>r.rowId)}}, jar);
      if(res.status!==201){ const txt=await res.text().catch(()=> ''); assert.equal(res.status,201, `batch 201 ${txt.slice(0,500)}`); }
      let body=await res.json();
      assert.equal(body.success,true);
      assert.ok(body.batch_id, 'batch_id non-null');
      assert.equal(body.settled_count,3);
      assert.deepEqual(body.settled_row_ids.sort(), rows.map(r=>r.rowId).sort());
      assert.deepEqual(body.skipped_row_ids, []);
      assert.equal(body.total, 600); // 100+200+300
      assert.equal(body.affected_vehicle_count,2);
      // each row exactly 2 legs, total 3*2 + 3 creation = 9 active
      for(let r of rows){
        let active=getActiveLedgerForRow(dir,r.rowId);
        assert.equal(active.filter(l=> l.type==='driver_karta_payment').length,1, `row ${r.rowId} 1 driver leg`);
        assert.equal(active.filter(l=> l.effect==='karta_settlement_charge').length,1, `row ${r.rowId} 1 vehicle leg`);
        assert.equal(active.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1, `creation still 1`);
        assert.equal(active.length,3, '3 active total per row');
      }
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2 each row gets unique settlement_group_id', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:50});
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:60});
      const r3=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:70});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId,r2.rowId,r3.rowId]}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      let groups = new Set();
      for(let rowId of [r1.rowId,r2.rowId,r3.rowId]){
        let ledger=getLedgerForRow(dir,rowId);
        let g=ledger.filter(l=> l.settlement_group_id).map(l=> l.settlement_group_id);
        assert.equal(g.length,2, '2 legs share group');
        assert.equal(g[0], g[1], 'same group per row');
        groups.add(g[0]);
      }
      assert.equal(groups.size,3, '3 distinct group ids');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3 all rows in one batch share same non-null batch_id', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rows=[]; for(let i=0;i<4;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10+i}); rows.push(rowId); }
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:rows}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      assert.ok(body.batch_id);
      for(let rowId of rows){
        let ledger=getLedgerForRow(dir,rowId);
        let legs=ledger.filter(l=> l.batch_id===body.batch_id);
        assert.equal(legs.length,2, `row ${rowId} both legs share batch_id`);
      }
      // check no other batch_id
      let allWithBatch=withDB(dir, db=> db.prepare(`SELECT DISTINCT batch_id FROM vehicle_ledger WHERE batch_id IS NOT NULL`).all().map(r=>r.batch_id));
      assert.equal(allWithBatch.length,1);
      assert.equal(allWithBatch[0], body.batch_id);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('4 separate batch receives different batch_id', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:20});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId]}}, jar);
      assert.equal(res.status,201); let b1=await res.json();
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r2.rowId]}}, jar);
      assert.equal(res.status,201); let b2=await res.json();
      assert.notEqual(b1.batch_id, b2.batch_id);
      assert.ok(b1.batch_id && b2.batch_id);
      // verify each batch's legs correct
      assert.equal(getLedgerForRow(dir,r1.rowId).filter(l=> l.batch_id===b1.batch_id).length,2);
      assert.equal(getLedgerForRow(dir,r2.rowId).filter(l=> l.batch_id===b2.batch_id).length,2);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('5 driver and vehicle leg signs amounts ownership types effects references dates vehicle IDs exact', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:75.50});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rowId]}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      let ledger=getLedgerForRow(dir,rowId);
      let driverLeg=ledger.find(l=> l.type==='driver_karta_payment' && l.batch_id===body.batch_id);
      let vehicleLeg=ledger.find(l=> l.effect==='karta_settlement_charge' && l.batch_id===body.batch_id);
      assert.ok(driverLeg); assert.ok(vehicleLeg);
      assert.equal(driverLeg.amount,-7550);
      assert.equal(vehicleLeg.amount,7550);
      assert.equal(driverLeg.owner_id, driver.id);
      assert.equal(driverLeg.client_type,'driver');
      assert.equal(driverLeg.reference_type,'receipt_row');
      assert.equal(driverLeg.reference_id,rowId);
      assert.equal(driverLeg.vehicle_id, vehicle.id);
      assert.equal(driverLeg.effect,null);
      assert.equal(driverLeg.settlement_group_id, vehicleLeg.settlement_group_id);
      assert.equal(driverLeg.batch_id, body.batch_id);
      assert.equal(vehicleLeg.owner_id, vehicle.owner_id);
      assert.equal(vehicleLeg.client_type,'owner');
      assert.equal(vehicleLeg.vehicle_id, vehicle.id);
      assert.equal(vehicleLeg.effect,'karta_settlement_charge');
      assert.equal(vehicleLeg.type,'withdraw');
      assert.equal(Math.abs(driverLeg.amount), vehicleLeg.amount);
      assert.ok(driverLeg.date && vehicleLeg.date);
      assert.ok(driverLeg.applied_at && vehicleLeg.applied_at);
      // Cairo date should be todayLocal (we check format YYYY-MM-DD)
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(driverLeg.date));
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6 missing null zero prices follow skip behavior', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rPos=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const rZero=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:0});
      const rNull=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:null});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rPos.rowId, rZero.rowId, rNull.rowId]}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      assert.equal(body.settled_count,1);
      assert.deepEqual(body.settled_row_ids, [rPos.rowId]);
      assert.deepEqual(body.skipped_row_ids.sort(), [rZero.rowId, rNull.rowId].sort());
      assert.equal(body.total,100);
      assert.equal(getActiveLedgerForRow(dir,rZero.rowId).filter(l=> l.type==='driver_karta_payment').length,0);
      assert.equal(getActiveLedgerForRow(dir,rNull.rowId).filter(l=> l.type==='driver_karta_payment').length,0);
      assert.equal(getActiveLedgerForRow(dir,rPos.rowId).filter(l=> l.type==='driver_karta_payment').length,1);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7 already-settled rows follow skip behavior', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:50});
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:60});
      // settle r1 via single endpoint first
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r1.rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let beforeActive=getActiveLedgerForRow(dir,r1.rowId);
      // batch with already settled + fresh
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId, r2.rowId]}}, jar);
      assert.equal(res.status,201);
      let body=await res.json();
      assert.equal(body.settled_count,1);
      assert.deepEqual(body.settled_row_ids, [r2.rowId]);
      assert.ok(body.skipped_row_ids.includes(r1.rowId));
      // r1 unchanged
      assert.equal(getActiveLedgerForRow(dir,r1.rowId).length, beforeActive.length);
      assert.equal(getActiveLedgerForRow(dir,r2.rowId).filter(l=> l.type==='driver_karta_payment').length,1);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('8 duplicate input row IDs follow original behavior (400)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId, r1.rowId]}}, jar);
      assert.equal(res.status,400);
      let b=await res.json(); assert.ok(b.message.includes('مكرر') || b.message.includes('duplicate'));
      // no partial
      assert.equal(getActiveLedgerForRow(dir,r1.rowId).filter(l=> l.type==='driver_karta_payment').length,0);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('9 partial orphaned duplicate inconsistent rejected or handled exactly as original', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // orphan: create receipt then manually insert vehicle charge without driver
      const rOrphan=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const gid=crypto.randomUUID(); const now=Date.now(); const iso=new Date().toISOString();
      insertLedgerLeg(dir,{
        owner_id:vehicle.owner_id, owner_name:vehicle.owner_name, client_id:vehicle.owner_id, client_type:'owner', client_name:vehicle.owner_name,
        vehicle_id:vehicle.id, vehicle_plate:vehicle.plate, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id:rOrphan.rowId,
        date:'2026-10-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'orphan', batch_id:null, settlement_group_id:gid,
        created_at:now, updated_at:now, deleted_at:null
      });
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rOrphan.rowId]}}, jar);
      assert.equal(res.status,409);
      let b=await res.json(); assert.ok(b.message.includes('دون تسوية سائق') || b.code==='settlement_state_conflict');
      // partial driver-only should be skipped (treated as already settled)
      const rPartial=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const gid2=crypto.randomUUID();
      insertLedgerLeg(dir,{
        owner_id:driver.id, owner_name:null, client_id:null, client_type:'driver', client_name:null,
        vehicle_id:vehicle.id, vehicle_plate:vehicle.plate, type:'driver_karta_payment', effect:null, amount:-5000, reference_type:'receipt_row', reference_id:rPartial.rowId,
        date:'2026-10-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'partial', batch_id:null, settlement_group_id:gid2,
        created_at:now, updated_at:now, deleted_at:null
      });
      const rFresh=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rPartial.rowId, rFresh.rowId]}}, jar);
      // partial should be skipped, fresh settled
      assert.equal(res.status,201);
      let b2=await res.json();
      assert.ok(b2.skipped_row_ids.includes(rPartial.rowId));
      assert.ok(b2.settled_row_ids.includes(rFresh.rowId));
      assert.equal(b2.settled_count,1);

      // duplicate: 2 driver legs for same row -> should be considered already settled (skip)
      const rDup=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const gidA=crypto.randomUUID(); const gidB=crypto.randomUUID();
      insertLedgerLeg(dir,{ owner_id:driver.id, client_type:'driver', type:'driver_karta_payment', amount:-5000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rDup.rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup1', batch_id:null, settlement_group_id:gidA, created_at:now, updated_at:now, deleted_at:null });
      insertLedgerLeg(dir,{ owner_id:driver.id, client_type:'driver', type:'driver_karta_payment', amount:-6000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rDup.rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup2', batch_id:null, settlement_group_id:gidB, created_at:now, updated_at:now, deleted_at:null });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rDup.rowId]}}, jar);
      // should be skipped (already has driver leg), not error
      assert.equal(res.status,201);
      let b3=await res.json();
      assert.ok(b3.skipped_row_ids.includes(rDup.rowId));
      assert.equal(b3.settled_count,0);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('10 wrong driver missing/inactive driver and missing/inactive vehicle semantics', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      let res=await fetchWithCookies(`${srv._origin}/api/drivers`, {method:'POST', body:{name:'غريب'}}, jar);
      const otherDriver=await res.json();
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      // wrong driver
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:otherDriver.id, row_ids:[r1.rowId]}}, jar);
      assert.equal(res.status,400); let b=await res.json(); assert.ok(b.message.includes('لا يتبع'));

      // missing/inactive driver (soft delete)
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      withDB(dir, db=>{ db.prepare(`UPDATE drivers SET deleted_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), driver.id); });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r2.rowId]}}, jar);
      assert.equal(res.status,404); b=await res.json(); assert.ok(b.message.includes('السائق غير موجود'));

      // restore driver for next
      withDB(dir, db=>{ db.prepare(`UPDATE drivers SET deleted_at=NULL WHERE id=?`).run(driver.id); });
      // missing vehicle (soft delete)
      const r3=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      withDB(dir, db=>{ db.prepare(`UPDATE vehicles SET deleted_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), vehicle.id); });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r3.rowId]}}, jar);
      assert.equal(res.status,404); b=await res.json(); assert.ok(b.message.includes('المركبة'));

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('11 invalid amounts and malformed request bodies rejected safely', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      // malformed: missing driver_id
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{row_ids:[r1.rowId]}}, jar);
      assert.equal(res.status,400);
      // malformed: row_ids not array
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:'not-array'}}, jar);
      assert.equal(res.status,400);
      // malformed: empty array
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[]}}, jar);
      assert.equal(res.status,400);
      // malformed: row_ids contains empty string
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:['']}}, jar);
      assert.equal(res.status,400);

      // invalid persisted price: set negative directly via DB, then batch should reject whole batch
      const rNeg=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      withDB(dir, db=>{ db.prepare(`UPDATE receipt_rows SET driver_settlement_price=? WHERE row_id=?`).run(-100, rNeg.rowId); });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId, rNeg.rowId]}}, jar);
      assert.equal(res.status,400);
      // verify no partial: r1 should not be settled
      assert.equal(getActiveLedgerForRow(dir,r1.rowId).filter(l=> l.type==='driver_karta_payment').length,0);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('12 failure during insertion of later row proves correct transaction rollback', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rA=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const rB=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:200});
      const rC=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:300});
      const beforeCounts = [rA.rowId, rB.rowId, rC.rowId].map(id=> countLedger(dir, `reference_id='${id}' AND is_reversed=0 AND deleted_at IS NULL`));
      // create trigger that fails on second row's vehicle leg (reference rB)
      withDB(dir, db=>{
        db.exec(`
          CREATE TRIGGER fail_batch_second BEFORE INSERT ON vehicle_ledger
          WHEN NEW.reference_id='${rB.rowId}' AND NEW.type='withdraw' AND NEW.effect='karta_settlement_charge'
          BEGIN SELECT RAISE(ABORT, 'simulated batch second insert failure'); END;
        `);
      });
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rA.rowId, rB.rowId, rC.rowId]}}, jar);
      if(![400,500].includes(res.status)){ const txt=await res.text().catch(()=> ''); assert.ok([400,500].includes(res.status), `expected 500 got ${res.status} ${txt.slice(0,500)}`); }
      let b=await res.json(); assert.ok(b.code==='internal' || b.message.includes('حدث خطأ داخلي'));
      // verify rollback: no settlement for any row
      for(let i=0;i<3;i++){
        assert.equal(countLedger(dir, `reference_id='${[rA.rowId,rB.rowId,rC.rowId][i]}' AND type='driver_karta_payment' AND is_reversed=0`),0, `no partial for ${i}`);
        assert.equal(countLedger(dir, `reference_id='${[rA.rowId,rB.rowId,rC.rowId][i]}' AND is_reversed=0 AND deleted_at IS NULL`), beforeCounts[i], 'creation untouched');
      }
      // cleanup trigger
      withDB(dir, db=>{ db.exec(`DROP TRIGGER IF EXISTS fail_batch_second`); });
      // retry should succeed
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rA.rowId, rB.rowId]}}, jar);
      assert.equal(res.status,201);
      let body=await res.json(); assert.equal(body.settled_count,2);
    }finally{ try{ withDB(dir, db=>{ try{ db.exec(`DROP TRIGGER IF EXISTS fail_batch_second`);}catch{} }); }catch{} await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('13 concurrent batch requests cannot create duplicate active settlement pairs', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rows=[]; for(let i=0;i<3;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10+i}); rows.push(rowId); }
      const p1=fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:rows}}, jar);
      const p2=fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:rows}}, jar);
      const [r1,r2]=await Promise.all([p1,p2]);
      // One should succeed with settled_count 3, the other should be accepted but with 0 settled (all skipped) or 409? Original batch skips already settled, so second batch will have eligible 0 -> 200 with batch_id null, not 409. But we must ensure no duplicate.
      // Check statuses: first 201, second either 200 (empty) or 201 with 0? Let's accept either 200 or 201 with 0 settled, but not duplicate error.
      const s1=await r1.json().catch(()=>({})); const s2=await r2.json().catch(()=>({}));
      const statuses=[r1.status,r2.status].sort();
      // One must be 201 with 3 settled, the other should be 200 or 201 with 0 settled and no duplicate legs
      const successBatch = [s1,s2].find(b=> b.settled_count===3);
      const skippedBatch = [s1,s2].find(b=> b.settled_count===0);
      assert.ok(successBatch, `one batch should have 3 settled got ${JSON.stringify([s1,s2])}`);
      assert.ok(skippedBatch, `other batch should have 0 settled (skipped)`);
      // verify exactly 2*3 settlement legs total, no duplicates
      for(let rowId of rows){
        let active=getActiveLedgerForRow(dir,rowId);
        assert.equal(active.filter(l=> l.type==='driver_karta_payment').length,1, `row ${rowId} exactly 1 driver leg`);
        assert.equal(active.filter(l=> l.effect==='karta_settlement_charge').length,1, `row ${rowId} exactly 1 vehicle leg`);
      }
      // batches have distinct batch_ids
      if(successBatch.batch_id && skippedBatch.batch_id){
        assert.notEqual(successBatch.batch_id, skippedBatch.batch_id);
      }
      // skipped batch should have batch_id null per empty eligible logic
      assert.equal(skippedBatch.batch_id, null);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('14 concurrent single and batch overlapping rows cannot create duplicate', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:200});
      // single tries to settle r1, batch tries to settle [r1,r2] concurrently
      const pSingle=fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r1.rowId, driver_id:driver.id, amount:100}}, jar);
      const pBatch=fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId, r2.rowId]}}, jar);
      const [rS,rB]=await Promise.all([pSingle,pBatch]);
      const sSingleStatus=rS.status; const sBatchStatus=rB.status;
      const bBatch=await rB.json().catch(()=>({}));
      // Ensure no duplicate for r1
      let activeR1=getActiveLedgerForRow(dir,r1.rowId);
      assert.equal(activeR1.filter(l=> l.type==='driver_karta_payment').length,1, `r1 exactly 1 driver leg after race`);
      assert.equal(activeR1.filter(l=> l.effect==='karta_settlement_charge').length,1);
      // Check total scenarios: either single succeeded and batch skipped r1, or batch succeeded and single got 409, or both succeeded but batch skipped? Both valid as long as no duplicate
      // If single 201, batch should have at most 1 settled (r2) or 0 if both contested?
      // If batch 201 with 2 settled, single should be 409
      // We accept any non-duplicate outcome
      assert.ok([201,409].includes(sSingleStatus), `single status ${sSingleStatus}`);
      assert.ok([200,201,409].includes(sBatchStatus), `batch status ${sBatchStatus}`); // batch could be 200 empty or 201
      // r2 should be settled exactly once regardless
      let activeR2=getActiveLedgerForRow(dir,r2.rowId);
      // r2 may be settled by batch if batch succeeded, or not if batch was blocked? But at least not duplicate
      assert.ok(activeR2.filter(l=> l.type==='driver_karta_payment').length <=1);
      // Ensure only one settlement per r1
      assert.equal(activeR1.filter(l=> l.type==='driver_karta_payment').length,1);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('15 authentication Origin CSRF Arabic errors and rate limiting enforced', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10});
      // unauthenticated
      let res=await fetch(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin}, body: JSON.stringify({driver_id:driver.id, row_ids:[rowId]})});
      assert.equal(res.status,401); let b=await res.json(); assert.ok(b.message.includes('المصادقة'));

      // without CSRF
      res=await fetch(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', headers:{'Content-Type':'application/json','Origin':srv._origin, 'Cookie':jar.cookies}, body: JSON.stringify({driver_id:driver.id, row_ids:[rowId]})});
      assert.equal(res.status,403); b=await res.json(); assert.ok(b.code==='csrf');

      // wrong Origin
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', headers:{'Origin':'http://evil.com'}, body:{driver_id:driver.id, row_ids:[rowId]}}, jar);
      assert.equal(res.status,403); b=await res.json(); assert.ok(b.code==='origin');

      // valid should succeed (test rate limiting not triggered yet)
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rowId]}}, jar);
      assert.equal(res.status,201); b=await res.json(); assert.ok(b.batch_id);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('16 rate-limited batch requests cause no DB mutation', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const rows=[]; for(let i=0;i<11;i++){ const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:10+i}); rows.push(rowId); }
      // exhaust batch quota: 10 requests same IP
      for(let i=0;i<10;i++){
        let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rows[i]]}}, jar);
        assert.equal(res.status,201, `batch ${i} should be 201`);
        await res.json();
      }
      const beforeCount=countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`);
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rows[10]]}}, jar);
      assert.equal(res.status,429); let b=await res.json(); assert.ok(b.message.includes('تجاوز الحد'));
      // no mutation
      assert.equal(countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`), beforeCount);
      assert.equal(getActiveLedgerForRow(dir, rows[10]).filter(l=> l.type==='driver_karta_payment').length,0);
      // different IP independent
      let res2=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', headers:{'X-Forwarded-For':'10.0.9.9'}, body:{driver_id:driver.id, row_ids:[rows[10]]}}, jar);
      assert.equal(res2.status,201);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('17 existing receipt creation ledger legs and unrelated rows remain unchanged', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100, office:null});
      const rOther=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:50, office:null});
      let beforeR1=getActiveLedgerForRow(dir,r1.rowId);
      let beforeCreation=beforeR1.find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(beforeCreation);
      let beforeOther=getActiveLedgerForRow(dir,rOther.rowId);
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId]}}, jar);
      assert.equal(res.status,201);
      let afterR1=getActiveLedgerForRow(dir,r1.rowId);
      let afterCreation=afterR1.find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(afterCreation);
      assert.equal(afterCreation.id, beforeCreation.id);
      assert.equal(afterCreation.amount, beforeCreation.amount);
      // unrelated unchanged
      let afterOther=getActiveLedgerForRow(dir,rOther.rowId);
      assert.equal(afterOther.length, beforeOther.length);
      assert.equal(afterOther[0].id, beforeOther[0].id);
      // ensure batch did not create company payment etc.
      assert.equal(afterR1.filter(l=> l.effect==='receipt_row_payment_company').length,0);
      assert.equal(afterR1.filter(l=> l.effect==='receipt_row_company_charge').length,0);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('18 no company-payment or receipt-payment lifecycle modified', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // need office for company charge
      let res=await fetchWithCookies(`${srv._origin}/api/offices`, {method:'POST', body:{name:'مكتب-'+crypto.randomUUID().slice(0,6)}}, jar);
      assert.equal(res.status,201); const office=await res.json();
      const r1=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100, office: office.name});
      let beforeCompany=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0 AND deleted_at IS NULL`).all(r1.rowId));
      assert.equal(beforeCompany.length,1, 'company charge exists before batch');
      // batch settlement
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r1.rowId]}}, jar);
      assert.equal(res.status,201);
      let afterCompany=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0 AND deleted_at IS NULL`).all(r1.rowId));
      assert.equal(afterCompany.length,1, 'company charge unchanged');
      assert.equal(afterCompany[0].id, beforeCompany[0].id);
      // payment status should remain unpaid
      let rowAfter=withDB(dir, db=> db.prepare(`SELECT * FROM receipt_rows WHERE row_id=?`).get(r1.rowId));
      assert.equal(rowAfter.payment_status,'unpaid');
      // payment company effect should not exist
      let paymentLegs=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_payment_company' AND is_reversed=0 AND deleted_at IS NULL`).all(r1.rowId));
      assert.equal(paymentLegs.length,0);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
