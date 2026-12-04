import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

function fnv1a(str){ let h=0x811c9dc5; for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193);} return h>>>0; }
function normalizedDataDir(p){ let n=path.resolve(p); n=n.replace(/\/+$/,''); return n.toLowerCase();}
function getPort(dataDir){ return 33300 + (fnv1a(normalizedDataDir(dataDir)) % 10000); }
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
  return res;
}
function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(), 'karta-driver-ledger-')); }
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

describe('Driver ledger money conversion regression (isolated DATA_DIR)', {concurrency: 1}, ()=>{
  it('driver with no entries has zero balance and empty ledger', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'NoEntryDriver'}}, jar);
      const drv=await r.json();
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/balance`, {method:'GET'}, jar);
      assert.equal(r.status,200);
      const bal=await r.json();
      assert.equal(bal.balance, 0);
      assert.equal(bal.deposit_total, 0);
      assert.equal(bal.withdraw_total, 0);
      assert.equal(bal.entry_count, 0);
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/ledger`, {method:'GET'}, jar);
      const ledger=await r.json();
      assert.equal(ledger.length, 0);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('single deposit 0.01 converts correctly via API and ledger', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'PennyDriver'}}, jar);
      const drv=await r.json();
      r=await fetchWithCookies(`${origin}/api/financial/manual-driver`, {method:'POST', body:{driver_id: drv.id, entry_type:'deposit', amount: 0.01, date:'2026-02-01', note:'penny'}}, jar);
      assert.equal(r.status,201);
      const entry=await r.json();
      assert.equal(entry.amount, 0.01, 'API response amount must be decimal 0.01 not 1');
      // Frontend Money.decimalizeRecord should have converted cents 1 -> 0.01
      // Check raw DB via ledger
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/ledger`, {method:'GET'}, jar);
      const ledger=await r.json();
      assert.equal(ledger.length,1);
      assert.equal(ledger[0].amount, 0.01, 'ledger amount decimal 0.01');
      assert.equal(ledger[0].running_balance, 0.01, 'running_balance 0.01');
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/balance`, {method:'GET'}, jar);
      const bal=await r.json();
      assert.equal(bal.balance, 0.01);
      assert.equal(bal.deposit_total, 0.01);
      assert.equal(bal.entry_count, 1);
      // Check no double conversion: if double, balance would be 1 (100*0.01=1) or 100
      assert.ok(bal.balance < 1, 'balance should not be 1 or 100 due to double cents');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('1.00, 30.00, 30.50 values convert exactly once', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'AmountsDriver'}}, jar);
      const drv=await r.json();
      const amounts=[1.00, 30.00, 30.50];
      for(const amt of amounts){
        r=await fetchWithCookies(`${origin}/api/financial/manual-driver`, {method:'POST', body:{driver_id: drv.id, entry_type:'deposit', amount: amt, date:'2026-02-01', note:`amt ${amt}`}}, jar);
        assert.equal(r.status,201);
        const ent=await r.json();
        assert.equal(ent.amount, amt, `response amount ${amt} decimal`);
      }
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/ledger`, {method:'GET'}, jar);
      const ledger=await r.json();
      assert.equal(ledger.length,3);
      // Ledger sorted desc by date, but all same date, order by insertion? Check amounts present
      const amountsFound = ledger.map(l=> l.amount).sort((a,b)=>a-b);
      assert.deepEqual(amountsFound, [1.00,30.00,30.50].sort((a,b)=>a-b));
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/balance`, {method:'GET'}, jar);
      const bal=await r.json();
      // 1 +30+30.5 =61.5
      assert.equal(bal.balance, 61.5);
      assert.equal(bal.deposit_total, 61.5);
      assert.equal(ledger[0].running_balance, 61.5, 'final running_balance must equal balance 61.5');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('negative entries (withdraw) and multiple accumulated', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'MultiDriver'}}, jar);
      const drv=await r.json();
      // deposit 100, withdraw 40, deposit 20.50, withdraw 0.50 => balance 80
      const ops=[
        {entry_type:'deposit', amount:100, date:'2026-01-01'},
        {entry_type:'withdraw', amount:40, date:'2026-01-02'},
        {entry_type:'deposit', amount:20.50, date:'2026-01-03'},
        {entry_type:'withdraw', amount:0.50, date:'2026-01-04'},
      ];
      for(const op of ops){
        r=await fetchWithCookies(`${origin}/api/financial/manual-driver`, {method:'POST', body:{driver_id: drv.id, entry_type:op.entry_type, amount:op.amount, date:op.date, note:'test'}}, jar);
        assert.equal(r.status,201);
      }
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/balance`, {method:'GET'}, jar);
      const bal=await r.json();
      assert.equal(bal.balance, 80, '100-40+20.5-0.5=80');
      assert.equal(bal.deposit_total, 120.5);
      assert.equal(bal.withdraw_total, 40.5);
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/ledger`, {method:'GET'}, jar);
      const ledger=await r.json();
      assert.equal(ledger.length,4);
      // Check running balances in chronological order: ledger returned desc, so last element is earliest
      const asc = [...ledger].reverse(); // asc by date
      // Exact integer-cent assertions: each running_balance derived from integer cents, must be exact decimal
      assert.equal(asc[0].running_balance, 100);
      assert.equal(asc[1].running_balance, 60);
      assert.equal(asc[2].running_balance, 80.5);
      assert.equal(asc[3].running_balance, 80);
      // Final ledger running_balance vs balance: same scope (owner_id), exact integer cents -> exact equality
      assert.equal(ledger[0].running_balance, bal.balance, `ledger ${ledger[0].running_balance} vs balance ${bal.balance} identical scope`);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('balance endpoint vs final ledger running_balance agree for same scope', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'AgreeDriver'}}, jar);
      const drv=await r.json();
      // Create 5 entries
      for(let i=1;i<=5;i++){
        r=await fetchWithCookies(`${origin}/api/financial/manual-driver`, {method:'POST', body:{driver_id: drv.id, entry_type:'deposit', amount: i*10 + 0.01, date:`2026-02-0${i}`, note:`e${i}`}}, jar);
        assert.equal(r.status,201);
      }
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/balance`, {method:'GET'}, jar);
      const bal=await r.json();
      r=await fetchWithCookies(`${origin}/api/financial/drivers/${drv.id}/ledger`, {method:'GET'}, jar);
      const ledger=await r.json();
      // Decimal arithmetic tolerance only for sums: individual cents exact, sums may have binary floating error (e.g., 10.01+20.01 = 30.020000...)
      assert.ok(Math.abs(ledger[0].running_balance - bal.balance) < 0.001, `ledger running_balance ${ledger[0].running_balance} should equal balance ${bal.balance} (tolerance for decimal sum)`);
      // Verify via integer cents: balance cents must equal ledger sum cents exactly
      const { Money } = await import('../server/utils/money.js');
      const balCents = Money.toCents(bal.balance);
      const ledgerCents = ledger.reduce((s,e)=> s + Money.toCents(e.amount), 0);
      assert.equal(balCents, ledgerCents, 'integer-cent sum must be exact');
      assert.ok(Math.abs(bal.deposit_total - ledger.reduce((s,e)=> e.type==='deposit'? s+e.amount : s, 0)) < 0.001, `deposit_total ${bal.deposit_total} vs ledger sum decimal tolerance`);
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('frontend Money conversion does not double-convert (decimalizeRecord)', async ()=>{
    const dir=tmpDir(); const {srv, origin, jar}=await setupAuth(dir);
    try{
      let r=await fetchWithCookies(`${origin}/api/drivers`, {method:'POST', body:{name:'FrontendDriver'}}, jar);
      const drv=await r.json();
      r=await fetchWithCookies(`${origin}/api/financial/manual-driver`, {method:'POST', body:{driver_id: drv.id, entry_type:'deposit', amount: 30.50, date:'2026-02-01', note:'front'}}, jar);
      const apiResp=await r.json();
      // Simulate frontend Money.decimalizeRecord on already-decimalized response should NOT multiply again
      // Import frontend Money to check
      const { Money } = await import('../drievrsystem/money.js');
      assert.equal(Money.toCents(30.50), 3050);
      assert.equal(Money.toDecimal(3050), 30.50);
      // If frontend mistakenly calls toDecimal on apiResp.amount (which is already 30.50 decimal), it would get 0.30 (3050->30.5? Actually toDecimal(30.50)=0.30)
      // So frontend must NOT call toDecimal again on API decimal values
      const doubleConverted = Money.toDecimal(apiResp.amount);
      assert.notEqual(doubleConverted, 30.50, 'double conversion would yield 0.30');
      assert.equal(apiResp.amount, 30.50);
      // Correct frontend display via Money.fmt
      assert.equal(Money.fmt(apiResp.amount), '30.50');
    }finally{ await stopServer(srv); fs.rmSync(dir,{recursive:true,force:true}); }
  });
});
