/**
 * data-integrity-fixes.test.js
 *
 * Covers the five approved data-integrity fixes:
 *   1. an existing database is migrated forward, never wiped
 *   2. driver balance and driver statement agree (settlements never touch them)
 *   5. company_name / company_phone are stored on the receipt
 *   6. an office rename also updates the ledger name snapshots
 *   9. ledger-integrity diagnostics perform a real check
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h,0x01000193);} return h>>>0; }
function normalizedDataDir(p){ const n=path.resolve(p).replace(/\/+$/,''); return n.toLowerCase(); }
function getPort(dataDir){ return 35500 + (fnv1a(normalizedDataDir(dataDir)) % 8000); }

async function startServer(dataDir){
  const port=getPort(dataDir);
  const origin=`http://127.0.0.1:${port}`;
  const cwd = process.cwd().endsWith('driver-system') ? process.cwd() : path.resolve(process.cwd(),'driver-system');
  const child=spawn(process.execPath, ['server/index.js'], { env:{...process.env, DATA_DIR:dataDir, PORT:String(port)}, cwd, stdio:['ignore','pipe','pipe'] });
  child._origin=origin; child._port=port; child._out='';
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=> reject(new Error('server start timeout '+origin+' out='+child._out)), 10000);
    const onData=(d)=>{ child._out+=String(d); if(child._out.includes('Karta server listening')||child._out.includes(origin)){ clearTimeout(timeout); setTimeout(resolve,300); } };
    child.stdout.on('data',onData); child.stderr.on('data',onData);
    child.on('error',(e)=>{ clearTimeout(timeout); reject(e); });
    child.on('exit',(code)=>{ if(code!==0 && code!==null){ clearTimeout(timeout); reject(new Error('server exit '+code+' out='+child._out)); }});
  });
  for(let i=0;i<30;i++){ try{ const r=await fetch(`${origin}/api/health`); if(r.ok) break; }catch{} await new Promise(r=>setTimeout(r,100)); }
  return child;
}
function stopServer(child){ return new Promise(res=>{ if(!child||child.killed) return res(); child.kill('SIGTERM'); const t=setTimeout(()=>{ try{ child.kill('SIGKILL'); }catch{} res(); },2000); child.on('exit',()=>{ clearTimeout(t); res(); }); }); }
async function fetchWithCookies(url, opts={}, jar){
  opts.headers = opts.headers||{};
  if(jar && jar.cookies) opts.headers['Cookie']=jar.cookies;
  if(jar && jar.csrf) opts.headers['X-CSRF-Token']=jar.csrf;
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD' && !opts.headers['Origin']) opts.headers['Origin']=jar?jar.origin:'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),'karta-integrity-')); }
function withDB(dir, fn){
  const db=new DatabaseSync(path.join(dir,'karta.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  try{ return fn(db); } finally{ try{ db.close(); }catch{} }
}
function insertLedgerLeg(dir, leg){
  withDB(dir, db=>{
    const cols=Object.keys(leg); const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO vehicle_ledger (${cols.map(c=>`"${c}"`).join(',')}) VALUES (${ph})`).run(...cols.map(c=> leg[c]));
  });
}
async function setupAuth(dir, srv, pwd='integrity-pw'){
  const origin=srv._origin;
  let res=await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:pwd})});
  assert.ok([200,201].includes(res.status), 'setup '+res.status);
  res=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:pwd})});
  assert.equal(res.status,200,'login');
  const lj=await res.json();
  const jar={ origin, cookies: (res.headers.get('set-cookie')?.match(/karta_sid=[^;]+/)||[])[0], csrf: lj.csrfToken };
  assert.ok(jar.cookies && jar.csrf, 'session cookie and csrf token');
  return jar;
}
async function createFixtures(srv, jar){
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
async function createReceiptWithRow(srv, jar, {owner, vehicle, driver, office=null, extraHeader={}}){
  const origin=srv._origin;
  const rowId=crypto.randomUUID();
  const receiptId=crypto.randomUUID();
  const rows=[{
    row_id: rowId, driver_id: driver.id, driver_name: driver.name,
    vehicle_id: vehicle.id, vehicle_plate: vehicle.plate,
    driver_price: 10, driver_settlement_price: null,
    loading:'طنطا', destination:'القاهرة', office,
    advance:0, weight:0, deficit:0, officeAmount:0, discount:0, add:0,
    net:10, sarf:0, kartano:'K-'+rowId.slice(0,4),
    date:'2026-10-10', type:'test', payment_status:'unpaid', row_order:0,
  }];
  const payload={ id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name||owner.vehicle_number, receipt_date:'2026-10-10', total:10, rows, ...extraHeader };
  const res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body: payload}, jar);
  const body=await res.text().catch(()=> '');
  assert.equal(res.status, 201, `create receipt ${body.slice(0,500)}`);
  return { rowId, receiptId };
}

// ── 1. an existing database is migrated forward, never wiped ───────────────
describe('1. schema migration preserves existing data', {concurrency: 1}, ()=>{
  it('upgrades an old database in place and keeps every row', async ()=>{
    const dir=tmpDir();
    // Build a database exactly as an older release would have left it.
    withDB(dir, db=>{
      db.exec(`CREATE TABLE vehicle_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT, owner_name TEXT, client_id TEXT, client_type TEXT, client_name TEXT,
        vehicle_id TEXT, vehicle_plate TEXT,
        type TEXT CHECK(type IN ('deposit','withdraw')),
        effect TEXT, amount INTEGER NOT NULL, reference_type TEXT, reference_id TEXT,
        date TEXT, applied_at TEXT, is_reversed INTEGER NOT NULL DEFAULT 0, reversed_at TEXT,
        note TEXT, maintenance_type TEXT, maintenance_quantity REAL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER, deleted_at INTEGER
      ) STRICT;`);
      db.exec(`CREATE TABLE receipts (
        id TEXT PRIMARY KEY, client_id TEXT, client_type TEXT, client_name TEXT,
        receipt_date TEXT, total INTEGER NOT NULL DEFAULT 0, notes TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER, deleted_at INTEGER
      ) STRICT;`);
      db.prepare(`INSERT INTO vehicle_ledger (owner_id, type, amount, note, date) VALUES (?,?,?,?,?)`)
        .run('owner-legacy', 'deposit', 12345, 'قديم', '2026-01-01');
      db.prepare(`INSERT INTO receipts (id, client_id, receipt_date, total, notes) VALUES (?,?,?,?,?)`)
        .run('legacy-receipt', 'owner-legacy', '2026-01-01', 12345, 'فاتورة قديمة');
    });

    const srv=await startServer(dir);
    try{
      await setupAuth(dir, srv);
      const state = withDB(dir, db=> ({
        ledgerRows: db.prepare('SELECT id, owner_id, amount, note FROM vehicle_ledger ORDER BY id').all(),
        receiptRows: db.prepare('SELECT id, total, notes FROM receipts ORDER BY id').all(),
        ledgerCols: db.prepare('PRAGMA table_info(vehicle_ledger)').all().map(c=>c.name),
        receiptCols: db.prepare('PRAGMA table_info(receipts)').all().map(c=>c.name),
      }));
      assert.equal(state.ledgerRows.length, 1, 'legacy ledger row must survive the upgrade');
      assert.equal(state.ledgerRows[0].amount, 12345);
      assert.equal(state.ledgerRows[0].note, 'قديم');
      assert.equal(state.receiptRows.length, 1, 'legacy receipt must survive the upgrade');
      assert.equal(state.receiptRows[0].notes, 'فاتورة قديمة');
      for(const c of ['settlement_group_id','batch_id']) assert.ok(state.ledgerCols.includes(c), `vehicle_ledger.${c} added`);
      for(const c of ['company_name','company_phone']) assert.ok(state.receiptCols.includes(c), `receipts.${c} added`);
      // the widened CHECK must now accept a settlement leg on the migrated table
      withDB(dir, db=>{
        db.prepare(`INSERT INTO vehicle_ledger (owner_id, type, amount, date) VALUES (?,?,?,?)`).run('d1','driver_karta_payment',-500,'2026-10-10');
      });
    } finally { await stopServer(srv); }
  });

  it('refuses to start on a file that is not a Karta database and keeps it', async ()=>{
    const dir=tmpDir();
    withDB(dir, db=>{
      db.exec('CREATE TABLE something_else (id TEXT PRIMARY KEY, value TEXT) STRICT;');
      db.prepare('INSERT INTO something_else (id, value) VALUES (?,?)').run('a','keep-me');
    });
    let failed=false; let message='';
    try{ const srv=await startServer(dir); await stopServer(srv); }catch(e){ failed=true; message=String(e && e.message || e); }
    assert.ok(failed, 'server must refuse to start');
    assert.match(message, /مش قاعدة بيانات نظام السائقين/);
    assert.match(message, /left unchanged; no file was deleted/);
    const kept = withDB(dir, db=> db.prepare('SELECT count(*) c FROM something_else').get().c);
    assert.equal(kept, 1, 'the file must be left untouched');
  });
});

// ── 2. settlements never touch the driver balance or statement ─────────────
describe('2. driver balance and driver statement agree', {concurrency: 1}, ()=>{
  it('excludes karta settlements from both and reports the same total', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const {owner, vehicle, driver}=await createFixtures(srv, jar);
      const {rowId}=await createReceiptWithRow(srv, jar, {owner, vehicle, driver});
      const now=Date.now();
      // the driver's own money movement
      insertLedgerLeg(dir, {
        owner_id: driver.id, owner_name: null, client_id: null, client_type: 'driver', client_name: null,
        vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, type: 'deposit', effect: 'manual_vehicle_balance',
        amount: 5000, reference_type: null, reference_id: null, date: '2026-10-09', applied_at: '2026-10-09T10:00:00',
        is_reversed: 0, reversed_at: null, note: 'إيداع', created_at: now, updated_at: now, deleted_at: null,
      });
      // a karta settlement charged to the vehicle: its driver leg is negative
      insertLedgerLeg(dir, {
        owner_id: driver.id, owner_name: null, client_id: null, client_type: 'driver', client_name: null,
        vehicle_id: vehicle.id, vehicle_plate: vehicle.plate, type: 'driver_karta_payment', effect: null,
        amount: -3000, reference_type: 'receipt_row', reference_id: rowId, settlement_group_id: 'g-test-1',
        date: '2026-10-10', applied_at: '2026-10-10T10:00:00', is_reversed: 0, reversed_at: null,
        note: 'تسوية', batch_id: null, created_at: now, updated_at: now, deleted_at: null,
      });

      const balRes=await fetchWithCookies(`${srv._origin}/api/financial/drivers/${driver.id}/balance`, {method:'GET'}, jar);
      assert.equal(balRes.status, 200);
      const balance=await balRes.json();
      const ledRes=await fetchWithCookies(`${srv._origin}/api/financial/drivers/${driver.id}/ledger`, {method:'GET'}, jar);
      assert.equal(ledRes.status, 200);
      const ledger=await ledRes.json();

      assert.ok(!ledger.some(e=> e.type==='driver_karta_payment'), 'the statement must not list a settlement');
      assert.equal(ledger.length, 1, 'only the driver\'s own movement is listed');
      assert.equal(balance.balance, 50, 'settlement must not reduce the driver balance');
      const statementTotal = ledger.reduce((sum, e)=> sum + (e.type==='deposit' ? Math.abs(e.amount) : -Math.abs(e.amount)), 0);
      assert.equal(statementTotal, balance.balance, 'balance and statement must agree');
      assert.equal(balance.entry_count, ledger.length, 'entry count must match the statement');
    } finally { await stopServer(srv); }
  });
});

// ── 5. company_name / company_phone are stored ────────────────────────────
describe('5. receipt company fields are stored', {concurrency: 1}, ()=>{
  it('keeps company_name and company_phone sent by the form', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const {owner, vehicle, driver}=await createFixtures(srv, jar);
      const {receiptId}=await createReceiptWithRow(srv, jar, {owner, vehicle, driver, extraHeader:{company_name:'شركة النور', company_phone:'01001234567'}});

      const got=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'GET'}, jar);
      assert.equal(got.status, 200);
      const body=await got.json();
      const record = body.receipt || body;
      assert.equal(record.company_name, 'شركة النور');
      assert.equal(record.company_phone, '01001234567');

      const stored = withDB(dir, db=> db.prepare('SELECT company_name, company_phone FROM receipts WHERE id=?').get(receiptId));
      assert.equal(stored.company_name, 'شركة النور');
      assert.equal(stored.company_phone, '01001234567');
    } finally { await stopServer(srv); }
  });

  it('updates both fields on receipt edit', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const {owner, vehicle, driver}=await createFixtures(srv, jar);
      const {receiptId}=await createReceiptWithRow(srv, jar, {owner, vehicle, driver, extraHeader:{company_name:'شركة النور', company_phone:'01001234567'}});
      const put=await fetchWithCookies(`${srv._origin}/api/receipts/${receiptId}`, {method:'PUT', body:{company_name:'شركة الفجر', company_phone:'01119999999'}}, jar);
      assert.equal(put.status, 200, await put.text().catch(()=> ''));
      const stored = withDB(dir, db=> db.prepare('SELECT company_name, company_phone FROM receipts WHERE id=?').get(receiptId));
      assert.equal(stored.company_name, 'شركة الفجر');
      assert.equal(stored.company_phone, '01119999999');
    } finally { await stopServer(srv); }
  });
});

// ── 6. office rename keeps the ledger snapshots consistent ────────────────
describe('6. office rename updates ledger name snapshots', {concurrency: 1}, ()=>{
  it('rewrites client_name, owner_name and note on office ledger rows', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const created=await fetchWithCookies(`${srv._origin}/api/offices`, {method:'POST', body:{name:'مكتب الأمل', phone:'0100'}}, jar);
      assert.equal(created.status, 201);
      const office=await created.json();
      const now=Date.now();
      insertLedgerLeg(dir, {
        owner_id: office.id, owner_name: 'مكتب الأمل', client_id: office.id, client_type: 'office', client_name: 'مكتب الأمل',
        vehicle_id: null, vehicle_plate: null, type: 'withdraw', effect: 'manual_office_balance',
        amount: 1000, reference_type: 'manual_office_balance', reference_id: null, date: '2026-10-01',
        applied_at: '2026-10-01T10:00:00', is_reversed: 0, reversed_at: null,
        note: 'تحميل كارتة على الشركة — الصافي + الصرف (مكتب الأمل)',
        created_at: now, updated_at: now, deleted_at: null,
      });
      // an unrelated office row must not be touched
      insertLedgerLeg(dir, {
        owner_id: 'other-office', owner_name: 'مكتب آخر', client_id: 'other-office', client_type: 'office', client_name: 'مكتب آخر',
        vehicle_id: null, vehicle_plate: null, type: 'withdraw', effect: 'manual_office_balance',
        amount: 1000, reference_type: 'manual_office_balance', reference_id: null, date: '2026-10-01',
        applied_at: '2026-10-01T10:00:00', is_reversed: 0, reversed_at: null,
        note: 'تحميل كارتة على الشركة — الصافي + الصرف (مكتب آخر)',
        created_at: now, updated_at: now, deleted_at: null,
      });

      const put=await fetchWithCookies(`${srv._origin}/api/offices/${office.id}`, {method:'PUT', body:{name:'مكتب النور'}}, jar);
      assert.equal(put.status, 200, await put.text().catch(()=> ''));

      const rows = withDB(dir, db=> db.prepare("SELECT * FROM vehicle_ledger WHERE client_id IN (?,?) ORDER BY client_id").all(office.id,'other-office'));
      const mine = rows.find(r=> r.client_id===office.id);
      const other = rows.find(r=> r.client_id==='other-office');
      assert.equal(mine.client_name, 'مكتب النور');
      assert.equal(mine.owner_name, 'مكتب النور');
      assert.ok(mine.note.includes('(مكتب النور)'), 'note must carry the new name: '+mine.note);
      assert.ok(!mine.note.includes('مكتب الأمل'), 'note must not keep the old name');
      assert.equal(other.client_name, 'مكتب آخر', 'unrelated office rows are untouched');
      assert.equal(other.note, 'تحميل كارتة على الشركة — الصافي + الصرف (مكتب آخر)');
    } finally { await stopServer(srv); }
  });
});

// ── 9. ledger-integrity diagnostics are a real check ──────────────────────
describe('9. ledger integrity diagnostics', {concurrency: 1}, ()=>{
  it('reports a healthy ledger valid and a broken one invalid', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const {owner, vehicle, driver}=await createFixtures(srv, jar);
      const {rowId}=await createReceiptWithRow(srv, jar, {owner, vehicle, driver});

      const ok=await fetchWithCookies(`${srv._origin}/api/financial/diagnostics/ledger-integrity`, {method:'GET'}, jar);
      assert.equal(ok.status, 200);
      const healthy=await ok.json();
      assert.equal(healthy.isValid, true, 'healthy ledger: '+JSON.stringify(healthy.diagnostics));
      assert.deepEqual(healthy.diagnostics, []);
      assert.equal(healthy.counts.checks_run > 0, true, 'checks must actually run');
      assert.ok(healthy.counts.ledger_entries >= 1, 'the ledger must be read');

      // break it: the vehicle balance leg no longer matches the row net
      withDB(dir, db=> db.prepare("UPDATE vehicle_ledger SET amount=? WHERE reference_id=? AND reference_type='receipt_row_vehicle_balance'").run(999, rowId));

      const bad=await fetchWithCookies(`${srv._origin}/api/financial/diagnostics/ledger-integrity`, {method:'GET'}, jar);
      assert.equal(bad.status, 200);
      const broken=await bad.json();
      assert.equal(broken.isValid, false, 'a mismatched ledger must not report valid');
      assert.ok(broken.diagnostics.some(d=> d.code==='receipt_row_vehicle_balance_leg'), JSON.stringify(broken.diagnostics));
      assert.ok(broken.counts.errors >= 1);
    } finally { await stopServer(srv); }
  });

  it('detects a deleted ledger leg and a receipt total mismatch', async ()=>{
    const dir=tmpDir();
    const srv=await startServer(dir);
    try{
      const jar=await setupAuth(dir, srv);
      const {owner, vehicle, driver}=await createFixtures(srv, jar);
      const {rowId, receiptId}=await createReceiptWithRow(srv, jar, {owner, vehicle, driver});
      withDB(dir, db=>{
        db.prepare("DELETE FROM vehicle_ledger WHERE reference_id=? AND reference_type='receipt_row_vehicle_balance'").run(rowId);
        db.prepare('UPDATE receipts SET total=? WHERE id=?').run(999999, receiptId);
      });
      const res=await fetchWithCookies(`${srv._origin}/api/financial/diagnostics/ledger-integrity`, {method:'GET'}, jar);
      assert.equal(res.status, 200);
      const body=await res.json();
      assert.equal(body.isValid, false);
      const codes=body.diagnostics.map(d=> d.code);
      assert.ok(codes.includes('receipt_row_vehicle_balance_leg'), JSON.stringify(codes));
      assert.ok(codes.includes('receipt_total_matches_rows'), JSON.stringify(codes));
    } finally { await stopServer(srv); }
  });
});
