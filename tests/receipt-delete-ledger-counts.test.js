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
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD') opts.headers['Origin']=jar?jar.origin: 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-del-test-')); }
function withDB(dir, fn){
  const dbPath=path.join(dir,'karta.db');
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function getReceipt(dir, id){ return withDB(dir, db=> db.prepare(`SELECT * FROM receipts WHERE id=?`).get(id)); }
function getReceiptRows(dir, receiptId){ return withDB(dir, db=> db.prepare(`SELECT * FROM receipt_rows WHERE receipt_id=?`).all(receiptId)); }
function countLedgerActive(dir, where='1=1'){ return withDB(dir, db=> db.prepare(`SELECT count(*) as c FROM vehicle_ledger WHERE is_reversed=0 AND deleted_at IS NULL AND ${where}`).get().c); }
function getActiveLedgerForRow(dir, rowId){ return withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(rowId)); }
function insertLedgerLeg(dir, leg){
  withDB(dir, db=>{
    const cols=Object.keys(leg); const ph=cols.map(()=>'?').join(',');
    const sql=`INSERT INTO vehicle_ledger (${cols.map(c=>`"${c}"`).join(',')}) VALUES (${ph})`;
    db.prepare(sql).run(...cols.map(c=> leg[c]));
  });
}

async function setupAuth(dir, srv){
  const origin=srv._origin;
  let res=await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'del-test-pw'})});
  assert.ok([200,201].includes(res.status), 'setup');
  res=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'del-test-pw'})});
  assert.equal(res.status,200,'login');
  const lj=await res.json();
  const jar={ origin, cookies: (res.headers.get('set-cookie')?.match(/karta_sid=[^;]+/)||[])[0], csrf: lj.csrfToken };
  assert.ok(jar.cookies && jar.csrf,'jar');
  return jar;
}
async function createOwnerVehicleOffice(dir, srv, jar){
  const origin=srv._origin;
  let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-DEL-'+crypto.randomUUID().slice(0,6)}}, jar);
  assert.equal(res.status,201);
  const owner=await res.json();
  res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'PL-'+crypto.randomUUID().slice(0,6), owner_id: owner.id}}, jar);
  assert.equal(res.status,201);
  const vehicle=await res.json();
  res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'شركة اختبار '+crypto.randomUUID().slice(0,4)}]}}, jar);
  // offices API may be 201 with array
  assert.ok([200,201].includes(res.status));
  // fetch offices list to get created one
  res=await fetchWithCookies(`${origin}/api/offices`, {method:'GET'}, jar);
  let offices;
  if(res.ok) offices=await res.json();
  else {
    // fallback: use direct DB insert
    offices=[];
  }
  // If offices endpoint not list, create via direct DB
  let office;
  if(Array.isArray(offices) && offices.length){
    office=offices.find(o=> o.name.includes('شركة اختبار')) || offices[0];
  } else {
    // direct via API POST /api/offices with single?
    // Try alternative: POST with name directly
    res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{name:'شركة اختبار '+crypto.randomUUID().slice(0,4)}}, jar);
    if(res.ok){
      const j=await res.json();
      office=j.office || j;
    }
  }
  if(!office || !office.id){
    // last resort direct DB insert
    const officeName='شركة اختبار '+crypto.randomUUID().slice(0,6);
    const officeId=crypto.randomUUID();
    withDB(dir, db=>{
      db.prepare(`INSERT INTO offices (id, name, phone, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,NULL)`).run(officeId, officeName, null, Date.now(), Date.now());
    });
    office={id: officeId, name: officeName};
  }
  return {owner, vehicle, office};
}

async function createReceiptViaAPI(dir, srv, jar, receiptId, rowDefs, owner, receiptDate='2026-03-10'){
  const origin=srv._origin;
  const rows=rowDefs.map((r,i)=> ({
    row_id: r.row_id, receipt_id: receiptId,
    driver_id: r.driver_id || null,
    vehicle_id: r.vehicle_id,
    vehicle_plate: r.vehicle_plate,
    driver_price: r.driver_price ?? 0,
    driver_settlement_price: r.driver_settlement_price ?? null,
    loading: r.loading || 'طنطا',
    destination: r.destination || 'القاهرة',
    office: r.office,
    advance: r.advance ?? 0,
    net: r.net ?? 100,
    sarf: r.sarf ?? 15,
    kartano: r.kartano || 'K-'+i,
    date: r.date || receiptDate,
    driver_name: r.driver_name || null,
    type: r.type || null,
    weight: r.weight ?? 0,
    weight2: r.weight2 ?? 0,
    deficit: r.deficit ?? 0,
    weightTotal: r.weightTotal ?? 0,
    officeAmount: r.officeAmount ?? 0,
    discount: r.discount ?? 0,
    add: r.add ?? 0,
    row_order: i,
    payment_status: r.payment_status || 'unpaid'
  }));
  const total=rows.reduce((s,r)=> s+Number(r.net||0),0);
  const payload={ id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name || 'Owner', receipt_date: receiptDate, total, rows };
  let res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
  assert.equal(res.status,201, `receipt create 201: ${await res.text().then(t=> t.slice(0,200))}`);
  return payload;
}

describe('DELETE ledger-count hardening (9 scenarios)', ()=>{

  it('1 normal deletion: 1 company+1 vehicle per row -> success and reverses exactly', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:120, sarf:10}], owner);
      // verify ledger counts
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.filter(l=> l.effect==='receipt_row_company_charge' && l.reference_type==='receipt_row_company_charge').length,1,'1 company charge');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_vehicle_balance' && l.reference_type==='receipt_row_vehicle_balance').length,1,'1 vehicle balance');
      const beforeReceipt=getReceipt(dir, receiptId);
      assert.equal(beforeReceipt.deleted_at,null);
      // delete
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,200);
      let body=await res.json();
      assert.equal(body.deleted,true);
      // verify reversed
      legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.length,0,'no active after delete');
      // check audit history preserved
      let all=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
      assert.equal(all.length,2,'audit 2 legs');
      assert.ok(all.every(l=> l.is_reversed===1),'both reversed');
      const afterReceipt=getReceipt(dir, receiptId);
      assert.ok(afterReceipt.deleted_at!==null,'receipt soft-deleted');
      const rows=getReceiptRows(dir, receiptId);
      assert.ok(rows.every(r=> r.deleted_at!==null),'rows soft-deleted');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2 missing company-charge movement -> rejection and no mutation', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:100, sarf:15}], owner);
      // remove company charge (simulate missing)
      withDB(dir, db=>{
        db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=0`).run(new Date().toISOString(), Date.now(), rowId);
      });
      let beforeLegs=getActiveLedgerForRow(dir, rowId);
      assert.equal(beforeLegs.filter(l=> l.effect==='receipt_row_company_charge').length,0,'missing company');
      assert.equal(beforeLegs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'vehicle still 1');
      const beforeReceipt=getReceipt(dir, receiptId);
      const beforeRows=getReceiptRows(dir, receiptId);
      // attempt delete
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      assert.equal(body.ledger,'company_charge');
      assert.equal(body.row_id,rowId);
      // verify no mutation
      let afterReceipt=getReceipt(dir, receiptId);
      assert.equal(afterReceipt.deleted_at,null,'receipt not deleted');
      let afterRows=getReceiptRows(dir, receiptId);
      assert.equal(afterRows.length, beforeRows.length);
      assert.ok(afterRows.every(r=> r.deleted_at===null));
      let afterLegs=getActiveLedgerForRow(dir, rowId);
      assert.equal(afterLegs.filter(l=> l.effect==='receipt_row_vehicle_balance' && l.is_reversed===0).length,1,'vehicle still active, no partial reversal');
      // audit unchanged: company still reversed (as we made), vehicle not reversed
      let audit=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
      assert.equal(audit.filter(l=> l.effect==='receipt_row_vehicle_balance' && l.is_reversed===0).length,1);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3 duplicate company-charge movements -> rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:80, sarf:5}], owner);
      // duplicate company charge
      const orig=getActiveLedgerForRow(dir, rowId).find(l=> l.effect==='receipt_row_company_charge');
      assert.ok(orig,'orig exists');
      // insert duplicate
      const dup={...orig};
      delete dup.id;
      dup.created_at=Date.now(); dup.updated_at=Date.now();
      // keep is_reversed 0, deleted null
      insertLedgerLeg(dir, dup);
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_company_charge'`),2,'duplicate inserted');
      let before=getReceipt(dir, receiptId);
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      assert.equal(body.actual,2);
      assert.equal(body.expected,1);
      // verify no mutation
      let after=getReceipt(dir, receiptId);
      assert.equal(after.deleted_at,null);
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.filter(l=> l.effect==='receipt_row_company_charge').length,2,'still 2, no reversal');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'vehicle untouched');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('4 unexpected company-charge when no office -> rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      // create receipt without office
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: null, net:50, sarf:0}], owner);
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.filter(l=> l.effect==='receipt_row_company_charge').length,0,'no company initially');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'1 vehicle');
      // inject unexpected company charge
      const sample=getActiveLedgerForRow(dir, rowId).find(l=> l.effect==='receipt_row_vehicle_balance');
      const now=Date.now(); const iso=new Date().toISOString();
      insertLedgerLeg(dir, {
        owner_id: office.id, owner_name: office.name, client_id: office.id, client_type:'office', client_name: office.name,
        vehicle_id: null, vehicle_plate: null, type:'withdraw', effect:'receipt_row_company_charge', amount:5000,
        reference_type:'receipt_row_company_charge', reference_id: rowId, date:'2026-03-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'injected', created_at:now, updated_at:now, deleted_at:null
      });
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_company_charge'`),1,'injected 1');
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      assert.equal(body.expected,0);
      assert.equal(body.actual,1);
      assert.equal(body.ledger,'company_charge');
      // verify no mutation
      let afterRec=getReceipt(dir, receiptId);
      assert.equal(afterRec.deleted_at,null);
      let afterLegs=getActiveLedgerForRow(dir, rowId);
      assert.equal(afterLegs.length,2,'both still active');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('5 missing vehicle-balance movement -> rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:70, sarf:7}], owner);
      withDB(dir, db=>{
        db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE reference_id=? AND effect='receipt_row_vehicle_balance'`).run(new Date().toISOString(), Date.now(), rowId);
      });
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,0,'missing vehicle');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_company_charge').length,1,'company still');
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      assert.equal(body.ledger,'vehicle_balance');
      assert.equal(body.expected,1);
      assert.equal(body.actual,0);
      // no partial: company not reversed
      let afterLegs=getActiveLedgerForRow(dir, rowId);
      assert.equal(afterLegs.filter(l=> l.effect==='receipt_row_company_charge').length,1,'company still active');
      let rec=getReceipt(dir, receiptId);
      assert.equal(rec.deleted_at,null);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6 duplicate vehicle-balance movements -> rejection', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: null, net:90, sarf:0}], owner);
      const orig=getActiveLedgerForRow(dir, rowId).find(l=> l.effect==='receipt_row_vehicle_balance');
      assert.ok(orig);
      const dup={...orig}; delete dup.id; dup.created_at=Date.now(); dup.updated_at=Date.now();
      insertLedgerLeg(dir, dup);
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_vehicle_balance'`),2);
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      assert.equal(body.ledger,'vehicle_balance');
      assert.equal(body.actual,2);
      let rec=getReceipt(dir, receiptId);
      assert.equal(rec.deleted_at,null,'not deleted');
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.length,2,'still 2 active, no partial');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7 double deletion cannot reverse again', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:60, sarf:6}], owner);
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,200);
      let audit1=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
      assert.equal(audit1.length,2);
      assert.ok(audit1.every(l=> l.is_reversed===1));
      // second delete
      res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,404);
      let body=await res.json();
      assert.equal(body.code,'not_found');
      let audit2=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=?`).all(rowId));
      assert.equal(audit2.length,2,'no extra reversal');
      assert.ok(audit2.every(l=> l.is_reversed===1),'still reversed once');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('8 settlement compatibility: unconfirmed snapshot unchanged + ledger mismatch rolls back settlement', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:100, sarf:10}], owner);
      // create settlement legs
      const groupId=crypto.randomUUID();
      const now=Date.now(); const iso=new Date().toISOString();
      insertLedgerLeg(dir, {
        owner_id: crypto.randomUUID(), owner_name:'Drv', client_id: crypto.randomUUID(), client_type:'driver', vehicle_id: vehicle.id, vehicle_plate: vehicle.plate,
        type:'driver_karta_payment', effect:null, amount:-5000, reference_type:'receipt_row', reference_id: rowId,
        date:'2026-03-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'settlement', batch_id:null, settlement_group_id:groupId, created_at:now, updated_at:now, deleted_at:null
      });
      insertLedgerLeg(dir, {
        owner_id: owner.id, owner_name: owner.name, client_id: owner.id, client_type:'owner', vehicle_id: vehicle.id, vehicle_plate: vehicle.plate,
        type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id: rowId,
        date:'2026-03-10', applied_at:iso, is_reversed:0, reversed_at:null, note:'settlement', batch_id:null, settlement_group_id:groupId, created_at:now, updated_at:now, deleted_at:null
      });
      // initial DELETE without confirm -> settlement_active
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let body=await res.json();
      assert.equal(body.code,'settlement_active');
      assert.equal(body.affected.length,1);
      assert.equal(body.affected[0].settlement_group_id, groupId);
      // verify no mutation yet
      assert.equal(getReceipt(dir, receiptId).deleted_at,null);
      assert.equal(countLedgerActive(dir, `settlement_group_id='${groupId}'`),2,'settlement still active');
      // corrupt ledger: missing company charge to trigger inconsistent_ledger
      withDB(dir, db=>{
        db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE reference_id=? AND effect='receipt_row_company_charge'`).run(new Date().toISOString(), Date.now(), rowId);
      });
      // now try confirmed delete with previously obtained snapshot -> should fail with inconsistent_ledger and rollback settlement
      res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{confirmSettlementReversal:true, confirmed_snapshot: body.affected}}, jar);
      assert.equal(res.status,409);
      body=await res.json();
      assert.equal(body.code,'inconsistent_ledger');
      // settlement must still be active (rolled back)
      assert.equal(countLedgerActive(dir, `settlement_group_id='${groupId}'`),2,'settlement not reversed after ledger mismatch');
      assert.equal(getReceipt(dir, receiptId).deleted_at,null,'receipt not deleted');
      // fix ledger back
      withDB(dir, db=>{
        db.prepare(`UPDATE vehicle_ledger SET is_reversed=0, reversed_at=NULL, updated_at=? WHERE reference_id=? AND effect='receipt_row_company_charge' AND is_reversed=1`).run(Date.now(), rowId);
      });
      // re-request warning to get fresh snapshot (legIds may have changed due to our direct update? But company leg id unchanged)
      res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,409);
      let fresh=await res.json();
      res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{confirmSettlementReversal:true, confirmed_snapshot: fresh.affected}}, jar);
      assert.equal(res.status,200);
      let delBody=await res.json();
      assert.ok(delBody.deleted);
      assert.equal(countLedgerActive(dir, `settlement_group_id='${groupId}'`),0,'settlement reversed after correct ledger');
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_company_charge'`),0,'company reversed');
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_vehicle_balance'`),0,'vehicle reversed');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('9 company-payment compatibility: active payment blocks delete, no payment movement modified', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[{row_id: rowId, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:100, sarf:10}], owner);
      const beforeLegs=getActiveLedgerForRow(dir, rowId);
      assert.equal(beforeLegs.filter(l=> l.effect==='receipt_row_company_charge').length,1);
      assert.equal(beforeLegs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1);
      // mark paid and insert payment leg
      withDB(dir, db=>{
        db.prepare(`UPDATE receipt_rows SET payment_status='paid' WHERE row_id=?`).run(rowId);
        const now=Date.now(); const iso=new Date().toISOString();
        db.prepare(`INSERT INTO vehicle_ledger (owner_id, owner_name, client_id, client_type, vehicle_id, vehicle_plate, type, effect, amount, reference_type, reference_id, date, applied_at, is_reversed, reversed_at, note, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).run(
          office.id, office.name, office.id, 'office', null, null, 'deposit', 'receipt_row_payment_company', 11000, 'receipt_row_payment_company', rowId, '2026-03-10', iso, 0, null, 'payment', now, now
        );
      });
      assert.equal(countLedgerActive(dir, `reference_id='${rowId}' AND effect='receipt_row_payment_company'`),1,'payment active');
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,400);
      let body=await res.json();
      assert.equal(body.code,'payment_active');
      // verify no mutation
      assert.equal(getReceipt(dir, receiptId).deleted_at,null);
      let legs=getActiveLedgerForRow(dir, rowId);
      assert.equal(legs.filter(l=> l.effect==='receipt_row_company_charge').length,1,'company not reversed');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_vehicle_balance').length,1,'vehicle not reversed');
      assert.equal(legs.filter(l=> l.effect==='receipt_row_payment_company').length,1,'payment still active, not modified');
      let paymentAudit=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id=? AND effect='receipt_row_payment_company'`).all(rowId));
      assert.equal(paymentAudit.length,1);
      assert.equal(paymentAudit[0].is_reversed,0);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('10 multi-row receipt normal deletion reverses all rows', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir,srv);
      const {owner, vehicle, office}=await createOwnerVehicleOffice(dir,srv,jar);
      const receiptId=crypto.randomUUID(); const r1=crypto.randomUUID(); const r2=crypto.randomUUID();
      await createReceiptViaAPI(dir,srv,jar,receiptId,[
        {row_id: r1, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: office.name, net:100, sarf:10},
        {row_id: r2, vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, office: null, net:50, sarf:0}
      ], owner);
      assert.equal(countLedgerActive(dir, `reference_id='${r1}' AND effect='receipt_row_company_charge'`),1);
      assert.equal(countLedgerActive(dir, `reference_id='${r1}' AND effect='receipt_row_vehicle_balance'`),1);
      assert.equal(countLedgerActive(dir, `reference_id='${r2}' AND effect='receipt_row_company_charge'`),0);
      assert.equal(countLedgerActive(dir, `reference_id='${r2}' AND effect='receipt_row_vehicle_balance'`),1);
      let res=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,200);
      assert.equal(countLedgerActive(dir, `reference_id='${r1}'`),0);
      assert.equal(countLedgerActive(dir, `reference_id='${r2}'`),0);
      let audit=withDB(dir, db=> db.prepare(`SELECT * FROM vehicle_ledger WHERE reference_id IN (?,?)`).all(r1,r2));
      assert.equal(audit.length,3); // 2 for r1 +1 for r2
      assert.ok(audit.every(l=> l.is_reversed===1));
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
