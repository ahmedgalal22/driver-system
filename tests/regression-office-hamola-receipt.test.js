import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193);} return h>>>0; }
function normalizedDataDir(p){ let n=path.resolve(p).replace(/\//g,'\\'); n=n.replace(/\\+$/,''); return n.toLowerCase();}
function getPort(dataDir){ return 33200 + (fnv1a(normalizedDataDir(dataDir)) % 10000); }

async function startServer(dataDir){
  const port=getPort(dataDir);
  const origin=`http://127.0.0.1:${port}`;
  const cwd = process.cwd().endsWith('driver-system') ? process.cwd() : path.resolve(process.cwd(), 'driver-system');
  const child=spawn(process.execPath, ['server/index.js'], { env:{...process.env, DATA_DIR: dataDir, PORT: String(port)}, cwd, stdio:['ignore','pipe','pipe'] });
  child._origin=origin; child._port=port;
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=> reject(new Error('server start timeout '+origin)), 10000);
    let out='';
    const onData=(d)=>{ out+=String(d); if(out.includes('Karta server listening') || out.includes(origin)){ clearTimeout(timeout); setTimeout(resolve,300);} };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('error', (e)=>{ clearTimeout(timeout); reject(e); });
    child.on('exit', (code)=>{ if(code!==0 && code!==null){ clearTimeout(timeout); reject(new Error('server exit '+code+' out='+out)); }});
  });
  for(let i=0;i<20;i++){ try{ const r=await fetch(`${origin}/api/health`); if(r.ok) break; }catch{} await new Promise(r=> setTimeout(r,100)); }
  return child;
}
function stopServer(child){ return new Promise(res=>{ if(!child||child.killed) return res(); child.kill('SIGTERM'); const t=setTimeout(()=>{ try{ child.kill('SIGKILL');}catch{} res();},2000); child.on('exit', ()=>{ clearTimeout(t); res();}); }); }
async function fetchWithCookies(url, opts={}, jar){
  opts.headers=opts.headers||{};
  if(jar && jar.cookies) opts.headers['Cookie']=jar.cookies;
  if(jar && jar.csrf) opts.headers['X-CSRF-Token']=jar.csrf;
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD') opts.headers['Origin']=jar ? jar.origin : 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){ if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json'; opts.body=JSON.stringify(opts.body); }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie'); if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(), 'karta-reg-')); }

async function setupAuth(dir){
  const srv=await startServer(dir);
  const origin=srv._origin;
  await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'testpw'})});
  const login=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'testpw'})});
  assert.equal(login.status,200);
  const lj=await login.json();
  const jar={origin, cookies: login.headers.get('set-cookie').match(/karta_sid=[^;]+/)[0], csrf: lj.csrfToken};
  return {srv, origin, jar};
}

describe('P0 regression: office rename + hamola CRUD/normalization + receipt sync (isolated DATA_DIR)', ()=>{

  // A) Office rename
  it('A1 office rename persists after reload and preserves phone + hamolaRows', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      // create office
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OriginalOffice', phone:'010'}]}}, jar);
      assert.equal(res.status,201);
      let offices=await res.json(); if(!Array.isArray(offices)) offices=[offices];
      const oid=offices[0].id;
      // add hamola to preserve across rename
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'Cairo', destination_place:'Alex', item_type:'sand'}}, jar);
      assert.equal(res.status,200);
      let o=await res.json(); assert.equal(JSON.parse(o.hamolaRows).length,1);
      // rename
      res=await fetchWithCookies(`${origin}/api/offices/${oid}`, {method:'PUT', body:{name:'RenamedOffice'}}, jar);
      assert.equal(res.status,200);
      o=await res.json();
      assert.equal(o.name,'RenamedOffice');
      assert.equal(o.phone,'010', 'phone preserved');
      // reload persistence: GET all
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      assert.equal(res.status,200);
      const all=await res.json();
      const found=all.find(x=> x.id===oid);
      assert.ok(found); assert.equal(found.name,'RenamedOffice'); assert.equal(found.phone,'010');
      const rows=JSON.parse(found.hamolaRows); assert.equal(rows.length,1); assert.equal(rows[0].loading_place,'Cairo');
      // also create receipt referencing old name? Actually test receipt_rows propagation
      let r=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-RENAME'}}, jar);
      const owner=await r.json();
      r=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'REN-1', owner_id: owner.id}}, jar);
      const veh=await r.json();
      // need office exists for receipt ledger: receipt row office=RenamedOffice (new name)
      // first create a receipt with old-named office before rename vs post? Test propagation: create receipt with OriginalOffice name then rename should propagate
      // recreate fresh office+receipt to test propagation
      // create second office for propagation test
      res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'PropOffice'}]}}, jar);
      assert.equal(res.status,201);
      let poff=await res.json(); if(!Array.isArray(poff)) poff=[poff]; poff=poff[0];
      const rid=crypto.randomUUID(); const rowId=crypto.randomUUID();
      r=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: rid, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total: 10, rows:[{row_id: rowId, vehicle_id: veh.id, office:'PropOffice', loading:'Lx', destination:'Dx', type:'sand', net:10, sarf:0, officeAmount:0, discount:0, add:0, payment_status:'unpaid'}]}}, jar);
      assert.equal(r.status,201);
      // rename PropOffice
      r=await fetchWithCookies(`${origin}/api/offices/${poff.id}`, {method:'PUT', body:{name:'PropOfficeRenamed'}}, jar);
      assert.equal(r.status,200);
      // verify receipt_rows office propagated (where receipt not deleted)
      const dbPath=path.join(dir,'karta.db');
      const snap=new DatabaseSync(dbPath); snap.exec('PRAGMA foreign_keys=ON;');
      const rr=snap.prepare('SELECT office FROM receipt_rows WHERE row_id=?').get(rowId);
      snap.close();
      assert.equal(rr.office,'PropOfficeRenamed', 'receipt_rows office should propagate on office rename');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('A2 office rename duplicate 409 preserves original and surfaces validation 400', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'Alpha'},{name:'Beta'}]}}, jar);
      assert.equal(res.status,201);
      let all=await res.json();
      const alpha=all.find(o=> o.name==='Alpha'); const beta=all.find(o=> o.name==='Beta');
      // attempt duplicate rename Beta -> Alpha
      res=await fetchWithCookies(`${origin}/api/offices/${beta.id}`, {method:'PUT', body:{name:'Alpha'}}, jar);
      assert.equal(res.status,409, 'duplicate should 409'); assert.equal((await res.json()).code,'duplicate');
      // empty name 400
      res=await fetchWithCookies(`${origin}/api/offices/${alpha.id}`, {method:'PUT', body:{name:'   '}}, jar);
      assert.equal(res.status,400);
      // original still intact
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      all=await res.json();
      assert.ok(all.find(o=> o.name==='Alpha')); assert.ok(all.find(o=> o.name==='Beta'));
      // case-insensitive duplicate
      res=await fetchWithCookies(`${origin}/api/offices/${beta.id}`, {method:'PUT', body:{name:'alpha'}}, jar);
      assert.equal(res.status,409);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('A3 apiClient OfficeRepository contracts hit correct endpoints (no IDB fallback)', async ()=>{
    // static code check ensures no IDB shim
    const roots=['drievrsystem/offices.js','drievrsystem/services/officeRepository.js','drievrsystem/services/apiClient.js'];
    for(const p of roots){
      const fp=path.resolve(process.cwd().endsWith('driver-system')?process.cwd():path.join(process.cwd(),'driver-system'), p);
      let txt=''; try{ txt=fs.readFileSync(fp,'utf8'); }catch{ txt=fs.readFileSync(path.join(process.cwd(), p),'utf8'); }
      if(p==='drievrsystem/offices.js'){
        assert.ok(txt.includes('OfficeRepository.update'), 'offices.js uses OfficeRepository.update for rename');
        assert.ok(!txt.includes('tx.getAll') || txt.includes('receipt'), 'no tx.getAll receipt* shim leftover for rename path'); // general check
        assert.ok(txt.includes('apiUpdateOffice') || txt.includes('OfficeRepository'), 'uses sqlite-backed path');
        // must not mention IndexedDB fallback for offices rename
        // allow IndexedDB for other legacy but ensure updateOffice not branching on IDB
        const upd = txt.slice(txt.indexOf('updateOffice'));
        assert.ok(!upd.slice(0,2000).includes('indexedDB'), 'updateOffice should not fallback to IDB');
      }
      if(p==='drievrsystem/services/officeRepository.js'){
        assert.ok(txt.includes('apiUpdateOffice') && txt.includes('apiAddHamolaRow'), 'officeRepository exposes dedicated hamola endpoints');
        assert.ok(txt.includes('_normalizeHamolaRows'), 'normalizes hamolaRows');
        assert.ok(txt.includes('throw'), 'fails loud on malformed');
      }
      if(p==='drievrsystem/services/apiClient.js'){
        assert.ok(txt.includes('apiUpdateOffice') && txt.includes('/api/offices/'), 'apiClient calls /api/offices');
        assert.ok(txt.includes('/hamola'), 'apiClient has hamola routes');
        assert.ok(!txt.includes('indexedDB'), 'apiClient has no IDB fallback');
      }
    }
  });

  // B) Hamola normalization + CRUD
  it('B1 hamolaRows normalization null/empty/valid JSON/array and hamola CRUD preserves IDs/ordering', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'HOffice'}]}}, jar);
      assert.equal(res.status,201);
      let o=await res.json(); if(!Array.isArray(o)) o=[o]; o=o[0]; const oid=o.id;
      // initial hamolaRows should be null (server) => normalized to [] in repo logic, but API returns null
      // we test via API: GET should have null or empty string then after adds, JSON array string
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      let all=await res.json(); let ho=all.find(x=> x.id===oid);
      assert.ok(ho); assert.ok(ho.hamolaRows===null || ho.hamolaRows==='' || Array.isArray(ho.hamolaRows), 'initial hamolaRows is null/empty/array');
      // add first hamola
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'Cairo', destination_place:'Alex', item_type:'sand'}}, jar);
      assert.equal(res.status,200); let with1=await res.json(); let rows1=JSON.parse(with1.hamolaRows); assert.equal(rows1.length,1); assert.ok(rows1[0].id); assert.equal(rows1[0].loading_place,'Cairo');
      const firstId=rows1[0].id;
      // add second hamola different type same route -> allowed (different key due type)
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'Cairo', destination_place:'Alex', item_type:'gravel'}}, jar);
      assert.equal(res.status,200); let with2=await res.json(); let rows2=JSON.parse(with2.hamolaRows); assert.equal(rows2.length,2); assert.equal(rows2[0].id, firstId, 'ordering preserved IDs'); assert.equal(rows2[1].item_type,'gravel');
      const secondId=rows2[1].id;
      // read reload display: GET single
      res=await fetch(`${origin}/api/offices/${oid}`, {headers:{Cookie:jar.cookies}});
      assert.equal(res.status,200); const single=await res.json(); const sr=JSON.parse(single.hamolaRows); assert.equal(sr.length,2);
      // verify normalization variants by direct DB injection
      await stopServer(srv);
      const dbPath=path.join(dir,'karta.db');
      let db=new DatabaseSync(dbPath);
      // test variant: empty string => should be [] per server logic
      db.exec(`UPDATE offices SET hamolaRows='', updated_at=${Date.now()} WHERE id='${oid}'`);
      db.close();
      const srv2=await startServer(dir); const origin2=srv2._origin;
      // login again
      const login2=await fetch(`${origin2}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin2}, body: JSON.stringify({password:'testpw'})});
      const lj2=await login2.json(); const jar2={origin:origin2, cookies: login2.headers.get('set-cookie').match(/karta_sid=[^;]+/)[0], csrf: lj2.csrfToken};
      // add should work after empty string (not corrupt)
      res=await fetchWithCookies(`${origin2}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'Luxor', destination_place:'Aswan', item_type:null}}, jar2);
      assert.equal(res.status,200, 'hamola add after empty string should succeed, treating empty as []');
      let afterEmpty=await res.json(); let re=JSON.parse(afterEmpty.hamolaRows); assert.equal(re.length,1); assert.equal(re[0].loading_place,'Luxor');
      // test 'null' string variant
      await stopServer(srv2);
      db=new DatabaseSync(dbPath);
      db.exec(`UPDATE offices SET hamolaRows='null', updated_at=${Date.now()} WHERE id='${oid}'`);
      db.close();
      const srv3=await startServer(dir); const origin3=srv3._origin;
      const login3=await fetch(`${origin3}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin3}, body: JSON.stringify({password:'testpw'})});
      const lj3=await login3.json(); const jar3={origin:origin3, cookies: login3.headers.get('set-cookie').match(/karta_sid=[^;]+/)[0], csrf: lj3.csrfToken};
      res=await fetchWithCookies(`${origin3}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'Cairo', destination_place:'Alex', item_type:'sand'}}, jar3);
      assert.equal(res.status,200, 'hamola after \"null\" string should be []');
      afterEmpty=await res.json(); re=JSON.parse(afterEmpty.hamolaRows); assert.equal(re.length,1);
      await stopServer(srv3); srv._killed=true;
      return;
    }finally{ try{ await stopServer(srv); }catch{} fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('B2 hamola dedup case-insensitive no overwrite, validation 400, corrupt 500, delete/update 404', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'DedupOffice'}]}}, jar);
      let o=await res.json(); if(!Array.isArray(o)) o=[o]; o=o[0]; const oid=o.id;
      // add initial
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:' Cairo ', destination_place:' Alex ', item_type:' Sand '}}, jar);
      assert.equal(res.status,200);
      let cur=await res.json(); let rows=JSON.parse(cur.hamolaRows); assert.equal(rows.length,1);
      // duplicate same key different case/whitespace -> idempotent, no duplicate, no overwrite of original whitespace-trimmed values
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'cairo', destination_place:'alex', item_type:'sand'}}, jar);
      assert.equal(res.status,200); cur=await res.json(); rows=JSON.parse(cur.hamolaRows); assert.equal(rows.length,1, 'dedup should not create duplicate');
      assert.equal(rows[0].loading_place,'Cairo', 'original preserved not overwritten');
      // validation 400 missing fields
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'', destination_place:'Ax'}}, jar);
      assert.equal(res.status,400);
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'A', destination_place:''}}, jar);
      assert.equal(res.status,400);
      // update existing
      const rid=rows[0].id;
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola/${rid}`, {method:'PUT', body:{loading_place:'Giza', destination_place:'Alex'}}, jar);
      assert.equal(res.status,200); cur=await res.json(); rows=JSON.parse(cur.hamolaRows); assert.equal(rows[0].loading_place,'Giza');
      // update validation 400 empty
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola/${rid}`, {method:'PUT', body:{loading_place:''}}, jar);
      assert.equal(res.status,400);
      // delete
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola/${rid}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,200); cur=await res.json(); rows=JSON.parse(cur.hamolaRows); assert.equal(rows.length,0);
      // delete 404
      res=await fetchWithCookies(`${origin}/api/offices/${oid}/hamola/${rid}`, {method:'DELETE', body:{}}, jar);
      assert.equal(res.status,404);
      // corrupt 500: inject malformed JSON then hit any hamola endpoint
      await stopServer(srv);
      const dbPath=path.join(dir,'karta.db');
      let db=new DatabaseSync(dbPath);
      db.exec(`UPDATE offices SET hamolaRows='[[bad json', updated_at=${Date.now()} WHERE id='${oid}'`);
      db.close();
      const srv2=await startServer(dir); const origin2=srv2._origin;
      const login2=await fetch(`${origin2}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin2}, body: JSON.stringify({password:'testpw'})});
      const lj2=await login2.json(); const jar2={origin:origin2, cookies: login2.headers.get('set-cookie').match(/karta_sid=[^;]+/)[0], csrf: lj2.csrfToken};
      res=await fetchWithCookies(`${origin2}/api/offices/${oid}/hamola`, {method:'POST', body:{loading_place:'A', destination_place:'B'}}, jar2);
      assert.equal(res.status,500, 'corrupt hamolaRows should 500'); assert.equal((await res.json()).code,'corrupt');
      // repair for cleanup
      await stopServer(srv2); srv._killed=true;
      db=new DatabaseSync(dbPath); db.exec(`UPDATE offices SET hamolaRows='[]', updated_at=${Date.now()} WHERE id='${oid}'`); db.close();
    }finally{ try{ await stopServer(srv); }catch{} fs.rmSync(dir,{recursive:true,force:true}); }
  });

  // C) Receipt auto-sync
  it('C1 receipt create auto-learns hamola, no duplicates across rows, persists after reload', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'SyncOffice'}]}}, jar);
      let o=await res.json(); if(!Array.isArray(o)) o=[o]; o=o[0]; const oid=o.id;
      res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-SYNC'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'SYNC-1', owner_id: owner.id}}, jar);
      const veh=await res.json();
      const rid=crypto.randomUUID();
      // receipt with 2 rows same route+type (duplicate within receipt) + one different destination
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: rid, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:30, rows:[
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SyncOffice', loading:'Cairo', destination:'Alex', type:'sand', net:10, sarf:0},
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SyncOffice', loading:'cairo', destination:'alex', type:'SAND', net:10, sarf:0}, // duplicate case-insensitive
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SyncOffice', loading:'Cairo', destination:'Giza', type:'sand', net:10, sarf:0}
      ]}}, jar);
      assert.equal(res.status,201, 'receipt create should succeed');
      // verify office hamola has 2 entries (not 3)
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      let all=await res.json(); let so=all.find(x=> x.id===oid); assert.ok(so);
      let h=JSON.parse(so.hamolaRows); assert.equal(h.length,2, 'should have 2 distinct hamola keys (cairo|alex|sand and cairo|giza|sand)');
      const keys=new Set(h.map(r=> [r.loading_place.toLowerCase(), r.destination_place.toLowerCase(), (r.item_type||'').toLowerCase()].join('|')));
      assert.equal(keys.size,2);
      // second receipt same routes -> no duplicates
      const rid2=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: rid2, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:10, rows:[
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SyncOffice', loading:'Cairo', destination:'Alex', type:'sand', net:10}
      ]}}, jar);
      assert.equal(res.status,201);
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      all=await res.json(); so=all.find(x=> x.id===oid); h=JSON.parse(so.hamolaRows); assert.equal(h.length,2, 'second receipt same key should not duplicate');
      // persist after reload
      await stopServer(srv);
      const srv2=await startServer(dir); const origin2=srv2._origin;
      const login2=await fetch(`${origin2}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin2}, body: JSON.stringify({password:'testpw'})});
      const lj2=await login2.json(); const jar2={origin:origin2, cookies: login2.headers.get('set-cookie').match(/karta_sid=[^;]+/)[0], csrf: lj2.csrfToken};
      res=await fetch(`${origin2}/api/offices`, {headers:{Cookie:jar2.cookies}});
      all=await res.json(); so=all.find(x=> x.id===oid); h=JSON.parse(so.hamolaRows); assert.equal(h.length,2, 'hamola persists after reload');
      // hamola grouped by company: receipt with different office should not affect SyncOffice
      res=await fetchWithCookies(`${origin2}/api/offices`, {method:'POST', body:{rows:[{name:'OtherOffice'}]}}, jar2);
      let other=await res.json(); if(!Array.isArray(other)) other=[other]; other=other[0];
      const rid3=crypto.randomUUID();
      res=await fetchWithCookies(`${origin2}/api/receipts`, {method:'POST', body:{id: rid3, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:10, rows:[
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'OtherOffice', loading:'Cairo', destination:'Alex', type:'sand', net:10}
      ]}}, jar2);
      assert.equal(res.status,201);
      res=await fetch(`${origin2}/api/offices`, {headers:{Cookie:jar2.cookies}});
      all=await res.json(); const sAfter=all.find(x=> x.id===oid); h=JSON.parse(sAfter.hamolaRows); assert.equal(h.length,2, 'other office receipt should not affect SyncOffice');
      const otherAfter=all.find(x=> x.id===other.id); const oh=JSON.parse(otherAfter.hamolaRows); assert.equal(oh.length,1); assert.equal(oh[0].loading_place,'Cairo');
      await stopServer(srv2); srv._killed=true;
    }finally{ try{ await stopServer(srv); }catch{} fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('C2 receipt edit auto-sync learns new hamola atomically, rollback on failure', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'EditSyncOffice'}]}}, jar);
      let o=await res.json(); if(!Array.isArray(o)) o=[o]; o=o[0]; const oid=o.id;
      res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-ESYNC'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'ESYNC-1', owner_id: owner.id}}, jar);
      const veh=await res.json();
      const rid=crypto.randomUUID(); const rowId1=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: rid, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:10, rows:[{row_id: rowId1, vehicle_id: veh.id, office:'EditSyncOffice', loading:'Cairo', destination:'Alex', type:'sand', net:10}] }}, jar);
      assert.equal(res.status,201);
      // hamola now has 1
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      let all=await res.json(); let eo=all.find(x=> x.id===oid); let h=JSON.parse(eo.hamolaRows); assert.equal(h.length,1);
      // edit receipt: add new row with new destination -> hamola should learn
      const rowId2=crypto.randomUUID();
      // fetch existing rows to include in PUT (PUT expects full incoming rows)
      res=await fetch(`${origin}/api/receipts/${rid}`, {headers:{Cookie:jar.cookies}});
      assert.equal(res.status,200); let detail=await res.json(); let existingRows=detail.rows;
      // Build PUT payload: need to preserve existingRow data including office/loading/destination etc? Provide minimal but include required fields vehicle_id etc.
      const newRows=[
        {row_id: rowId1, vehicle_id: veh.id, office:'EditSyncOffice', loading:'Cairo', destination:'Alex', type:'sand', net:10, sarf:0, driver_price:0, advance:0, payment_status:'unpaid'},
        {row_id: rowId2, vehicle_id: veh.id, office:'EditSyncOffice', loading:'Cairo', destination:'Minya', type:'sand', net:15, sarf:0, driver_price:0, advance:0, payment_status:'unpaid'}
      ];
      res=await fetchWithCookies(`${origin}/api/receipts/${rid}`, {method:'PUT', body:{receipt:{ receipt_date: detail.receipt.receipt_date }, rows: newRows }}, jar);
      assert.equal(res.status,200, 'edit should succeed '+await res.text().catch(()=>'')); // need to handle double read?
      // verify hamola now 2
      // re-fetch offices (if previous consumed body, we already have status check; now fetch again)
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      all=await res.json(); eo=all.find(x=> x.id===oid); h=JSON.parse(eo.hamolaRows); assert.equal(h.length,2, 'edit should have learned new hamola');
      // rollback test: try to add receipt with unknown office -> should fail and not add hamola
      const ridBad=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: ridBad, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:5, rows:[{row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'NoSuchOffice', loading:'Foo', destination:'Bar', type:'x', net:5}] }}, jar);
      assert.equal(res.status,400, 'unknown office should 400');
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      all=await res.json(); eo=all.find(x=> x.id===oid); h=JSON.parse(eo.hamolaRows); assert.equal(h.length,2, 'failed receipt should not have added hamola');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('C3 receipt sync handles missing office (skip) and empty loading/destination (skip) without error', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'SkipOffice'}]}}, jar);
      let o=await res.json(); if(!Array.isArray(o)) o=[o]; o=o[0]; const oid=o.id;
      res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-SKIP'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'SKIP-1', owner_id: owner.id}}, jar);
      const veh=await res.json();
      const rid=crypto.randomUUID();
      // row without office and row with empty loading
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{id: rid, client_id: owner.id, client_type:'owner', client_name: owner.name||'x', receipt_date: new Date().toISOString(), total:10, rows:[
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, loading:'', destination:'Alex', type:'sand', net:5}, // no office, empty loading => skip hamola
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SkipOffice', loading:'', destination:'Alex', type:'sand', net:5}, // empty loading => skip
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SkipOffice', loading:'Cairo', destination:'', type:'sand', net:5}, // empty destination => skip
        {row_id:crypto.randomUUID(), vehicle_id: veh.id, office:'SkipOffice', loading:'Cairo', destination:'Alex', type:'sand', net:5} // valid
      ]}}, jar);
      // Note: first row has no office => server will skip hamola for it but still create ledger without company charge (allowed: ledger company charge only if office present). Should succeed.
      assert.equal(res.status,201, 'receipt with skipped hamola rows should still create');
      res=await fetch(`${origin}/api/offices`, {headers:{Cookie:jar.cookies}});
      let all=await res.json(); let so=all.find(x=> x.id===oid);
      let h=JSON.parse(so.hamolaRows); assert.equal(h.length,1, 'only 1 valid hamola should be learned'); assert.equal(h[0].loading_place,'Cairo');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
