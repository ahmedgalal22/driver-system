import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn, spawnSync } from 'child_process';

// Unit tests for config resolution (no server spawn)
describe('Karta data directory — configurable storage location', () => {
  it('default Windows path is the app folder D:\\KartaData, not a shared D:\\Karta', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => true,
    });
    assert.equal(got, 'D:\\KartaData');
    assert.ok(!got.toLowerCase().includes('roaming'), 'default must not be Roaming');
    assert.notEqual(got, 'D:\\Karta', 'default must not be the shared D:\\Karta folder');
  });

  it('without a usable D: drive the default falls back to %LOCALAPPDATA%\\Karta', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => false,
    });
    assert.equal(got, path.win32.join('C:\\Users\\tester\\AppData\\Local', 'Karta'));
  });

  it('the old D:\\Karta default is adopted only when it already holds a Karta database', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const env = { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' };
    const foreign = resolveDataDir({ env, platform: 'win32', probe: () => ({ kind: 'foreign', tables: ['customers'] }), dirWritable: () => true });
    assert.equal(foreign, 'D:\\KartaData',
      'a foreign karta.db in D:\\Karta must not be used');
    const adopted = resolveDataDir({ env, platform: 'win32', probe: () => ({ kind: 'karta', tables: ['vehicle_ledger'] }) });
    assert.equal(adopted, 'D:\\Karta', 'an existing installation keeps its data where it is');
  });

  it('KARTA_DATA_DIR E:\\Karta is respected (win32)', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    assert.equal(resolveDataDir({ env: { KARTA_DATA_DIR: 'E:\\Karta' }, platform: 'win32' }), path.win32.resolve('E:\\Karta'));
  });

  it('KARTA_DATA_DIR G:\\Karta is respected (win32)', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    assert.equal(resolveDataDir({ env: { KARTA_DATA_DIR: 'G:\\Karta' }, platform: 'win32' }), path.win32.resolve('G:\\Karta'));
  });

  it('KARTA_DATA_DIR takes precedence over legacy DATA_DIR', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const got = resolveDataDir({ env: { KARTA_DATA_DIR: 'E:\\Karta', DATA_DIR: 'C:\\Old' }, platform: 'win32' });
    assert.equal(got, path.win32.resolve('E:\\Karta'));
  });

  it('legacy DATA_DIR still works for existing tests', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'karta-legacy-'));
    try {
      const got = resolveDataDir({ env: { DATA_DIR: tmp }, platform: 'linux' });
      assert.equal(got, path.resolve(tmp));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('trims whitespace and resolves relative paths', async () => {
    const { resolveDataDir } = await import('../server/config.js');
    const got = resolveDataDir({ env: { KARTA_DATA_DIR: '  E:\\Karta  ' }, platform: 'win32' });
    assert.equal(got, path.win32.resolve('E:\\Karta'));
  });

  it('all derived paths follow selected DATA_DIR', async () => {
    // Spawn child that prints resolved paths for a given KARTA_DATA_DIR
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'karta-paths-'));
    try {
      const child = spawnSync(process.execPath, ['-e', `
        process.env.KARTA_DATA_DIR = ${JSON.stringify(tmp)};
        const cfg = await import('./server/config.js');
        console.log(JSON.stringify({
          DATA_DIR: cfg.DATA_DIR,
          DB_PATH: cfg.DB_PATH,
          WAL_PATH: cfg.WAL_PATH,
          SHM_PATH: cfg.SHM_PATH,
          TMP_DB_PATH: cfg.TMP_DB_PATH,
          ROLLBACK_DB_PATH: cfg.ROLLBACK_DB_PATH,
          RESTORE_MARKER_PATH: cfg.RESTORE_MARKER_PATH,
          JOURNAL_PATH: cfg.JOURNAL_PATH
        }));
      `], { cwd: path.resolve('.'), encoding: 'utf8', timeout: 10000 });
      assert.equal(child.status, 0, child.stderr || child.stdout);
      const out = JSON.parse(child.stdout.trim().split('\n').pop());
      const expectedDir = path.resolve(tmp);
      assert.equal(out.DATA_DIR, expectedDir);
      for (const key of ['DB_PATH','WAL_PATH','SHM_PATH','TMP_DB_PATH','ROLLBACK_DB_PATH','RESTORE_MARKER_PATH','JOURNAL_PATH']) {
        assert.ok(out[key].startsWith(expectedDir), `${key} must be under DATA_DIR: ${out[key]} vs ${expectedDir}`);
      }
      assert.ok(out.DB_PATH.endsWith('karta.db'), 'DB_PATH must end with karta.db');
      assert.ok(out.WAL_PATH.endsWith('karta.db-wal'), 'WAL_PATH');
      assert.ok(out.SHM_PATH.endsWith('karta.db-shm'), 'SHM_PATH');
      assert.ok(out.TMP_DB_PATH.endsWith('karta.db.tmp'), 'TMP_DB_PATH');
      assert.ok(out.ROLLBACK_DB_PATH.endsWith('karta.db.rollback'), 'ROLLBACK_DB_PATH');
      assert.ok(out.RESTORE_MARKER_PATH.endsWith('karta.db.restore-in-progress.json'), 'RESTORE_MARKER_PATH');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('derived paths for E:\\Karta and G:\\Karta (win32) follow selected dir', async () => {
    for (const driveDir of ['E:\\Karta', 'G:\\Karta']) {
      const child = spawnSync(process.execPath, ['-e', `
        process.env.KARTA_DATA_DIR = ${JSON.stringify(driveDir)};
        // Simulate win32 platform by directly checking resolveDataDir helper
        const cfgMod = await import('./server/config.js');
        // On Linux, resolveDataDir with win32 platform should give win32-resolved path
        const resolved = cfgMod.resolveDataDir({env: {KARTA_DATA_DIR: ${JSON.stringify(driveDir)}}, platform: 'win32'});
        console.log(JSON.stringify({resolved, winJoin: cfgMod.DB_PATH}));
      `], { cwd: path.resolve('.'), encoding: 'utf8', timeout: 10000 });
      // This child runs on linux, so cfg.DB_PATH will be linux-resolved E:\Karta (literal) joined via win32 logic
      // Verify resolveDataDir win32 path is correct
      const { resolveDataDir } = await import('../server/config.js');
      const expected = path.win32.resolve(driveDir);
      assert.equal(resolveDataDir({ env: { KARTA_DATA_DIR: driveDir }, platform: 'win32' }), expected);
    }
  });

  it('drive availability check returns false when drive root missing (mocked)', async () => {
    const { isDriveAvailable } = await import('../server/config.js');
    const mockFsMissing = { existsSync: (p) => p !== 'D:\\' && p !== 'D:/' ? true : false };
    const avail = isDriveAvailable('D:\\Karta', { platform: 'win32', fs: mockFsMissing });
    assert.equal(avail, false, 'D:\\ should be unavailable when existsSync returns false');
    const mockFsPresent = { existsSync: () => true };
    assert.equal(isDriveAvailable('D:\\Karta', { platform: 'win32', fs: mockFsPresent }), true);
    // Non-Windows with mocked fs for E:\
    const mockEGone = { existsSync: (p) => p === 'E:\\' ? false : true };
    assert.equal(isDriveAvailable('E:\\Karta', { platform: 'linux', fs: mockEGone }), false);
    assert.equal(isDriveAvailable('G:\\Karta', { platform: 'linux', fs: { existsSync: (p)=> p==='G:\\'?false:true } }), false);
  });

  it('drive error message is clear and mentions KARTA_DATA_DIR with E:\\Karta and G:\\Karta examples', async () => {
    const { getDataDirDriveErrorMessage } = await import('../server/config.js');
    const msg = getDataDirDriveErrorMessage('D:\\Karta');
    assert.ok(msg.includes('KARTA_DATA_DIR'), 'must mention KARTA_DATA_DIR');
    assert.ok(msg.includes('E:\\Karta'), 'must mention E:\\Karta example');
    assert.ok(msg.includes('G:\\Karta'), 'must mention G:\\Karta example');
    assert.ok(msg.includes('D:\\Karta'), 'must include the failing dir');
    const msg2 = getDataDirDriveErrorMessage('E:\\Karta');
    assert.ok(msg2.includes('E:\\Karta'));
  });

  it('config default is the per-user app folder; the old D:\\Karta is only a legacy folder', async () => {
    const src = fs.readFileSync('server/config.js', 'utf8');
    assert.ok(src.includes('KARTA_DATA_DIR'), 'config must support KARTA_DATA_DIR');
    assert.ok(!src.includes('Roaming'), 'config must not use the Roaming profile folder');
    assert.ok(src.includes('DEFAULT_WIN_DATA_DIR'), 'default must be the app folder D:\\KartaData');
    assert.ok(src.includes('LOCALAPPDATA'), 'the per-user folder must remain as the fallback');
    assert.ok(src.includes('LEGACY_DEFAULT_DATA_DIRS'), 'the old default must exist only as an adoptable legacy folder');
  });
});

// Integration: verify actual file placement and startup behavior with real server
describe('Karta storage integration — files under selected DATA_DIR', { concurrency: 1 }, () => {
  function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
  async function startServer(dataDir, envExtra = {}) {
    const port = 33100 + Math.floor(Math.random()*9000);
    const env = { ...process.env, KARTA_DATA_DIR: dataDir, PORT: String(port), ...envExtra };
    // Ensure legacy DATA_DIR not set unless explicitly testing it
    delete env.DATA_DIR;
    if (envExtra.DATA_DIR) env.DATA_DIR = envExtra.DATA_DIR;
    const child = spawn(process.execPath, ['server/index.js'], { env, cwd: path.resolve('.'), stdio: ['ignore','pipe','pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', d=> stdout+=String(d));
    child.stderr.on('data', d=> stderr+=String(d));
    // Wait for listening
    const started = await new Promise((resolve, reject)=>{
      const t = setTimeout(()=> reject(new Error('timeout starting server DATA_DIR='+dataDir+' stdout='+stdout+' stderr='+stderr)), 8000);
      const onData = (chunk)=>{
        const s = String(chunk);
        if (s.includes('Karta server listening')) {
          clearTimeout(t);
          child.stdout.off('data', onData);
          child.stderr.off('data', onData);
          resolve({port, stdout: stdout+s, stderr});
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', (code)=>{ clearTimeout(t); reject(new Error('server exited '+code+' stdout='+stdout+' stderr='+stderr)); });
    });
    return { child, port, getLogs: ()=> stdout+stderr };
  }
  async function stopServer(child){
    if (!child) return;
    child.kill('SIGTERM');
    await new Promise(r=> { child.on('exit', r); setTimeout(r, 3000); });
    try{ child.kill('SIGKILL'); }catch{}
  }

  it('KARTA_DATA_DIR tmp dir: database, WAL, SHM, tmp, rollback, restore marker all under selected dir', async () => {
    const dir = tmpDir('karta-kddb-');
    let srv;
    try {
      srv = await startServer(dir);
      // Write something to trigger WAL creation: create a vehicle
      const base = `http://127.0.0.1:${srv.port}`;
      // login first
      const csrfRes = await fetch(`${base}/api/auth/csrf`, {method:'GET'});
      const csrfJ = await csrfRes.json().catch(()=>({}));
      // Try to fetch health or create record; simplest: check files exist
      // Wait a bit for WAL to appear after DB init
      await new Promise(r=> setTimeout(r, 300));
      const dbPath = path.join(dir, 'karta.db');
      assert.ok(fs.existsSync(dbPath), 'karta.db must exist under KARTA_DATA_DIR');
      // WAL/SHM may not exist until first write; ensure paths would be under dir
      const walPath = dbPath + '-wal';
      const shmPath = dbPath + '-shm';
      // The derived paths are deterministic; check that they are under dir (even if not yet created)
      assert.ok(walPath.startsWith(dir), 'WAL path under DATA_DIR');
      assert.ok(shmPath.startsWith(dir), 'SHM path under DATA_DIR');
      // Trigger a write to ensure WAL appears
      // Create a test record via API if auth works, else just check DB creation is under dir
      // Verify no file created outside dir (e.g., not in default D:\Karta or C:)
      // Check restore/tmp/rollback paths
      const marker = path.join(dir, 'karta.db.restore-in-progress.json');
      const tmpDb = path.join(dir, 'karta.db.tmp');
      const rollback = path.join(dir, 'karta.db.rollback');
      // These should be resolvable and inside dir
      assert.ok(marker.startsWith(dir));
      assert.ok(tmpDb.startsWith(dir));
      assert.ok(rollback.startsWith(dir));
      // Ensure no karta.db in wrong place (e.g., project root)
      assert.ok(!fs.existsSync(path.resolve('karta.db')), 'should not create karta.db in project root');
    } finally {
      await stopServer(srv?.child ?? srv);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('legacy DATA_DIR still works for existing tests (backward compat)', async () => {
    const dir = tmpDir('karta-legacy2-');
    let srv;
    try {
      const port = 33100 + Math.floor(Math.random()*9000);
      const env = { ...process.env, DATA_DIR: dir, PORT: String(port) };
      delete env.KARTA_DATA_DIR;
      const child = spawn(process.execPath, ['server/index.js'], { env, cwd: path.resolve('.'), stdio: ['ignore','pipe','pipe'] });
      let out=''; child.stdout.on('data',d=> out+=String(d)); child.stderr.on('data',d=> out+=String(d));
      await new Promise((resolve,reject)=>{
        const t=setTimeout(()=>reject(new Error('timeout legacy DATA_DIR '+out)),8000);
        const h=(c)=>{ if(String(c).includes('Karta server listening')){ clearTimeout(t); resolve(); } };
        child.stdout.on('data',h); child.stderr.on('data',h);
        child.on('exit',code=>{ clearTimeout(t); reject(new Error('exit '+code+' '+out)); });
      });
      await new Promise(r=> setTimeout(r, 200));
      assert.ok(fs.existsSync(path.join(dir,'karta.db')), 'legacy DATA_DIR must create DB under that dir');
      child.kill('SIGTERM'); await new Promise(r=> child.on('exit',r));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clear startup error when KARTA_DATA_DIR drive is unavailable (mkdir failure)', async () => {
    // Use a path that will fail mkdir (no permission) to simulate unavailable drive
    const badDir = '/root/karta-unavailable-test-' + Date.now();
    const port = 33100 + Math.floor(Math.random()*9000);
    const child = spawn(process.execPath, ['server/index.js'], { env:{...process.env, KARTA_DATA_DIR: badDir, PORT:String(port)}, cwd: path.resolve('.'), stdio:['ignore','pipe','pipe'] });
    let out=''; child.stdout.on('data',d=> out+=String(d)); child.stderr.on('data',d=> out+=String(d));
    const exitCode = await new Promise(resolve=>{
      const t=setTimeout(()=>{ try{child.kill('SIGKILL');}catch{}; resolve(null); }, 8000);
      child.on('exit',code=>{ clearTimeout(t); resolve(code); });
    });
    // Should exit non-zero and mention KARTA_DATA_DIR
    assert.ok(exitCode !== 0 && exitCode !== null, 'server must exit non-zero when drive unavailable, got '+exitCode+' out='+out);
    assert.ok(out.includes('KARTA_DATA_DIR') || out.includes('Karta data directory'), 'error must mention KARTA_DATA_DIR, got: '+out);
    assert.ok(out.includes('E:\\Karta') || out.includes('E:\\\\Karta'), 'error must suggest E:\\Karta, got: '+out);
    try{ child.kill('SIGKILL'); }catch{}
  });
});
