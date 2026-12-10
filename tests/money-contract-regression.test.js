import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h>>>0; }
function normalizedDataDir(p){ return path.resolve(p).replace(/\//g,'\\').replace(/\\+$/,'').toLowerCase(); }
function getPort(dataDir){ return 33100 + (fnv1a(normalizedDataDir(dataDir)) % 10000); }

async function startServer(dataDir){
  const port=getPort(dataDir);
  const origin=`http://127.0.0.1:${port}`;
  const cwd = process.cwd().endsWith('driver-system') ? process.cwd() : path.resolve(process.cwd(), 'driver-system');
  const child=spawn(process.execPath, ['server/index.js'], { env:{...process.env, DATA_DIR: dataDir, PORT: String(port)}, cwd, stdio:['ignore','pipe','pipe'] });
  child._origin=origin; child._port=port;
  await new Promise((resolve, reject)=>{
    const timeout=setTimeout(()=> reject(new Error('server start timeout '+origin)), 8000);
    let out='';
    const onData=(d)=>{ out+=String(d); if(out.includes('Karta server listening') || out.includes(origin)){ clearTimeout(timeout); setTimeout(resolve, 300); } };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('error', (e)=>{ clearTimeout(timeout); reject(e); });
    child.on('exit', (code)=>{ if(code!==0 && code!==null){ clearTimeout(timeout); reject(new Error('server exit '+code+' out='+out)); }});
  });
  for(let i=0;i<20;i++){ try{ const r=await fetch(`${origin}/api/health`); if(r.ok) break; }catch{} await new Promise(r=> setTimeout(r, 100)); }
  return child;
}
function stopServer(child){
  return new Promise(res=>{
    if(!child || child.killed) return res();
    child.kill('SIGTERM');
    const t=setTimeout(()=>{ try{ child.kill('SIGKILL'); }catch{}; res(); }, 2000);
    child.on('exit', ()=>{ clearTimeout(t); res(); });
  });
}
async function fetchWithCookies(url, opts={}, jar){
  opts.headers = opts.headers || {};
  if(jar && jar.cookies) opts.headers['Cookie']=jar.cookies;
  if(jar && jar.csrf) opts.headers['X-CSRF-Token']=jar.csrf;
  if(opts.method && opts.method!=='GET' && opts.method!=='HEAD') opts.headers['Origin']=jar ? jar.origin : 'http://127.0.0.1:0';
  if(opts.body && typeof opts.body==='object' && !(opts.body instanceof String)){
    if(!opts.headers['Content-Type']) opts.headers['Content-Type']='application/json';
    opts.body=JSON.stringify(opts.body);
  }
  const res=await fetch(url, opts);
  const sc=res.headers.get('set-cookie');
  if(sc && jar){ const m=sc.match(/karta_sid=([^;]+)/); if(m) jar.cookies=`karta_sid=${m[1]}`; }
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(), 'karta-regr-')); }

async function authJar(origin){
  await fetch(`${origin}/api/auth/setup`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'testpass123'})});
  const login=await fetch(`${origin}/api/auth/login`, {method:'POST', headers:{'Content-Type':'application/json','Origin':origin}, body: JSON.stringify({password:'testpass123'})});
  assert.equal(login.status, 200);
  const lj=await login.json();
  const sc=login.headers.get('set-cookie');
  return {origin, cookies: sc.match(/karta_sid=[^;]+/)[0], csrf: lj.csrfToken};
}

describe('Money contract regression (API/UI integration)', ()=>{

  it('1 POST receipt 1500.50 → GET returns 1500.50 not 15.00 (no double conversion)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      // create owner+vehicle
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-150050'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'EGP-1500', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      // Need office for company charge
      res=await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeEGP'}]}}, jar);
      assert.equal(res.status, 201);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', client_name: owner.name,
        receipt_date: new Date().toISOString(), total: 1500.50,
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price: 1500.50, advance:0, net:1500.50, sarf:0, officeAmount:0, discount:0, add:0, office:'OfficeEGP', loading:'Cairo', destination:'Alex', vehicle_plate: vehicle.plate, payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201, 'receipt create 201');
      const created=await res.json();
      // Server should have stored 150050 cents but response is EGP
      assert.equal(created.receipt.total, 1500.50, 'POST response total EGP 1500.50 not 15');
      assert.equal(created.rows[0].driver_price, 1500.50);
      assert.equal(created.rows[0].net, 1500.50);
      // GET receipt
      res=await fetch(`${origin}/api/receipts/${receiptId}`, {headers:{Cookie:jar.cookies}});
      assert.equal(res.status, 200);
      const got=await res.json();
      assert.equal(got.receipt.total, 1500.50, 'GET total EGP not 15.00');
      assert.equal(got.rows[0].driver_price, 1500.50);
      assert.equal(got.rows[0].net, 1500.50);
      // Verify DB is cents via direct sqlite (server backup export shows cents)
      const exp=await fetch(`${origin}/api/backup/export`, {headers:{Cookie:jar.cookies}});
      const backup=await exp.json();
      const rowVal=backup.stores.receipt_rows.find(e=> e.key===rowId).value;
      assert.equal(rowVal.driver_price, 150050, 'DB stores cents 150050');
      assert.equal(rowVal.net, 150050);
      const recVal=backup.stores.receipts.find(e=> e.key===receiptId).value;
      assert.equal(recVal.total, 150050, 'receipt total stored cents');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('2 POST 1500.555 → stored 150056 → GET returns 1500.56 (rounding)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-RND'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'RND-1', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeRnd'}]}}, jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', receipt_date: new Date().toISOString(), total: 1500.555,
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price: 1500.555, advance:0, net:1500.555, sarf:0, officeAmount:0, discount:0, add:0, office:'OfficeRnd', loading:'A', destination:'B', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201);
      const created=await res.json();
      // 1500.555 rounds to 1500.56 EGP
      assert.equal(created.rows[0].driver_price, 1500.56);
      assert.equal(created.rows[0].net, 1500.56);
      assert.equal(created.receipt.total, 1500.56);
      const exp=await fetch(`${origin}/api/backup/export`, {headers:{Cookie:jar.cookies}});
      const backup=await exp.json();
      const rowVal=backup.stores.receipt_rows.find(e=> e.key===rowId).value;
      assert.equal(rowVal.driver_price, 150056);
      assert.equal(rowVal.net, 150056);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('3 all-receipts total displays as EGP not cents/100', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-ALL'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'ALL-1', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeAll'}]}}, jar);
      const receiptId=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', receipt_date: new Date().toISOString(), total: 2500.75,
        rows:[{row_id: crypto.randomUUID(), vehicle_id: vehicle.id, driver_price:2500.75, net:2500.75, advance:0, sarf:0, officeAmount:0, discount:0, add:0, office:'OfficeAll', loading:'X', destination:'Y', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201);
      // GET /api/receipts returns array of receipts (for allReceipts page)
      res=await fetch(`${origin}/api/receipts`, {headers:{Cookie:jar.cookies}});
      const all=await res.json();
      const rec=all.find(r=> r.id===receiptId);
      assert.ok(rec, 'receipt in list');
      assert.equal(rec.total, 2500.75, 'all receipts total EGP not 25.00');
      assert.notEqual(rec.total, 25.0075, 'must not be double-converted to 25');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('4 receipt_rows retrieved via GET /:id/rows and DBProvider findByFields', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-ROWS'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'ROW-1', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeRows'}]}}, jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', receipt_date: new Date().toISOString(),
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price:100, net:100, advance:10, sarf:5, officeAmount:20, discount:2, add:3, office:'OfficeRows', loading:'L', destination:'D', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201);
      // Direct rows endpoint
      res=await fetch(`${origin}/api/receipts/${receiptId}/rows`, {headers:{Cookie:jar.cookies}});
      assert.equal(res.status, 200);
      const rows=await res.json();
      assert.equal(rows.length, 1, 'rows endpoint returns 1 row');
      assert.equal(rows[0].row_id, rowId);
      assert.equal(rows[0].driver_price, 100, 'row money EGP 100 not 1.00');
      assert.equal(rows[0].net, 100);
      assert.equal(rows[0].advance, 10);
      assert.equal(rows[0].sarf, 5);
      // Full receipt detail includes rows
      res=await fetch(`${origin}/api/receipts/${receiptId}`, {headers:{Cookie:jar.cookies}});
      const detail=await res.json();
      assert.equal(detail.rows.length, 1);
      assert.equal(detail.rows[0].officeAmount, 20);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('5 editing receipt preserves monetary values (no drift)', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-EDIT'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'EDIT-1', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeEdit'}]}}, jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', receipt_date: new Date().toISOString(), total:100,
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price:100, net:100, advance:5, sarf:5, officeAmount:10, discount:1, add:2, office:'OfficeEdit', loading:'L', destination:'D', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201);
      // Edit: PUT with same values but trigger row re-conversion
      res=await fetchWithCookies(`${origin}/api/receipts/${receiptId}`, {method:'PUT', body:{
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price:100, net:100, advance:5, sarf:5, officeAmount:10, discount:1, add:2, office:'OfficeEdit', loading:'L', destination:'D', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 200);
      const updated=await res.json();
      assert.equal(updated.rows[0].driver_price, 100, 'edit preserved 100 not 1');
      assert.equal(updated.rows[0].net, 100);
      // GET again
      res=await fetch(`${origin}/api/receipts/${receiptId}`, {headers:{Cookie:jar.cookies}});
      const got=await res.json();
      assert.equal(got.rows[0].driver_price, 100);
      assert.equal(got.receipt.total, 100);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6 no double conversion: GET EGP not re-converted to cents on next POST', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      let res=await fetchWithCookies(`${origin}/api/vehicleOwners`, {method:'POST', body:{vehicle_number:'V-DBL'}}, jar);
      const owner=await res.json();
      res=await fetchWithCookies(`${origin}/api/vehicles`, {method:'POST', body:{plate:'DBL-1', owner_id: owner.id}}, jar);
      const vehicle=await res.json();
      await fetchWithCookies(`${origin}/api/offices`, {method:'POST', body:{rows:[{name:'OfficeDbl'}]}}, jar);
      const receiptId=crypto.randomUUID(); const rowId=crypto.randomUUID();
      // Create
      res=await fetchWithCookies(`${origin}/api/receipts`, {method:'POST', body:{
        id: receiptId, client_id: owner.id, client_type:'owner', receipt_date: new Date().toISOString(), total:1500.50,
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price:1500.50, net:1500.50, advance:0, sarf:0, officeAmount:0, discount:0, add:0, office:'OfficeDbl', loading:'L', destination:'D', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 201);
      // Simulate frontend bug: fetching EGP 1500.50 and accidentally treating as cents then sending 150050 as EGP
      // Our server must reject or correctly handle: if client sends 150050 (cents mistaken as EGP), it would store 15005000 (150050*100) — but our API expects EGP, so we verify normal flow does not double
      // Correct re-POST after edit using GET values (EGP) must preserve
      res=await fetch(`${origin}/api/receipts/${receiptId}`, {headers:{Cookie:jar.cookies}});
      const detail=await res.json();
      const egpValue=detail.rows[0].driver_price; // should be 1500.50
      assert.equal(egpValue, 1500.50, 'GET returns EGP 1500.50');
      // Re-save same receipt via PUT using that EGP value
      res=await fetchWithCookies(`${origin}/api/receipts/${receiptId}`, {method:'PUT', body:{
        rows:[{row_id: rowId, vehicle_id: vehicle.id, driver_price: egpValue, net: egpValue, advance:0, sarf:0, officeAmount:0, discount:0, add:0, office:'OfficeDbl', loading:'L', destination:'D', payment_status:'unpaid'}]
      }}, jar);
      assert.equal(res.status, 200);
      const updated=await res.json();
      assert.equal(updated.rows[0].driver_price, 1500.50, 'no double conversion on re-save');
      // Verify DB still 150050 cents
      const exp=await fetch(`${origin}/api/backup/export`, {headers:{Cookie:jar.cookies}});
      const backup=await exp.json();
      const rowVal=backup.stores.receipt_rows.find(e=> e.key===rowId).value;
      assert.equal(rowVal.driver_price, 150050, 'DB still 150050 after re-save, not 15005000');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7 backup rejects float money, preserves integer cents', async ()=>{
    const dir=tmpDir(); const srv=await startServer(dir);
    try{
      const origin=srv._origin; const jar=await authJar(origin);
      const exp=await fetch(`${origin}/api/backup/export`, {headers:{Cookie:jar.cookies}});
      const backup=await exp.json();
      assert.equal(backup._meta.monetaryUnit, 'EGP-cents');
      // Try to inject float into backup
      const bad=JSON.parse(JSON.stringify(backup));
      const fakeId=crypto.randomUUID();
      bad.stores.receipts.push({key:fakeId, value:{id:fakeId, client_id:'x', client_type:'owner', receipt_date:new Date().toISOString(), total:1500.50, created_at:Date.now(), updated_at:Date.now(), deleted_at:null}});
      bad._meta.recordCounts.receipts +=1;
      delete bad._meta.tableHashes;
      let res=await fetchWithCookies(`${origin}/api/backup/restore`, {method:'POST', body:{backup:bad}}, jar);
      assert.equal(res.status, 400, 'backup with float total must be rejected');
      const j=await res.json();
      assert.ok(j.message.includes('integer cents') || j.message.includes('integer'), 'error mentions integer cents');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

});
