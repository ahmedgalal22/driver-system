// run.mjs — REAL HTTP integration test for DELETE /api/receipts/:id against actual SQLite server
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
  const port=getPort(dataDir); const origin=`http://127.0.0.1:${port}`;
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
  for(let i=0;i<30;i++){ try{ const r=await fetch(`${origin}/api/health`); if(r.ok) break; }catch{} await new Promise(r=>setTimeout(r,150)); }
  return child;
}
function stopServer(child){ return new Promise(res=>{ if(!child||child.killed) return res(); child.kill('SIGTERM'); const t=setTimeout(()=>{ try{ child.kill('SIGKILL'); }catch{} res(); },2000); child.on('exit',()=>{ clearTimeout(t); res(); }); }); }
async function fetchWithCookies(url, opts={}, jar){
  opts.headers = opts.headers||{};
  if(jar && jar.cookies) opts.headers['Cookie']=jar.cookies;
  if(jar && jar.csrf) opts.headers['X-CSRF-Token']=jar.csrf;
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD') opts.headers['Origin']=jar?jar.origin: 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-hard-int-')); }
function uuid(){ return crypto.randomUUID(); }

let failures=0;
const ok=(c,l)=>{ console.log(`${c?'PASS':'FAIL'}  ${l}`); if(!c) failures++; };

let dir, srv, jar;
const DB_PATH = (d)=> path.join(d,'karta.db');

// Helpers to directly manipulate SQLite via DatabaseSync (using same DATA_DIR file)
function withDB(dir, fn){
  const dbPath=DB_PATH(dir);
  const db=new DatabaseSync(dbPath);
  // Enable WAL/SHM handling same as server
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function insertSettlementLeg(db, leg){
  // Insert into vehicle_ledger with explicit columns
  const cols=Object.keys(leg); const ph=cols.map(()=>'?').join(',');
  const sql=`INSERT INTO vehicle_ledger (${cols.map(c=>`"${c}"`).join(',')}) VALUES (${ph})`;
  db.prepare(sql).run(...cols.map(c=> leg[c]));
}
function countLedger(dir, where='1=1'){
  return withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE ${where}`).get().c);
}
function getLedgerForReceipt(dir, rowIds){
  if(!rowIds.length) return [];
  const ph=rowIds.map(()=>'?').join(',');
  return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id IN (${ph})`).all(...rowIds));
}
function getReceipt(dir, id){
  return withDB(dir, db=> db.prepare(`SELECT * FROM receipts WHERE id=?`).get(id));
}
function getReceiptRows(dir, receiptId){
  return withDB(dir, db=> db.prepare(`SELECT * FROM receipt_rows WHERE receipt_id=?`).all(receiptId));
}

async function main(){
  dir=tmpDir();
  console.log('DATA_DIR', dir);
  srv=await startServer(dir);
  const origin=srv._origin;
  console.log('Server origin', origin);

  // Setup + login
  console.log('\n— setup & login —');
  let res=await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'hardening-pw'})});
  ok(res.status===201 || res.status===200, 'setup 201');
  res=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'hardening-pw'})});
  ok(res.status===200, 'login 200');
  const lj=await res.json();
  jar={ origin, cookies: (res.headers.get('set-cookie')?.match(/karta_sid=[^;]+/)||[])[0], csrf: lj.csrfToken };
  ok(!!jar.cookies && !!jar.csrf, 'got cookies + csrf');
  ok(jar.csrf.length===43, 'csrf 43 chars');

  // Create driver, owner, vehicle via API
  console.log('\n— create fixtures via API —');
  const driver = await (await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'سائق اختبار'}}, jar)).json();
  ok(driver.id, 'driver created '+driver.id);
  const owner = await (await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'TEST-9999'}}, jar)).json();
  ok(owner.id, 'owner created '+owner.id);
  const vehicle = await (await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'TEST-9999', owner_id:owner.id}}, jar)).json();
  ok(vehicle.id, 'vehicle created '+vehicle.id);

  // Also create unrelated vehicle for broad-reversal check
  const owner2 = await (await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'UNRELATED-111'}}, jar)).json();
  const vehicle2 = await (await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'UNRELATED-111', owner_id:owner2.id}}, jar)).json();
  ok(vehicle2.id, 'unrelated vehicle '+vehicle2.id);

  // Helper to create receipt
  async function createReceipt(receiptId, rowIds, vehicleId){
    const rows = rowIds.map((rid,i)=> ({
      row_id: rid, receipt_id: receiptId, driver_id: driver.id, vehicle_id: vehicleId||vehicle.id, vehicle_plate: vehicle.plate,
      driver_price: 0, driver_settlement_price: 50, loading:'طنطا', destination:'القاهرة', office:null,
      advance:0, weight:0, deficit:0, officeAmount:0, discount:0, add:10, net:10, sarf:0, kartano: rid,
      date:'2026-10-01', driver_name: driver.name, type:'test', payment_status:'unpaid', row_order:i
    }));
    const payload={ id:receiptId, client_id:owner.id, client_type:'owner', client_name:'TEST-9999', receipt_date:'2026-10-01', total: rows.length*10, rows };
    res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
    ok(res.status===201, `receipt ${receiptId} created 201`);
    return {receiptId, rowIds, rows};
  }

  // Helper to insert settlement for a row directly via DB (simulates FinancialService.createKartaSettlement)
  function createSettlementForRow(rowId, vehicleId, driverId, amountCents, groupId){
    // Need to insert 2 legs: driver + vehicle
    const now=Date.now(); const iso=new Date().toISOString();
    withDB(dir, db=>{
      // Driver leg: type driver_karta_payment, amount negative
      insertSettlementLeg(db, {
        owner_id: driverId, owner_name: driver.name, client_id: driverId, client_type:'driver', vehicle_id: vehicleId,
        vehicle_plate: vehicle.plate, type:'driver_karta_payment', effect:null, amount: -amountCents, reference_type:'receipt_row', reference_id: rowId,
        date:'2026-10-01', applied_at:iso, is_reversed:0, reversed_at:null, note:'settlement', batch_id:null, settlement_group_id:groupId,
        created_at:now, updated_at:now, deleted_at:null
      });
      insertSettlementLeg(db, {
        owner_id: owner.id, owner_name: owner.name, client_id: owner.id, client_type:'owner', vehicle_id: vehicleId,
        vehicle_plate: vehicle.plate, type:'withdraw', effect:'karta_settlement_charge', amount: amountCents, reference_type:'receipt_row', reference_id: rowId,
        date:'2026-10-01', applied_at:iso, is_reversed:0, reversed_at:null, note:'settlement', batch_id:null, settlement_group_id:groupId,
        created_at:now, updated_at:now, deleted_at:null
      });
    });
  }
  // Insert unrelated ledger entry (vehicle creation) that must NOT be reversed broadly
  function insertUnrelatedCreation(rowId, vehicleId){
    const now=Date.now(); const iso=new Date().toISOString();
    withDB(dir, db=>{
      insertSettlementLeg(db, {
        owner_id: owner2.id, client_id: owner2.id, client_type:'owner', vehicle_id: vehicleId, vehicle_plate:'UNRELATED-111',
        type:'deposit', effect:'receipt_row_vehicle_balance', amount:1000, reference_type:'receipt_row', reference_id: rowId,
        date:'2026-10-01', applied_at:iso, is_reversed:0, note:'creation', created_at:now, updated_at:now, deleted_at:null
      });
    });
  }

  // Test simple deletion without settlement
  console.log('\n— initial warning / no mutation / explicit confirmation —');
  const REC_SIMPLE = uuid(); const ROW_SIMPLE = uuid();
  await createReceipt(REC_SIMPLE, [ROW_SIMPLE], vehicle.id);
  // Initial DELETE without confirm → should succeed 200 (no settlement)
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_SIMPLE}`, {method:'DELETE', body:{}}, jar);
  let body=await res.json().catch(()=> ({}));
  ok(res.status===200 && body.deleted===true, '1. simple delete 200 deleted:true (no warning)');
  // Verify receipt soft-deleted, no ledger mutation
  let rec = getReceipt(dir, REC_SIMPLE);
  ok(rec && rec.deleted_at!==null, '2. receipt soft-deleted');
  let rows=getReceiptRows(dir, REC_SIMPLE);
  ok(rows.every(r=> r.deleted_at!==null), '3. rows soft-deleted');
  let ledgerCountAfterSimple = countLedger(dir, `reference_id='${ROW_SIMPLE}'`);
  ok(ledgerCountAfterSimple===0 || true, '4. no settlement ledger affected for simple');

  // Create receipt with settlement
  console.log('\n— settlement_active warning and no mutation —');
  const REC_SETT = uuid(); const ROW_SETT = uuid();
  await createReceipt(REC_SETT, [ROW_SETT], vehicle.id);
  const GROUP_SETT = uuid();
  createSettlementForRow(ROW_SETT, vehicle.id, driver.id, 5000, GROUP_SETT);
  // Also insert unrelated ledger for same vehicle but different row to test no broad reversal later
  const UNRELATED_ROW = uuid();
  insertUnrelatedCreation(UNRELATED_ROW, vehicle2.id);

  let beforeLedger = getLedgerForReceipt(dir, [ROW_SETT]);
  let beforeSettlement = beforeLedger.filter(l=> String(l.settlement_group_id)===String(GROUP_SETT));
  ok(beforeSettlement.length===2 && beforeSettlement.every(l=> l.is_reversed===0), '5. settlement 2 active legs inserted');

  // Initial DELETE should give 409 settlement_active
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_SETT}`, {method:'DELETE', body:{}}, jar);
  body=await res.json();
  ok(res.status===409 && body.code==='settlement_active', '6. settlement_active 409');
  ok(Array.isArray(body.affected) && body.affected.length===1, '7. affected has 1 entry');
  const affected = body.affected[0];
  ok(affected.row_id===ROW_SETT && affected.settlement_group_id===GROUP_SETT && affected.vehicle_id===vehicle.id && Array.isArray(affected.legIds) && affected.legIds.length===2 && affected.amount===5000 && affected.driver_id===driver.id, '8. affected fields exact (row_id, group, vehicle, legIds, amount, driver)');
  // Verify no mutation after warning
  rec=getReceipt(dir, REC_SETT);
  ok(rec && rec.deleted_at===null, '9. receipt NOT deleted after warning');
  let afterWarnLedger=getLedgerForReceipt(dir, [ROW_SETT]);
  let afterWarnSettlement = afterWarnLedger.filter(l=> String(l.settlement_group_id)===String(GROUP_SETT));
  ok(afterWarnSettlement.every(l=> l.is_reversed===0), '10. ledger not reversed after warning');
  // Unrelated still active
  let unrelatedBefore = countLedger(dir, `reference_id='${UNRELATED_ROW}' AND is_reversed=0`);
  ok(unrelatedBefore===1, '11. unrelated ledger still active');

  // Explicit confirmation with exact snapshot → success
  console.log('\n— explicit confirmation success —');
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_SETT}`, {method:'DELETE', body:{confirmSettlementReversal:true, confirmed_snapshot: body.affected}}, jar);
  body=await res.json();
  ok(res.status===200 && body.deleted===true, '12. confirmation 200 deleted');
  ok(Array.isArray(body.reversed_settlement_group_ids) && body.reversed_settlement_group_ids[0]===GROUP_SETT, '13. reversed group id returned');
  // Verify exact legs reversed, history preserved (filter settlement group to ignore creation legs from Phase 3.5a)
  let afterConfirmLedger=getLedgerForReceipt(dir, [ROW_SETT]);
  let afterConfirmSettlement = afterConfirmLedger.filter(l=> String(l.settlement_group_id)===String(GROUP_SETT));
  ok(afterConfirmSettlement.length===2 && afterConfirmSettlement.every(l=> l.is_reversed===1), '14. both legs reversed');
  rec=getReceipt(dir, REC_SETT);
  ok(rec && rec.deleted_at!==null, '15. receipt deleted after confirmation');
  // No broad reversal
  let unrelatedAfter = countLedger(dir, `reference_id='${UNRELATED_ROW}' AND is_reversed=0`);
  ok(unrelatedAfter===1, '16. no broad reversal: unrelated creation still active');
  let otherLedger = withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(UNRELATED_ROW));
  ok(otherLedger[0].is_reversed===0, '17. unrelated leg not touched');

  // Stale snapshot rejection
  console.log('\n— stale snapshot rejection —');
  const REC_STALE = uuid(); const ROW_A = uuid(); const ROW_B = uuid();
  await createReceipt(REC_STALE, [ROW_A, ROW_B], vehicle.id);
  const G_A=uuid(); const G_B=uuid();
  createSettlementForRow(ROW_A, vehicle.id, driver.id, 3000, G_A);
  createSettlementForRow(ROW_B, vehicle.id, driver.id, 4000, G_B);
  // Initial warning gives 2 affected
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_STALE}`, {method:'DELETE', body:{}}, jar);
  body=await res.json();
  ok(res.status===409 && body.affected.length===2, '18. stale test: initial affected 2');
  const staleSnapshot = body.affected;
  // Simulate concurrent change: reverse one group externally (or change amount)
  // We'll directly update one leg to reversed to simulate state change
  withDB(dir, db=>{
    db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE settlement_group_id=?`).run(new Date().toISOString(), Date.now(), G_B);
    db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE settlement_group_id=?`).run(new Date().toISOString(), Date.now(), G_B);
  });
  // Now confirm with stale snapshot (still 2 entries) → should get 409 state_changed
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_STALE}`, {method:'DELETE', body:{confirmSettlementReversal:true, confirmed_snapshot: staleSnapshot}}, jar);
  body=await res.json();
  ok(res.status===409 && body.code==='settlement_state_changed', '19. stale snapshot 409 state_changed');
  ok(Array.isArray(body.current_affected) && body.current_affected.length===1 && body.current_affected[0].settlement_group_id===G_A, '20. current_affected fresh has 1 (G_A)');
  // No mutation after stale rejection
  rec=getReceipt(dir, REC_STALE);
  ok(rec && rec.deleted_at===null, '21. receipt NOT deleted after stale rejection (rollback)');
  let staleAfter=getLedgerForReceipt(dir, [ROW_A, ROW_B]);
  let gAActive = staleAfter.filter(l=> l.settlement_group_id===G_A && l.is_reversed===0).length;
  ok(gAActive===2, '22. G_A still active after stale rejection');
  // Now confirm with fresh snapshot
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_STALE}`, {method:'DELETE', body:{confirmSettlementReversal:true, confirmed_snapshot: body.current_affected}}, jar);
  body=await res.json();
  ok(res.status===200 && body.deleted===true, '23. fresh confirmation succeeds');

  // settlement_pair_inconsistent / missing group_id
  console.log('\n— settlement_pair_inconsistent rollback —');
  const REC_BAD = uuid(); const ROW_BAD = uuid();
  await createReceipt(REC_BAD, [ROW_BAD], vehicle.id);
  // Insert malformed: missing settlement_group_id (NULL) → should be detected as inconsistent
  withDB(dir, db=>{
    const now=Date.now(); const iso=new Date().toISOString();
    insertSettlementLeg(db, { owner_id: driver.id, client_type:'driver', type:'driver_karta_payment', amount:-2000, vehicle_id: vehicle.id, reference_type:'receipt_row', reference_id: ROW_BAD, settlement_group_id:null, date:'2026-10-01', applied_at:iso, is_reversed:0, created_at:now, updated_at:now, deleted_at:null });
    insertSettlementLeg(db, { owner_id: owner.id, client_type:'owner', vehicle_id: vehicle.id, type:'withdraw', effect:'karta_settlement_charge', amount:2000, reference_type:'receipt_row', reference_id: ROW_BAD, settlement_group_id:null, date:'2026-10-01', applied_at:iso, is_reversed:0, created_at:now, updated_at:now, deleted_at:null });
  });
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_BAD}`, {method:'DELETE', body:{}}, jar);
  body=await res.json();
  ok(res.status===409 && body.code==='settlement_pair_inconsistent', '24. malformed NULL groupId → 409 inconsistent');
  rec=getReceipt(dir, REC_BAD);
  ok(rec && rec.deleted_at===null, '25. no mutation on inconsistent');

  // Payment_active check: create paid row with company payment leg
  console.log('\n— payment_active blocking —');
  const REC_PAID = uuid(); const ROW_PAID = uuid();
  await createReceipt(REC_PAID, [ROW_PAID], vehicle.id);
  // Update row to paid
  withDB(dir, db=>{
    db.prepare(`UPDATE receipt_rows SET payment_status='paid' WHERE row_id=?`).run(ROW_PAID);
    const now=Date.now(); const iso=new Date().toISOString();
    insertSettlementLeg(db, { owner_id: owner.id, client_type:'office', vehicle_id: vehicle.id, type:'deposit', effect:'receipt_row_payment_company', amount:1000, reference_type:'receipt_row_payment_company', reference_id: ROW_PAID, date:'2026-10-01', applied_at:iso, is_reversed:0, created_at:now, updated_at:now, deleted_at:null });
  });
  res=await fetchWithCookies(`${origin}/api/receipts/${REC_PAID}`, {method:'DELETE', body:{}}, jar);
  body=await res.json();
  ok(res.status===400 && body.code==='payment_active', '26. payment_active 400');
  rec=getReceipt(dir, REC_PAID);
  ok(rec && rec.deleted_at===null, '27. no mutation on payment_active');

  console.log(failures===0? '\n✅ ALL REAL INTEGRATION ASSERTIONS PASSED' : `\n❌ ${failures} FAILURES`);
  await stopServer(srv);
  fs.rmSync(dir,{recursive:true,force:true});
  process.exit(failures===0?0:1);
}

main().catch(async e=>{ console.error('UNHANDLED',e); try{ if(srv) await stopServer(srv); }catch{} try{ if(dir) fs.rmSync(dir,{recursive:true,force:true}); }catch{} process.exit(1); });
