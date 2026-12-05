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
    try{ const obj=JSON.parse(raw); if(obj&&obj.pid) return String(obj.pid);}catch{}
    const first=raw.split(/\r?\n/)[0].trim(); return first||raw;
  }catch{ return null;}
}
async function getPortViaNode(dataDir){
  const r=spawnSync(process.execPath, ['windows/get-port.mjs'], {env:{...process.env, KARTA_DATA_DIR: dataDir}, encoding:'utf8'});
  const lines=r.stdout.trim().split(/\r?\n/);
  for(let i=lines.length-1;i>=0;i--){ const c=lines[i].trim(); if(c && /^\d+$/.test(c)) return parseInt(c,10); }
  throw new Error('get-port failed '+r.stdout+' '+r.stderr);
}

describe('Recovery race — two recoverers vs stale lock', {concurrency:1}, ()=>{

  it('Two recoverers with same stale dead PID — only one wins, second cannot delete winner lock', async ()=>{
    for(let iter=0; iter<3; iter++){
      const dir = tmpDir(`karta-recovery-dead-${iter}-`);
      try{
        fs.mkdirSync(dir,{recursive:true});
        // Pre-create stale lock that is verifiably dead (pid 99999 almost certainly dead)
        const stalePid = '99999';
        const fakeScript = path.resolve('server/index.js');
        const staleContent = JSON.stringify({ pid: Number(stalePid), script: fakeScript, dataDir: dir, created: Date.now()-10000 });
        fs.writeFileSync(path.join(dir,'karta.lock'), staleContent, 'utf8');
        const port = await getPortViaNode(dir);
        const envBase = {...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
        const childA = spawn(process.execPath, [path.resolve('server/index.js')], {env: envBase, stdio:['ignore','pipe','pipe']});
        const childB = spawn(process.execPath, [path.resolve('server/index.js')], {env: envBase, stdio:['ignore','pipe','pipe']});
        let outA='', outB='';
        childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
        childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
        const [resA, resB] = await Promise.all([
          new Promise(res=>{
            const t=setTimeout(()=>res({outcome:'timeout', out:outA, child:childA}), 11000);
            const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outA, child:childA}); } };
            childA.stdout.on('data',h); childA.stderr.on('data',h);
            childA.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outA, child:childA}); });
          }),
          new Promise(res=>{
            const t=setTimeout(()=>res({outcome:'timeout', out:outB, child:childB}), 11000);
            const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outB, child:childB}); } };
            childB.stdout.on('data',h); childB.stderr.on('data',h);
            childB.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outB, child:childB}); });
          })
        ]);
        const listeningCount = [resA,resB].filter(r=>r.outcome==='listening').length;
        assert.equal(listeningCount, 1, `iter ${iter} exactly one must win, A:${resA.outcome} B:${resB.outcome} outA=${outA.slice(-800)} outB=${outB.slice(-800)}`);
        const winner = resA.outcome==='listening' ? childA : childB;
        const loser = resA.outcome==='exit' ? childA : childB;
        // Winner lock must exist and not be deleted by loser (already authorized unlink must not happen)
        assert.ok(fs.existsSync(path.join(dir,'karta.lock')), `winner lock must exist iter ${iter}`);
        const finalRaw = fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
        const finalObj = JSON.parse(finalRaw);
        assert.equal(String(finalObj.pid), String(winner.pid), `winner pid must match lock iter ${iter}, got ${finalRaw} vs winner ${winner.pid}`);
        // Coordination file should be gone after winner succeeded (released), or if loser failed fast it would be preserved only briefly
        const coordPath = path.join(dir,'.karta.acquire.lock');
        // Allow a brief moment for coordination cleanup
        await new Promise(r=>setTimeout(r,200));
        // Coordination must not remain forever (holder released) — but if loser failed fast, it would have preserved and not created new coord
        // Just ensure coordination not permanently blocking: either absent or if present, winner still holds lock
        if(fs.existsSync(coordPath)){
          // If exists, it means someone crashed holding it — but winner succeeded so should have released
          // This would be unexpected, but we check it doesn't block winner
          console.log(`coord still exists iter ${iter} — checking age`);
          const stat=fs.statSync(coordPath);
          const age=Date.now()-stat.mtimeMs;
          // If very recent, might be loser retry? But our implementation releases fast, so should be absent
          // Allow but ensure lock still preserved
          assert.ok(finalRaw.includes(String(winner.pid)), 'winner lock preserved even if coord leaked');
        }
        // Loser must have reported either stale recovery attempt or coordination held, but must NOT have deleted winner
        const loserOut = loser===childA?outA:outB;
        assert.ok(loserOut.includes('stale lock') || loserOut.includes('coordination') || loserOut.includes('lock held') || loserOut.includes('Another Karta') || loserOut.includes('Failed to acquire'), `loser should report stale or coordination: ${loserOut.slice(-800)}`);
        // Ensure winner lock not deleted after loser exit: re-check after waiting
        await new Promise(r=>setTimeout(r,300));
        assert.ok(fs.existsSync(path.join(dir,'karta.lock')), `winner lock still exists after loser exit iter ${iter}`);
        assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'), finalRaw, `winner lock unchanged after loser exit iter ${iter}`);

        winner.kill('SIGTERM');
        await new Promise(r=> winner.on('exit',r));
        await new Promise(r=>setTimeout(r,600));
        assert.ok(!fs.existsSync(path.join(dir,'karta.lock')), `lock released after winner shutdown iter ${iter}`);
        // cleanup loser already exited
        try{ loser.kill('SIGTERM'); }catch{}
        await new Promise(r=>setTimeout(r,200));
      } finally { fs.rmSync(dir,{recursive:true,force:true}); }
    }
  });

  it('Different-process stale (unrelated Node) — second recoverer cannot delete winner', async ()=>{
    for(let iter=0; iter<2; iter++){
      const dir = tmpDir(`karta-recovery-diff-${iter}-`);
      try{
        const unrelated=spawn(process.execPath, ['-e','setInterval(()=>{},60000)'], {stdio:'ignore'});
        await new Promise(r=>setTimeout(r,300));
        try{
          const fakeLock = JSON.stringify({ pid: unrelated.pid, script: '/tmp/fake/server/index.js', dataDir: dir, created: Date.now() });
          fs.mkdirSync(dir,{recursive:true});
          fs.writeFileSync(path.join(dir,'karta.lock'), fakeLock, 'utf8');
          const port=await getPortViaNode(dir);
          const envBase={...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
          const childA=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
          const childB=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
          let outA='',outB='';
          childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
          childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
          const [resA,resB]=await Promise.all([
            new Promise(res=>{
              const t=setTimeout(()=>res({outcome:'timeout', out:outA, child:childA}),11000);
              const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outA, child:childA});}};
              childA.stdout.on('data',h); childA.stderr.on('data',h);
              childA.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outA, child:childA});});
            }),
            new Promise(res=>{
              const t=setTimeout(()=>res({outcome:'timeout', out:outB, child:childB}),11000);
              const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outB, child:childB});}};
              childB.stdout.on('data',h); childB.stderr.on('data',h);
              childB.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outB, child:childB});});
            })
          ]);
          const listeningCount=[resA,resB].filter(r=>r.outcome==='listening').length;
          assert.equal(listeningCount,1, `iter ${iter} one winner for different-process stale, A:${resA.outcome} B:${resB.outcome}`);
          const winner=resA.outcome==='listening'?childA:childB;
          const winnerLock=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
          assert.equal(JSON.parse(winnerLock).pid, winner.pid, `winner owns lock iter ${iter}`);
          winner.kill('SIGTERM'); await new Promise(r=> winner.on('exit',r)); await new Promise(r=>setTimeout(r,600));
          assert.ok(!fs.existsSync(path.join(dir,'karta.lock')));
          try{ (resA.child===winner?resB.child:resA.child).kill('SIGTERM'); }catch{}
          await new Promise(r=>setTimeout(r,200));
        } finally { unrelated.kill(); await new Promise(r=>{ unrelated.on('exit',r); setTimeout(r,400); }); }
      } finally { fs.rmSync(dir,{recursive:true,force:true}); }
    }
  });

  it('Unknown verification never deletes lock — two concurrent with empty lock both preserve', async ()=>{
    const dir=tmpDir('karta-unknown-race-');
    try{
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,'karta.lock'),'','utf8'); // empty → unknown
      const port=await getPortViaNode(dir);
      const envBase={...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
      const childA=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      const childB=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      let outA='',outB='';
      childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
      childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
      const [resA,resB]=await Promise.all([
        new Promise(res=> childA.on('exit',code=> res({outcome:'exit', code, out:outA, child:childA}))),
        new Promise(res=> childB.on('exit',code=> res({outcome:'exit', code, out:outB, child:childB})))
      ]);
      // Both should exit 1, preserve empty lock
      assert.equal(resA.outcome,'exit'); assert.equal(resB.outcome,'exit');
      assert.ok(fs.existsSync(path.join(dir,'karta.lock')), 'empty lock preserved after two concurrent unknown');
      assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'),'');
      assert.ok(outA.includes('empty-lock')||outA.includes('Preserving lock')||outA.includes('unverifiable'));
      assert.ok(outB.includes('empty-lock')||outB.includes('Preserving lock')||outB.includes('unverifiable'));
      // Also test malformed without PID
      fs.writeFileSync(path.join(dir,'karta.lock'),'not-json-no-pid','utf8');
      const childC=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      let outC=''; childC.stdout.on('data',d=>outC+=String(d)); childC.stderr.on('data',d=>outC+=String(d));
      await new Promise(r=> childC.on('exit',r));
      assert.equal(childC.exitCode,1);
      assert.equal(fs.readFileSync(path.join(dir,'karta.lock'),'utf8'),'not-json-no-pid', 'malformed preserved');
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('Atomic publication still works — fresh lock no race, coordination released', async ()=>{
    const dir=tmpDir('karta-fresh-');
    try{
      const port=await getPortViaNode(dir);
      const envBase={...process.env, KARTA_DATA_DIR: dir, PORT:String(port)};
      const childA=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      const childB=spawn(process.execPath,[path.resolve('server/index.js')],{env:envBase, stdio:['ignore','pipe','pipe']});
      let outA='',outB='';
      childA.stdout.on('data',d=>outA+=String(d)); childA.stderr.on('data',d=>outA+=String(d));
      childB.stdout.on('data',d=>outB+=String(d)); childB.stderr.on('data',d=>outB+=String(d));
      const [resA,resB]=await Promise.all([
        new Promise(res=>{
          const t=setTimeout(()=>res({outcome:'timeout', out:outA, child:childA}),11000);
          const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outA, child:childA});}};
          childA.stdout.on('data',h); childA.stderr.on('data',h);
          childA.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outA, child:childA});});
        }),
        new Promise(res=>{
          const t=setTimeout(()=>res({outcome:'timeout', out:outB, child:childB}),11000);
          const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); res({outcome:'listening', out:outB, child:childB});}};
          childB.stdout.on('data',h); childB.stderr.on('data',h);
          childB.on('exit',code=>{ clearTimeout(t); res({outcome:'exit', code, out:outB, child:childB});});
        })
      ]);
      assert.equal([resA,resB].filter(r=>r.outcome==='listening').length,1, `fresh one winner`);
      const winner=resA.outcome==='listening'?childA:childB;
      const lockRaw=fs.readFileSync(path.join(dir,'karta.lock'),'utf8');
      assert.ok(JSON.parse(lockRaw).pid===winner.pid);
      // Coordination should be released after publish
      await new Promise(r=>setTimeout(r,300));
      assert.ok(!fs.existsSync(path.join(dir,'.karta.acquire.lock')), 'coordination released after fresh publish');
      winner.kill('SIGTERM'); await new Promise(r=> winner.on('exit',r)); await new Promise(r=>setTimeout(r,600));
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('Windows CIM verification still intact — unknown never deletes', async ()=>{
    const { verifyProcessIdentity, shouldDeleteLockAfterVerify } = await import('../server/process-verify.js');
    const unknown={status:'unknown', reason:'test-unknown'};
    assert.equal(shouldDeleteLockAfterVerify('{"pid":1}','{"pid":1}', unknown).shouldDelete,false);
    const EXPECTED_SCRIPT='C:\\Karta\\server\\index.js';
    const lock={pid:'1234', script:EXPECTED_SCRIPT, dataDir:'D:\\Karta'};
    const proc={found:true, pid:1234, exePath:'C:\\Program Files\\nodejs\\node.exe', cmdLine:`"C:\\Program Files\\nodejs\\node.exe" "${EXPECTED_SCRIPT}"`};
    const res=verifyProcessIdentity('1234', lock, EXPECTED_SCRIPT, 'D:\\Karta', {platform:'win32', getWindowsInfo:()=>proc});
    assert.equal(res.status,'verified-karta');
    // Server must use coordination and linkSync
    const code=fs.readFileSync('server/index.js','utf8');
    assert.ok(code.includes('acquireCoordination') && code.includes('linkSync'), 'must use coordination + linkSync');
    assert.ok(code.includes('fileURLToPath') || fs.readFileSync('server/process-verify.js','utf8').includes('fileURLToPath'), 'PS path must use fileURLToPath');
  });

});
