import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn, spawnSync } from 'child_process';

function tmpDir(prefix){ return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function waitForHealth(port, timeout=10000){
  return new Promise(async (resolve,reject)=>{
    const start=Date.now();
    while(Date.now()-start < timeout){
      try{
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if(res.ok){
          const j= await res.json().catch(()=>null);
          if(j && j.ok) return resolve(j);
        }
      }catch{}
      await new Promise(r=>setTimeout(r,300));
    }
    reject(new Error('health timeout port '+port));
  });
}
async function waitForFile(file, timeout=5000){
  const start=Date.now();
  while(Date.now()-start < timeout){
    if(fs.existsSync(file)) return true;
    await new Promise(r=>setTimeout(r,100));
  }
  return false;
}
async function spawnServer(dataDir, port){
  const env={...process.env, KARTA_DATA_DIR: dataDir};
  if(port) env.PORT=String(port);
  const child=spawn(process.execPath, [path.resolve('server/index.js')], {env, cwd: path.resolve('.'), stdio:['ignore','pipe','pipe']});
  let out=''; child.stdout.on('data',d=>out+=String(d)); child.stderr.on('data',d=>out+=String(d));
  // wait for listening
  await new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(new Error('timeout start '+out)), 8000);
    const h=(chunk)=>{ if(String(chunk).includes('Karta server listening')){ clearTimeout(t); child.stdout.off('data',h); child.stderr.off('data',h); resolve(); } };
    child.stdout.on('data',h); child.stderr.on('data',h);
    child.on('exit',code=>{ clearTimeout(t); reject(new Error('exit '+code+' '+out)); });
  });
  return {child, port: port || await getPortViaNode(dataDir)};
}
async function getPortViaNode(dataDir){
  const env={...process.env, KARTA_DATA_DIR: dataDir};
  const r=spawnSync(process.execPath, ['windows/get-port.mjs'], {env, cwd: path.resolve('.'), encoding:'utf8'});
  const lines=r.stdout.trim().split(/\r?\n/);
  for(let i=lines.length-1;i>=0;i--){ const c=lines[i].trim(); if(c && /^\d+$/.test(c)) return parseInt(c,10); }
  throw new Error('cannot get port '+r.stdout+' '+r.stderr);
}
async function getPortFromConfig(dataDir){
  // alternative direct import
  const r=spawnSync(process.execPath, ['-e', `import('./server/config.js').then(m=>console.log(m.PORT))`], {env:{...process.env, KARTA_DATA_DIR: dataDir}, encoding:'utf8', cwd: path.resolve('.')});
  return parseInt(r.stdout.trim().split(/\r?\n/).pop(),10);
}

describe('Windows launcher — silent start, single-instance, stop, persistence', {concurrency:1}, ()=>{

  it('start: server creates PID file in DATA_DIR and health becomes ok', async ()=>{
    const dir=tmpDir('karta-launcher-start-');
    try{
      const port=await getPortViaNode(dir);
      const {child}=await spawnServer(dir, port);
      try{
        const pidFile=path.join(dir,'karta.pid');
        assert.ok(await waitForFile(pidFile,3000), 'PID file must exist');
        const pidContent=fs.readFileSync(pidFile,'utf8').trim();
        assert.ok(/^\d+$/.test(pidContent), 'PID file must contain numeric PID');
        assert.equal(parseInt(pidContent,10), child.pid, 'PID file should match child pid');

        // health
        const health=await waitForHealth(port,5000);
        assert.equal(health.ok,true);
        // DB files in DATA_DIR
        assert.ok(fs.existsSync(path.join(dir,'karta.db')), 'DB in DATA_DIR');
        // WAL/SHM may appear after writes but DB_PATH correct
        const dbPath=path.join(dir,'karta.db');
        assert.ok(dbPath.startsWith(dir));
      } finally {
        child.kill('SIGTERM');
        await new Promise(r=> child.on('exit',r));
        await new Promise(r=> setTimeout(r,600));
        // PID file should be removed on graceful shutdown
        assert.ok(!fs.existsSync(path.join(dir,'karta.pid')), 'PID file removed after SIGTERM');
      }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('prevent duplicate: second start with same DATA_DIR gets EADDRINUSE or lock and does not overwrite data', async ()=>{
    const dir=tmpDir('karta-launcher-dup-');
    try{
      const port=await getPortViaNode(dir);
      const {child: c1}=await spawnServer(dir, port);
      try{
        await waitForHealth(port);
        // try second instance same port/dir - should fail via lock or EADDRINUSE (hardened prevents duplicate)
        const child2=spawn(process.execPath, [path.resolve('server/index.js')], {env:{...process.env, KARTA_DATA_DIR: dir, PORT:String(port)}, cwd: path.resolve('.'), stdio:['ignore','pipe','pipe']});
        let out2=''; child2.stdout.on('data',d=>out2+=String(d)); child2.stderr.on('data',d=>out2+=String(d));
        const code2=await new Promise(r=> child2.on('exit',r));
        assert.notEqual(code2,0, 'second instance should exit non-zero');
        assert.ok(out2.includes('already in use') || out2.includes('EADDRINUSE') || out2.includes('Port') || out2.includes('lock held') || out2.includes('Another Karta'), 'should report port in use or lock held, got: '+out2);

        // DB still intact
        assert.ok(fs.existsSync(path.join(dir,'karta.db')));
      } finally { c1.kill('SIGTERM'); await new Promise(r=> c1.on('exit',r)); await new Promise(r=> setTimeout(r,400)); }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('stop mechanism: SIGTERM terminates server and cleans PID (simulates Stop-Karta.vbs taskkill)', async ()=>{
    const dir=tmpDir('karta-launcher-stop-');
    try{
      const port=await getPortViaNode(dir);
      const {child}=await spawnServer(dir, port);
      await waitForHealth(port);
      const pidFile=path.join(dir,'karta.pid');
      assert.ok(fs.existsSync(pidFile));
      const pid=parseInt(fs.readFileSync(pidFile,'utf8').trim(),10);
      assert.equal(pid, child.pid);

      // Simulate Stop-Karta.vbs: taskkill /PID /T /F - we use SIGTERM then verify clean
      child.kill('SIGTERM');
      const code=await new Promise(r=> child.on('exit', r));
      await new Promise(r=> setTimeout(r,500));
      // PID file removed
      assert.ok(!fs.existsSync(pidFile), 'PID removed after stop');
      // health no longer ok
      try{ await waitForHealth(port,2000); assert.fail('should not be healthy after stop'); }catch(e){ assert.ok(e.message.includes('health timeout') || e.message.includes('fetch')); }
      void code;
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('restart without losing data: data persists across stop/start', async ()=>{
    const dir=tmpDir('karta-launcher-restart-');
    try{
      const port=await getPortViaNode(dir);
      // first start, create data
      let child1= (await spawnServer(dir, port)).child;
      await waitForHealth(port);
      // create an office via API to have data
      const base=`http://127.0.0.1:${port}`;
      // need to setup auth first
      const csrfRes=await fetch(`${base}/api/auth/csrf`,{method:'GET'}); const csrfJ=await csrfRes.json().catch(()=>({}));
      const csrfToken=csrfJ.csrfToken || csrfJ.token;
      // setup admin if needed
      let setupRes=await fetch(`${base}/api/auth/setup`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base, 'X-CSRF-Token': csrfToken||''}, body: JSON.stringify({password:'TestPass123!'})});
      if(setupRes.status===403){ /* already setup */ }
      // login
      let loginRes=await fetch(`${base}/api/auth/login`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base,'X-CSRF-Token': csrfToken||''}, body: JSON.stringify({password:'TestPass123!'})});
      let cookies=loginRes.headers.get('set-cookie')||'';
      let loginJ=await loginRes.json().catch(()=>({}));
      let token2=loginJ.csrfToken || csrfToken;
      // create office
      let officeRes=await fetch(`${base}/api/offices`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base, 'X-CSRF-Token': token2, 'Cookie': cookies}, body: JSON.stringify({name:'RestartTestOffice', phone:'0123'})});
      if(!officeRes.ok){ const t=await officeRes.text(); assert.ok(false, 'create office ok '+t); }
      let officeJ=await officeRes.json();

      // stop
      child1.kill('SIGTERM'); await new Promise(r=> child1.on('exit',r)); await new Promise(r=> setTimeout(r,500));
      // verify DB file still exists
      assert.ok(fs.existsSync(path.join(dir,'karta.db')), 'DB persists after stop');
      const dbSize1=fs.statSync(path.join(dir,'karta.db')).size;

      // restart
      const {child: child2}=await spawnServer(dir, port);
      try{
        await waitForHealth(port);
        // login again (session map cleared on restart)
        const csrfRes2=await fetch(`${base}/api/auth/csrf`); const csrfJ2=await csrfRes2.json(); const csrf2=csrfJ2.csrfToken;
        const loginRes2=await fetch(`${base}/api/auth/login`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base,'X-CSRF-Token': csrf2}, body: JSON.stringify({password:'TestPass123!'})});
        const c2=loginRes2.headers.get('set-cookie')||'';
        const lj2=await loginRes2.json(); const tok2=lj2.csrfToken;
        const officesRes=await fetch(`${base}/api/offices`,{headers:{'Cookie':c2}});
        const offices=await officesRes.json();
        const found= (Array.isArray(offices)?offices:offices.rows||offices.data||[]).some(o=>o.name==='RestartTestOffice');
        assert.ok(found, 'office persists after restart');
        assert.ok(fs.existsSync(path.join(dir,'karta.db')));
        assert.ok(fs.existsSync(path.join(dir,'karta.db-wal')) || fs.statSync(path.join(dir,'karta.db')).size >= dbSize1);
      } finally { child2.kill('SIGTERM'); await new Promise(r=> child2.on('exit',r)); }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('data storage in configured DATA_DIR (simulates D:\\Karta vs E:\\Karta)', async ()=>{
    const dirD=tmpDir('karta-D-');
    const dirE=tmpDir('karta-E-');
    try{
      const portD=await getPortViaNode(dirD);
      const portE=await getPortViaNode(dirE);
      // ports should differ for different dirs (fnv1a)
      assert.notEqual(portD, portE, 'different DATA_DIR should give different PORT '+portD+' vs '+portE);

      const {child: cd}=await spawnServer(dirD, portD);
      await waitForHealth(portD);
      assert.ok(fs.existsSync(path.join(dirD,'karta.db')));
      assert.ok(!fs.existsSync(path.join(dirE,'karta.db')), 'E dir should not have DB when D is used');
      cd.kill('SIGTERM'); await new Promise(r=> cd.on('exit',r));

      const {child: ce}=await spawnServer(dirE, portE);
      await waitForHealth(portE);
      assert.ok(fs.existsSync(path.join(dirE,'karta.db')));
      ce.kill('SIGTERM'); await new Promise(r=> ce.on('exit',r));
    } finally { fs.rmSync(dirD,{recursive:true,force:true}); fs.rmSync(dirE,{recursive:true,force:true}); }
  });

  it('backup/restore still works after launcher changes', async ()=>{
    const dir=tmpDir('karta-launcher-backup-');
    try{
      const port=await getPortViaNode(dir);
      const {child}=await spawnServer(dir, port);
      await waitForHealth(port);
      const base=`http://127.0.0.1:${port}`;
      const csrfRes=await fetch(`${base}/api/auth/csrf`); const csrfJ=await csrfRes.json(); const csrf=csrfJ.csrfToken;
      await fetch(`${base}/api/auth/setup`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base,'X-CSRF-Token':csrf}, body: JSON.stringify({password:'TestPass123!'})}).catch(()=>{});
      const loginRes=await fetch(`${base}/api/auth/login`,{method:'POST', headers:{'Content-Type':'application/json','Origin':base,'X-CSRF-Token':csrf}, body: JSON.stringify({password:'TestPass123!'})});
      const cookies=loginRes.headers.get('set-cookie')||'';
      const lj=await loginRes.json(); const tok=lj.csrfToken || csrf;
      // export
      const expRes=await fetch(`${base}/api/backup/export`,{headers:{'Cookie':cookies, 'Origin':base, 'X-CSRF-Token': tok}});
      assert.ok(expRes.ok, 'export ok');
      const backup=await expRes.json();
      assert.ok(backup._meta && backup.stores, 'backup structure');

      // verify files still in DATA_DIR
      assert.ok(fs.existsSync(path.join(dir,'karta.db')));
      // restore same backup (should succeed)
      const restoreRes=await fetch(`${base}/api/backup/restore`,{method:'POST', headers:{'Content-Type':'application/json','Cookie':cookies,'Origin':base,'X-CSRF-Token':tok}, body: JSON.stringify(backup)});
      assert.ok(restoreRes.ok, 'restore ok '+await restoreRes.text());
      child.kill('SIGTERM'); await new Promise(r=> child.on('exit',r));
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

  it('Electron launcher replaces VBS — native window, single-instance, PID handling', ()=>{
    // VBS launchers removed per Electron migration — verify Electron files exist
    assert.ok(!fs.existsSync('windows/Start-Karta.vbs'), 'Start-Karta.vbs removed (Electron sole entry)');
    assert.ok(!fs.existsSync('windows/Stop-Karta.vbs'), 'Stop-Karta.vbs removed');
    assert.ok(!fs.existsSync('windows/Install-Shortcut.bat'), 'Install-Shortcut.bat removed');
    assert.ok(!fs.existsSync('windows/README_AR.md'), 'README_AR.md removed (replaced by WINDOWS guide)');

    const getPort=fs.readFileSync('windows/get-port.mjs','utf8');
    assert.ok(getPort.includes('PORT'), 'get-port helper still prints PORT');

    // Electron main entry
    const main = fs.readFileSync('electron/main.js','utf8');
    assert.ok(main.includes('app.requestSingleInstanceLock'), 'uses single-instance lock');
    assert.ok(main.includes('BrowserWindow'), 'creates BrowserWindow');
    assert.ok(main.includes('contextIsolation'), 'sets contextIsolation');
    assert.ok(main.includes('karta.pid') || main.includes('PID_PATH') || main.includes('backend'), 'handles backend lifecycle');
    assert.ok(main.includes('نظام السائقين') || main.includes('APP_NAME'), 'Arabic app name');
    assert.ok(main.includes('waitForBackendReady') || main.includes('/api/health'), 'waits for health');
    assert.ok(main.includes('shell.openExternal') || main.includes('setWindowOpenHandler'), 'handles external navigation');

    const preload = fs.readFileSync('electron/preload.js','utf8');
    assert.ok(preload.includes('contextBridge'), 'preload uses contextBridge');
    assert.ok(preload.includes('karta:getInfo') || preload.includes('karta:print'), 'exposes minimal IPC');

    const guide = fs.readFileSync('WINDOWS_BEGINNER_SETUP_GUIDE_AR.md','utf8');
    assert.ok(guide.includes('Electron') || guide.includes('Karta Setup'), 'guide updated for Electron installer');

    const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
    assert.ok(pkg.build && pkg.build.win && pkg.build.win.target, 'package.json has electron-builder win target');
    assert.ok(pkg.build.appId === 'com.karta.driver-system', 'appId set');
    assert.ok(fs.existsSync('build/icon.ico') || fs.existsSync('build/icon.png'), 'icon exists for packaging');
  });
});
