import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h,0x01000193);} return h>>>0; }
function normalizedDataDir(p){ let n=path.resolve(p).replace(/\\\\/g,'\\\\\\\\'); n=n.replace(/\\\\+$/,''); return n.toLowerCase(); }
function getPort(dataDir){ return 33200 + (fnv1a(normalizedDataDir(dataDir)) % 8000); }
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
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-update-')); }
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
async function setupAuthClean(dir, srv, pwd='update-pw'){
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

describe('PUT /api/karta/settlements — update Karta (SQLite)', ()=>{

  it('1 successful update reverses old pair and creates corrected pair', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      // initial settlement via single
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50, date:'2026-10-01', note:'orig'}}, jar);
      assert.equal(res.status,201);
      let oldActive=getActiveLedgerForRow(dir,rowId);
      assert.equal(oldActive.filter(l=> l.type==='driver_karta_payment').length,1);
      assert.equal(oldActive.filter(l=> l.effect==='karta_settlement_charge').length,1);
      let oldGroup = oldActive.find(l=> l.type==='driver_karta_payment').settlement_group_id;
      let beforeVehicleCents = withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL AND effect='receipt_row_vehicle_balance'`).get(rowId));
      // update
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80, date:'2026-10-02', note:'updated'}}, jar);
      assert.equal(res.status,200);
      let body=await res.json();
      assert.equal(body.success,true);
      assert.equal(body.row_id,rowId);
      assert.ok(body.settlement_group_id);
      assert.notEqual(body.settlement_group_id, oldGroup);
      assert.equal(body.previous_group_id, oldGroup);
      // verify old legs reversed
      let allLegs=getLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(allLegs.length,4, 'history 4 legs');
      assert.equal(allLegs.filter(l=> l.is_reversed===0).length,2, '2 active');
      assert.equal(allLegs.filter(l=> l.is_reversed===1).length,2, '2 reversed');
      let newActive=getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(newActive.length,2);
      assert.equal(newActive[0].settlement_group_id, newActive[1].settlement_group_id);
      assert.equal(newActive[0].settlement_group_id, body.settlement_group_id);
      let dLeg=newActive.find(l=> l.type==='driver_karta_payment');
      let vLeg=newActive.find(l=> l.effect==='karta_settlement_charge');
      assert.equal(dLeg.amount,-8000);
      assert.equal(vLeg.amount,8000);
      assert.equal(dLeg.owner_id, driver.id);
      assert.equal(vLeg.owner_id, vehicle.owner_id);
      assert.equal(dLeg.reference_id,rowId);
      assert.equal(vLeg.reference_id,rowId);
      assert.equal(dLeg.vehicle_id, vehicle.id);
      assert.equal(vLeg.vehicle_id, vehicle.id);
      // creation still active
      let creation=getActiveLedgerForRow(dir,rowId).find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(creation);
      assert.equal(creation.id, beforeVehicleCents.id);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2 exact reversal of intended active pair with group/batch identifiers', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let firstBody=await res.json();
      let firstGroup=firstBody.settlement_group_id;
      // batch then update case: create via batch
      const {rowId: rowB}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[rowB]}}, jar);
      assert.equal(res.status,201); let batchBody=await res.json();
      let batchId=batchBody.batch_id;
      let batchGroup=getActiveLedgerForRow(dir,rowB).find(l=> l.type==='driver_karta_payment').settlement_group_id;
      // update batch-created settlement
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowB}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,200);
      let updBody=await res.json();
      assert.notEqual(updBody.settlement_group_id, batchGroup);
      // new legs should have no batch_id (original update loses batch_id per spec)
      let active=getActiveLedgerForRow(dir,rowB).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(active.length,2);
      // batch_id null for update (original semantics: update does not propagate batch_id)
      assert.equal(active[0].batch_id, null);
      assert.equal(active[1].batch_id, null);
      // old reversed still have batch_id
      let all=getLedgerForRow(dir,rowB);
      let reversed=all.filter(l=> l.is_reversed===1 && (l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge'));
      assert.equal(reversed.length,2);
      assert.equal(reversed[0].batch_id, batchId);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3 invalid missing inactive mismatched state rejected', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      // missing settlement (none) -> 409
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,409);

      // create valid then try wrong driver
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let resOther=await fetchWithCookies(`${srv._origin}/api/drivers`, {method:'POST', body:{name:'غريب'}}, jar);
      let otherDriver=await resOther.json();
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:otherDriver.id, amount:80}}, jar);
      assert.equal(res.status,400); let b=await res.json(); assert.ok(b.message.includes('لا يتبع'));

      // missing row
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/missing-id-123`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,404);

      // inactive driver
      const r2=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r2.rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      withDB(dir, db=>{ db.prepare(`UPDATE drivers SET deleted_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), driver.id); });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${r2.rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,404);
      withDB(dir, db=>{ db.prepare(`UPDATE drivers SET deleted_at=NULL WHERE id=?`).run(driver.id); });

      // inactive vehicle
      const r3=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r3.rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      withDB(dir, db=>{ db.prepare(`UPDATE vehicles SET deleted_at=?, updated_at=? WHERE id=?`).run(Date.now(), Date.now(), vehicle.id); });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${r3.rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,404);

      // vehicle mismatch
      withDB(dir, db=>{ db.prepare(`UPDATE vehicles SET deleted_at=NULL WHERE id=?`).run(vehicle.id); });
      let resVeh=await fetchWithCookies(`${srv._origin}/api/vehicles`, {method:'POST', body:{plate:'PL-'+crypto.randomUUID().slice(0,6), owner_id:owner.id}}, jar);
      let otherVeh=await resVeh.json();
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, vehicle_id:otherVeh.id, amount:80}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('المركبة'));

      // invalid amount
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:0}}, jar);
      assert.equal(res.status,400);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:'bad'}}, jar);
      assert.equal(res.status,400);

      // missing driver_id
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{amount:80}}, jar);
      assert.equal(res.status,400);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('4 missing duplicate partial orphaned inconsistent pairs rejected', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      // missing (none) already tested, but also test after settlement exists then manually corrupt to partial
      const {rowId: partialRow}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:partialRow, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      // manually delete one leg to make partial
      withDB(dir, db=>{
        let legs=db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL AND (type='driver_karta_payment' OR effect='karta_settlement_charge')`).all(partialRow);
        // reverse vehicle leg manually to simulate partial
        db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE id=?`).run(new Date().toISOString(), Date.now(), legs.find(l=> l.effect==='karta_settlement_charge').id);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${partialRow}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,409); let b=await res.json(); assert.ok(b.message.includes('غير مكتملة') || b.code==='settlement_state_conflict');

      // orphan: manually insert vehicle-only without driver
      const rOrphan=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const gid=crypto.randomUUID(); const now=Date.now(); const iso=new Date().toISOString();
      insertLedgerLeg(dir,{ owner_id:vehicle.owner_id, client_id:vehicle.owner_id, client_type:'owner', vehicle_id:vehicle.id, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id:rOrphan.rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'orphan', batch_id:null, settlement_group_id:gid, created_at:now, updated_at:now, deleted_at:null });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rOrphan.rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,409);

      // duplicate: 2 driver legs
      const rDup=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      insertLedgerLeg(dir,{ owner_id:driver.id, type:'driver_karta_payment', amount:-5000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rDup.rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup1', batch_id:null, settlement_group_id:crypto.randomUUID(), created_at:now, updated_at:now, deleted_at:null });
      insertLedgerLeg(dir,{ owner_id:driver.id, type:'driver_karta_payment', amount:-6000, vehicle_id:vehicle.id, reference_type:'receipt_row', reference_id:rDup.rowId, date:'2026-10-10', applied_at:iso, is_reversed:0, note:'dup2', batch_id:null, settlement_group_id:crypto.randomUUID(), created_at:now, updated_at:now, deleted_at:null });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rDup.rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,409);

      // inconsistent amounts (mismatched)
      const rIncons=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rIncons.rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      // manually corrupt amount
      withDB(dir, db=>{
        let legs=db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL AND (type='driver_karta_payment' OR effect='karta_settlement_charge')`).all(rIncons.rowId);
        let v=legs.find(l=> l.effect==='karta_settlement_charge');
        db.prepare(`UPDATE vehicle_ledger SET amount=? WHERE id=?`).run(9999, v.id);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rIncons.rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,409);

    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('5 double update after reversal should fail second reversal', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,200);
      // second update should succeed (updates new pair) — not double reversal but update again
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:90}}, jar);
      assert.equal(res.status,200);
      // verify exactly 2 active after second update
      let active=getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(active.length,2);
      assert.equal(active.find(l=> l.type==='driver_karta_payment').amount,-9000);
      // try to reverse then update should fail (no active)
      // Use direct DB to reverse current active pair to simulate double reversal scenario
      withDB(dir, db=>{
        let legs=db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL AND (type='driver_karta_payment' OR effect='karta_settlement_charge')`).all(rowId);
        for(let leg of legs){
          db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE id=?`).run(new Date().toISOString(), Date.now(), leg.id);
        }
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:100}}, jar);
      assert.equal(res.status,409);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6 rollback when later ledger mutation fails', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let beforeActive=getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      let beforeGroup=beforeActive[0].settlement_group_id;
      // trigger fails on insert of vehicle leg (second add)
      withDB(dir, db=>{
        db.exec(`CREATE TRIGGER fail_update_second BEFORE INSERT ON vehicle_ledger WHEN NEW.effect='karta_settlement_charge' AND NEW.reference_id='${rowId}' BEGIN SELECT RAISE(ABORT, 'simulated update second insert failure'); END;`);
      });
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.ok([500,409].includes(res.status), `expected rollback got ${res.status} ${await res.text().catch(()=> '')}`);
      // verify no partial: old pair still active, no new group
      let afterActive=getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(afterActive.length,2);
      assert.equal(afterActive[0].settlement_group_id, beforeGroup);
      assert.equal(afterActive[0].is_reversed,0);
      // check old legs not reversed
      let all=getLedgerForRow(dir,rowId);
      assert.equal(all.filter(l=> l.is_reversed===1 && (l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge')).length,0);
      withDB(dir, db=>{ db.exec(`DROP TRIGGER IF EXISTS fail_update_second`); });
      // retry should succeed
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,200);
    }finally{ try{ withDB(dir, db=>{ try{ db.exec(`DROP TRIGGER IF EXISTS fail_update_second`);}catch{} }); }catch{} await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7 concurrent update requests cannot duplicate or corrupt', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      // two concurrent updates with different amounts
      const p1=fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:70}}, jar);
      const p2=fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      const [r1,r2]=await Promise.all([p1,p2]);
      // One should succeed 200, the other should be 409 or 500 or 200 but not duplicate
      const statuses=[r1.status,r2.status].sort();
      // At least one 200, the other could be 409 (second sees already reversed/new pair not the original), or both 200 but second updates the new pair
      // We accept either, but ensure exactly 2 active legs finally, no duplicate
      let active=getActiveLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(active.length,2, `exactly 2 active after concurrent, got ${active.length} statuses ${statuses}`);
      assert.equal(active[0].settlement_group_id, active[1].settlement_group_id);
      // history should be either 4 (one update) or 6 (two sequential updates)
      let all=getLedgerForRow(dir,rowId).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.ok([4,6].includes(all.length), `history ${all.length} should be 4 or 6`);
      assert.ok(all.filter(l=> l.is_reversed===1).length >=2);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('8 concurrent update vs single/batch overlap prevents duplicate', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId: r1}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      const {rowId: r2}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r1, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      // single create on r2 vs update on r1 concurrently
      const pUpdate=fetchWithCookies(`${srv._origin}/api/karta/settlements/${r1}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      const pBatch=fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids:[r2]}}, jar);
      const pSingle=fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:r2, driver_id:driver.id, amount:60}}, jar);
      const [ru, rb, rs]=await Promise.all([pUpdate,pBatch,pSingle]);
      // verify r1 has only 2 active after update (if succeeded) and r2 has only 2 active after batch/single
      let activeR1=getActiveLedgerForRow(dir,r1).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      let activeR2=getActiveLedgerForRow(dir,r2).filter(l=> l.type==='driver_karta_payment' || l.effect==='karta_settlement_charge');
      assert.equal(activeR1.length,2);
      assert.equal(activeR2.length,2);
      // no broad mutation
      assert.ok([200,409].includes(ru.status) || ru.status===500);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('9 unrelated ledger entries remain untouched', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      let res=await fetchWithCookies(`${srv._origin}/api/offices`, {method:'POST', body:{name:'مكتب-'+crypto.randomUUID().slice(0,6)}}, jar);
      assert.equal(res.status,201); let office=await res.json();
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100, office:office.name});
      let beforeCompany=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      assert.equal(beforeCompany.length,1);
      let beforeVehicle=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_vehicle_balance' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      assert.equal(beforeVehicle.length,1);
      let beforeOther=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let beforeOtherLedger=getActiveLedgerForRow(dir,beforeOther.rowId);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      let beforeCompanyAfterCreate=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      // update
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,200);
      let afterCompany=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      assert.equal(afterCompany.length,1); assert.equal(afterCompany[0].id, beforeCompany[0].id);
      let afterVehicle=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_vehicle_balance' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId));
      assert.equal(afterVehicle.length,1); assert.equal(afterVehicle[0].id, beforeVehicle[0].id);
      let afterOther=getActiveLedgerForRow(dir,beforeOther.rowId);
      assert.equal(afterOther.length, beforeOtherLedger.length);
      assert.equal(withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_payment_company' AND is_reversed=0 AND deleted_at IS NULL`).all(rowId)).length,0);
      let rowAfter=withDB(dir, db=> db.prepare(`SELECT * FROM receipt_rows WHERE row_id=?`).get(rowId));
      assert.equal(rowAfter.payment_status,'unpaid');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('10 authentication Origin CSRF validation Arabic errors and rate limiting', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuthClean(dir,srv);
      const {owner,vehicle,driver}=await createFixtures(dir,srv,jar);
      const {rowId}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100});
      let res=await fetchWithCookies(`${srv._origin}/api/karta/settlements`, {method:'POST', body:{row_id:rowId, driver_id:driver.id, amount:50}}, jar);
      assert.equal(res.status,201);
      // unauthenticated
      res=await fetch(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', headers:{'Content-Type':'application/json','Origin':srv._origin}, body: JSON.stringify({driver_id:driver.id, amount:80})});
      assert.equal(res.status,401); let b=await res.json(); assert.ok(b.message.includes('المصادقة'));
      // no CSRF
      res=await fetch(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', headers:{'Content-Type':'application/json','Origin':srv._origin, 'Cookie':jar.cookies}, body: JSON.stringify({driver_id:driver.id, amount:80})});
      assert.equal(res.status,403); b=await res.json(); assert.ok(b.code==='csrf');
      // wrong Origin
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', headers:{'Origin':'http://evil.com'}, body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,403); b=await res.json(); assert.ok(b.code==='origin');
      // invalid amount
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:0}}, jar);
      assert.equal(res.status,400); b=await res.json(); assert.ok(b.message.includes('المبلغ'));
      // missing driver_id
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{amount:80}}, jar);
      assert.equal(res.status,400);
      // valid should succeed
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rowId}`, {method:'PUT', body:{driver_id:driver.id, amount:80}}, jar);
      assert.equal(res.status,200);
      // rate limiting: exhaust 10 (use distinct IPs to isolate from earlier counts and avoid single limiter)
      const rows=[]; for(let i=0;i<11;i++){ const {rowId:r}=await createReceiptWithRow(dir,srv,jar,{owner,vehicle,driver, price:100}); rows.push(r); }
      // create initial settlements via batch (1 request, avoids single limiter)
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/batch`, {method:'POST', body:{driver_id:driver.id, row_ids: rows}}, jar);
      assert.equal(res.status,201);
      const rateIp='10.20.30.40';
      for(let i=0;i<10;i++){
        res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rows[i]}`, {method:'PUT', headers:{'X-Forwarded-For': rateIp}, body:{driver_id:driver.id, amount:60}}, jar);
        assert.equal(res.status,200, `update ${i} should 200`);
        await res.json();
      }
      let beforeCount=countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`);
      res=await fetchWithCookies(`${srv._origin}/api/karta/settlements/${rows[10]}`, {method:'PUT', headers:{'X-Forwarded-For': rateIp}, body:{driver_id:driver.id, amount:60}}, jar);
      assert.equal(res.status,429); b=await res.json(); assert.ok(b.message.includes('تجاوز الحد'));
      assert.equal(countLedger(dir, `is_reversed=0 AND deleted_at IS NULL`), beforeCount);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
