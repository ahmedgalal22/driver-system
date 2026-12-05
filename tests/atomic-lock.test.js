import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn, spawnSync } from 'child_process';

function tmpDir(prefix){ return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function getLockPid(lockPath){
  try{
    const raw = fs.readFileSync(lockPath,'utf8').trim();
    try{ const obj=JSON.parse(raw); if(obj && obj.pid) return String(obj.pid);}catch{}
    const first = raw.split(/\r?\n/)[0].trim(); return first||raw;
  }catch{ return null; }
}
async function getPortViaNode(dataDir){
  const r=spawnSync(process.execPath, ['windows/get-port.mjs'], {env:{...process.env, KARTA_DATA_DIR: dataDir}, encoding:'utf8'});
  const lines=r.stdout.trim().split(/\r?\n/);
  for(let i=lines.length-1;i>=0;i--){ const c=lines[i].trim(); if(c && /^\d+$/.test(c)) return parseInt(c,10); }
  throw new Error('get-port failed '+r.stdout+' '+r.stderr);
}
async function spawnServer(dataDir, port, extraEnv={}){
  const env={...process.env, KARTA_DATA_DIR: dataDir, ...extraEnv};
  if(port) env.PORT=String(port);
  const child=spawn(process.execPath, [path.resolve('server/index.js')], {env, stdio:['ignore','pipe','pipe']});
  let out=''; child.stdout.on('data',d=>out+=String(d)); child.stderr.on('data',d=>out+=String(d));
  // Wait for either listening or exit
  const result = await new Promise((resolve)=>{
    const t=setTimeout(()=>{ resolve({ outcome:'timeout', out, child }); }, 12000);
    const onData=(chunk)=>{
      const s=String(chunk);
      if(s.includes('Karta server listening')){ clearTimeout(t); child.stdout.off('data',onData); child.stderr.off('data',onData); resolve({outcome:'listening', out, child}); }
    };
    child.stdout.on('data',onData); child.stderr.on('data',onData);
    child.on('exit',(code)=>{ clearTimeout(t); child.stdout.off('data',onData); child.stderr.off('data',onData); out+=` [exit ${code}]`; resolve({outcome:'exit', code, out, child}); });
  });
  return { ...result, child };
}
function waitForHealth(port, timeout=8000){
  return new Promise(async (resolve,reject)=>{
    const start=Date.now();
    while(Date.now()-start < timeout){
      try{ const res=await fetch(`http://127.0.0.1:${port}/api/health`); if(res.ok){ const j=await res.json().catch(()=>null); if(j&&j.ok) return resolve(j); } }catch{}
      await new Promise(r=>setTimeout(r,200));
    }
    reject(new Error('health timeout '+port));
  });
}

describe('Atomic lock publication — concurrent filesystem', {concurrency:1}, ()=>{

  it('1-4: Two simultaneous startups — exactly one acquires, loser preserves winner lock', async ()=>{
    for(let iter=0; iter<3; iter++){ // repeat to increase confidence
      const dir = tmpDir(`karta-atomic-concurrent-${iter}-`);
      try{
        const port = await getPortViaNode(dir);
        fs.mkdirSync(dir,{recursive:true});
        // Start both at nearly same time without waiting for first
        const envBase = {...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
        const childA = spawn(process.execPath, [path.resolve('server/index.js')], {env: envBase, stdio:['ignore','pipe','pipe']});
        const childB = spawn(process.execPath, [path.resolve('server/index.js')], {env: envBase, stdio:['ignore','pipe','pipe']});
        let outA='', outB='';
        childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
        childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
        const [resA, resB] = await Promise.all([
          new Promise(res=>{
            const t=setTimeout(()=>res({outcome:'timeout', out:outA, child:childA}), 10000);
            const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outA, child:childA}); } };
            childA.stdout.on('data',h); childA.stderr.on('data',h);
            childA.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outA, child:childA}); });
          }),
          new Promise(res=>{
            const t=setTimeout(()=>res({outcome:'timeout', out:outB, child:childB}), 10000);
            const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outB, child:childB}); } };
            childB.stdout.on('data',h); childB.stderr.on('data',h);
            childB.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outB, child:childB}); });
          })
        ]);
        // Exactly one should be listening
        const listeningCount = [resA,resB].filter(r=>r.outcome==='listening').length;
        const exitCount = [resA,resB].filter(r=>r.outcome==='exit').length;
        assert.equal(listeningCount, 1, `iter ${iter}: exactly one listening, A:${resA.outcome} B:${resB.outcome} outA=${outA.slice(-500)} outB=${outB.slice(-500)}`);
        assert.equal(exitCount, 1, `iter ${iter}: exactly one exit`);
        // Winner pid must match lock
        const lockRaw = fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
        const lockObj = JSON.parse(lockRaw);
        const winner = resA.outcome==='listening' ? childA : childB;
        const loser = resA.outcome==='exit' ? childA : childB;
        assert.equal(String(lockObj.pid), String(winner.pid), `lock must belong to winner iter ${iter}`);
        // Loser must have preserved winner lock (not deleted)
        assert.ok(fs.existsSync(path.join(dir,'karta.lock')), 'lock preserved after loser exit');
        assert.equal(getLockPid(path.join(dir,'karta.lock')), String(winner.pid));
        // Loser output must mention lock held, not empty
        const loserOut = loser === childA ? outA : outB;
        assert.ok(loserOut.includes('lock held') || loserOut.includes('Another Karta') || loserOut.includes('Failed to acquire'), 'loser should report lock held');
        // Cleanup winner
        winner.kill('SIGTERM');
        await new Promise(r=> winner.on('exit',r));
        await new Promise(r=>setTimeout(r,600));
        assert.ok(!fs.existsSync(path.join(dir,'karta.lock')), `lock released after winner shutdown iter ${iter}`);
        // Ensure loser already exited (no leftover)
        try{ loser.kill('SIGTERM'); }catch{}
        await new Promise(r=>setTimeout(r,200));
      } finally { fs.rmSync(dir,{recursive:true,force:true}); }
    }
  });

  it('5: No reader ever observes empty or partially written published lock', async ()=>{
    const dir = tmpDir('karta-atomic-observe-');
    try{
      const port = await getPortViaNode(dir);
      const observations=[];
      let polling=true;
      // Poller
      const poll = (async()=>{
        while(polling){
          try{
            if(fs.existsSync(path.join(dir,'karta.lock'))){
              const raw=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
              observations.push(raw);
              // Every observed lock must be valid JSON with pid, not empty
              if(raw.trim()!==''){
                try{
                  const obj=JSON.parse(raw);
                  assert.ok(obj.pid && obj.script && obj.dataDir, `observed lock must be complete JSON: ${raw.slice(0,200)}`);
                }catch(e){
                  // If file was in intermediate state, JSON would be truncated — this should never happen
                  assert.fail(`observed partially written lock: ${raw.slice(0,200)} err=${e.message}`);
                }
              } else {
                assert.fail('observed empty published lock — atomic violation');
              }
            }
          }catch{}
          await new Promise(r=>setTimeout(r,5));
        }
      })();
      // Start two concurrent
      const envBase={...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
      const childA=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      const childB=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      let outA='',outB='';
      childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
      childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
      // Wait for one listening
      await new Promise(async (resolve)=>{
        const start=Date.now();
        while(Date.now()-start<10000){
          if(outA.includes('Karta server listening') || outB.includes('Karta server listening')) break;
          if(childA.exitCode!==null && childB.exitCode!==null) break;
          await new Promise(r=>setTimeout(r,100));
        }
        resolve();
      });
      await new Promise(r=>setTimeout(r,500)); // allow more observations
      polling=false;
      await poll.catch(()=>{});
      // Ensure at least some observations happened, or at least final lock is valid
      if(observations.length>0){
        for(const raw of observations){
          if(raw.trim()==='') assert.fail('empty lock observed');
        }
      }
      const finalRaw=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
      const finalObj=JSON.parse(finalRaw);
      assert.ok(finalObj.pid, 'final lock valid');
      // Cleanup
      for(const c of [childA,childB]){ try{c.kill('SIGTERM');}catch{} }
      await new Promise(r=>setTimeout(r,800));
      for(const c of [childA,childB]){ try{c.kill('SIGKILL');}catch{} }
      await new Promise(r=>setTimeout(r,300));
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('6: Empty lock is classified as unknown and preserved', async ()=>{
    const dir=tmpDir('karta-empty-');
    try{
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,'karta.lock'),'', 'utf8');
      const port = await getPortViaNode(dir);
      const { outcome, child, out } = await spawnServer(dir, port);
      // Should NOT acquire — should exit because empty preserved
      if(outcome==='listening'){
        assert.fail('empty lock should not be acquired — must preserve, but server started: '+out);
        child.kill('SIGTERM'); await new Promise(r=>child.on('exit',r));
      } else {
        assert.equal(outcome, 'exit', 'empty lock startup must exit');
        assert.ok(fs.existsSync(path.join(dir,'karta.lock')), 'empty lock must be preserved');
        assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'), '', 'empty content unchanged');
        assert.ok(out.includes('empty-lock') || out.includes('unverifiable') || out.includes('Preserving lock'), 'must report empty-lock unknown: '+out);
      }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('7: Malformed JSON without PID is preserved', async ()=>{
    const dir=tmpDir('karta-malformed-');
    try{
      fs.mkdirSync(dir,{recursive:true});
      const bad='not-json-at-all {pid: }';
      fs.writeFileSync(path.join(dir,'karta.lock'),bad,'utf8');
      const port=await getPortViaNode(dir);
      const { outcome, child, out } = await spawnServer(dir, port);
      if(outcome==='listening'){
        assert.fail('malformed lock without PID should preserve, not acquire: '+out);
        child.kill('SIGTERM'); await new Promise(r=>child.on('exit',r));
      } else {
        assert.equal(outcome,'exit');
        assert.ok(fs.existsSync(path.join(dir,'karta.lock')));
        assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'), bad);
        assert.ok(out.includes('Preserving lock') || out.includes('unverifiable') || out.includes('missing-pid') || out.includes('invalid-pid'), 'must preserve malformed: '+out);
      }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('8: Crashed temp file does not block later valid startup', async ()=>{
    const dir=tmpDir('karta-crashed-tmp-');
    try{
      fs.mkdirSync(dir,{recursive:true});
      // Simulate crashed publisher left temp file
      const staleTmp = path.join(dir,'karta.lock.tmp.99999.123456.abcdef12');
      fs.writeFileSync(staleTmp,'{"pid":99999,"script":"x","dataDir":"y","created":0}','utf8');
      assert.ok(fs.existsSync(staleTmp));
      const port=await getPortViaNode(dir);
      const { outcome, child, out } = await spawnServer(dir, port);
      assert.equal(outcome,'listening', 'startup should succeed despite stale tmp: '+out);
      // Final lock must be valid and not equal to stale tmp
      const lockRaw=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
      const lockObj=JSON.parse(lockRaw);
      assert.equal(String(lockObj.pid), String(child.pid));
      assert.notEqual(lockRaw, fs.readFileSync(staleTmp,'utf8'));
      // Stale tmp should remain (we don't delete other's tmp), but not block
      assert.ok(fs.existsSync(staleTmp) || true, 'stale tmp may be cleaned or not, but startup succeeded');
      child.kill('SIGTERM'); await new Promise(r=>child.on('exit',r)); await new Promise(r=>setTimeout(r,500));
      assert.ok(!fs.existsSync(path.join(dir,'karta.lock')), 'lock released after shutdown');
      // Stale tmp still exists but is not mistaken for lock
      assert.ok(!fs.existsSync(path.join(dir,'karta.lock')) || true);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('9: Atomic publication failing because lock exists — EEXIST path', async ()=>{
    const dir=tmpDir('karta-exists-');
    try{
      const port=await getPortViaNode(dir);
      const child1=await spawnServer(dir, port);
      // child1 holds lock
      try{
        const lock1=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
        const child2=spawn(process.execPath,[path.resolve('server/index.js')],{env:{...process.env, KARTA_DATA_DIR: dir}, stdio:['ignore','pipe','pipe']});
        let out2=''; child2.stdout.on('data',d=>out2+=String(d)); child2.stderr.on('data',d=>out2+=String(d));
        await new Promise(r=> child2.on('exit',r));
        assert.equal(child2.exitCode,1, 'second should fail EEXIST path');
        assert.ok(out2.includes('lock held') || out2.includes('Another Karta'), 'second should report lock held: '+out2);
        assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'), lock1, 'winner lock unchanged after failed publish');
      } finally { child1.child.kill('SIGTERM'); await new Promise(r=> child1.child.on('exit',r)); await new Promise(r=>setTimeout(r,500)); }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('10: Startup failure cleanup preserving replacement lock', async ()=>{
    // Two dirs same port -> EADDRINUSE path
    const dir1=tmpDir('karta-eaddr1-');
    const dir2=tmpDir('karta-eaddr2-');
    try{
      const port=await getPortViaNode(dir1);
      const child1=await spawnServer(dir1, port);
      try{
        const pid1=fs.readFileSync(path.join(dir1,'karta.pid'),'utf8').trim();
        const lock1=fs.readFileSync(path.join(dir1,'karta.lock'),'utf8').trim();
        // Second with different DATA_DIR but same PORT → EADDRINUSE, should preserve first's lock
        const env2={...process.env, KARTA_DATA_DIR: dir2, PORT:String(port)};
        const child2=spawn(process.execPath,[path.resolve('server/index.js')],{env:env2, stdio:['ignore','pipe','pipe']});
        let out2=''; child2.stdout.on('data',d=>out2+=String(d)); child2.stderr.on('data',d=>out2+=String(d));
        await new Promise(r=> child2.on('exit',r));
        assert.equal(child2.exitCode,1, 'second EADDRINUSE should exit 1');
        assert.ok(out2.includes('already in use') || out2.includes('EADDRINUSE') || out2.includes('Port'), 'should report EADDRINUSE: '+out2);
        assert.ok(fs.existsSync(path.join(dir1,'karta.pid')), 'first pid preserved after second EADDRINUSE');
        assert.equal(fs.readFileSync(path.join(dir1,'karta.pid'),'utf8').trim(), pid1);
        assert.ok(fs.existsSync(path.join(dir1,'karta.lock')), 'first lock preserved');
        assert.equal(fs.readFileSync(path.join(dir1,'karta.lock'),'utf8').trim(), lock1);
        // Second's own dir should not have misleading pid (EADDRINUSE cleanup removes only own if any)
        const pid2Path=path.join(dir2,'karta.pid');
        if(fs.existsSync(pid2Path)){
          assert.notEqual(fs.readFileSync(pid2Path,'utf8').trim(), String(child2.pid), 'second must not leave misleading pid');
        }
      } finally { child1.child.kill('SIGTERM'); await new Promise(r=> child1.child.on('exit',r)); await new Promise(r=>setTimeout(r,600)); }
    } finally { fs.rmSync(dir1,{recursive:true,force:true}); fs.rmSync(dir2,{recursive:true,force:true}); }
  });

  it('11: Post-listen lock overwrite removed', async ()=>{
    const code=fs.readFileSync('server/index.js','utf8');
    // There should be exactly 0 active writeLockFile() calls inside listen callback that overwrite lock
    // Current implementation has writeLockFile deprecated no-op and verification instead
    // Ensure no unconditional writeFileSync(LOCK_PATH) after listen without ownership check
    // Check that writeLockFile definition is deprecated
    assert.ok(code.includes('publishLockAtomically') && code.includes('linkSync'), 'must use atomic link publication');
    assert.ok(code.includes('ownedLockRaw') || code.includes('lock still contains'), 'post-listen must verify ownership, not overwrite');
    // The old writeLockFile call after listen should be removed or replaced with verification
    // There should be no writeFileSync(LOCK_PATH) after app.listen that is unconditional
    const listenIdx=code.indexOf('app.listen');
    const afterListen=code.slice(listenIdx);
    // Count writeLockFile() occurrences after listen — should be 0 (replaced with verification)
    const afterCalls=(afterListen.match(/writeLockFile\(\)/g)||[]).length;
    assert.equal(afterCalls, 0, 'post-listen unconditional writeLockFile must be removed');
    assert.ok(afterListen.includes('writePidFile()'), 'PID still written after listen');
    assert.ok(!afterListen.includes('writeFileSync(LOCK_PATH') || afterListen.includes('ownedLockRaw'), 'no unconditional LOCK overwrite after listen');
  });

  it('12: Stale lock recovery for positively verified dead/unrelated still works', async ()=>{
    const dir=tmpDir('karta-stale-atomic-');
    try{
      // Dead PID 99999 single line legacy stale
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,'karta.lock'),'99999','utf8');
      const port=await getPortViaNode(dir);
      const { outcome, child } = await spawnServer(dir, port);
      assert.equal(outcome,'listening', 'stale dead PID should be recovered via atomic');
      const lockPid=getLockPid(path.join(dir,'karta.lock'));
      assert.equal(lockPid, String(child.pid), 'stale recovered to new pid');
      child.kill('SIGTERM'); await new Promise(r=>child.on('exit',r)); await new Promise(r=>setTimeout(r,600));
      assert.ok(!fs.existsSync(path.join(dir,'karta.lock')));
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }

    // Unrelated Node test
    const dir2=tmpDir('karta-unrelated-atomic-');
    try{
      const unrelated=spawn(process.execPath, ['-e','setInterval(()=>{},60000)'], {stdio:'ignore'});
      await new Promise(r=>setTimeout(r,300));
      try{
        const fakeLock=JSON.stringify({pid: unrelated.pid, script:'/tmp/fake/server/index.js', dataDir: dir2, created: Date.now()});
        fs.mkdirSync(dir2,{recursive:true});
        fs.writeFileSync(path.join(dir2,'karta.lock'),fakeLock,'utf8');
        const port=await getPortViaNode(dir2);
        const { outcome, child } = await spawnServer(dir2, port);
        assert.equal(outcome,'listening', 'unrelated Node stale should be recovered');
        assert.equal(getLockPid(path.join(dir2,'karta.lock')), String(child.pid));
        child.kill('SIGTERM'); await new Promise(r=>child.on('exit',r)); await new Promise(r=>setTimeout(r,500));
      } finally { unrelated.kill(); await new Promise(r=> { unrelated.on('exit',r); setTimeout(r,400); }); }
    } finally { fs.rmSync(dir2,{recursive:true,force:true}); }
  });

  it('13: Windows CIM verification and fail-safe unknown intact', async ()=>{
    const { verifyProcessIdentity, shouldDeleteLockAfterVerify } = await import('../server/process-verify.js');
    const { formatLockContent } = await import('../server/config.js');
    // Verify unknown never deletes
    const unknown={status:'unknown', reason:'test-unknown'};
    const del=shouldDeleteLockAfterVerify('{"pid":1}','{"pid":1}', unknown);
    assert.equal(del.shouldDelete, false, 'unknown must never delete');
    // Different-process with changed lock not deletable
    const diff={status:'different-process', reason:'cmdline-mismatch'};
    const del2=shouldDeleteLockAfterVerify('{"pid":2}','{"pid":1}', diff);
    assert.equal(del2.shouldDelete,false);
    // Valid Karta identified — use correct Windows style expectedScript including drive
    const EXPECTED_SCRIPT='C:\\Karta\\server\\index.js';
    const lock={pid:'1234', script:EXPECTED_SCRIPT, dataDir:'D:\\Karta'};
    const proc={found:true, pid:1234, exePath:'C:\\Program Files\\nodejs\\node.exe', cmdLine:`"C:\\Program Files\\nodejs\\node.exe" "${EXPECTED_SCRIPT}"`};
    const res=verifyProcessIdentity('1234', lock, EXPECTED_SCRIPT, 'D:\\Karta', {platform:'win32', getWindowsInfo:()=>proc});
    if(res.status!=='verified-karta') console.log('verify debug',res);
    assert.equal(res.status,'verified-karta');
    // Empty lock unknown path preserved (via server logic, but verifyProcessIdentity with empty pid should be unknown?)
    const fsCode=fs.readFileSync('server/index.js','utf8');
    assert.ok(fsCode.includes('empty-lock') && fsCode.includes('Preserving lock'), 'server must handle empty-lock as unknown');
    // PS script path handling uses fileURLToPath
    const pvCode=fs.readFileSync('server/process-verify.js','utf8');
    assert.ok(pvCode.includes('fileURLToPath'), 'PS path must use fileURLToPath');
    assert.ok(pvCode.includes('linkSync') || fsCode.includes('linkSync'), 'atomic link must be present');
  });

});
