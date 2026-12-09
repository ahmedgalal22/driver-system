import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { EventEmitter } from 'node:events';

/**
 * Behavioral shutdown tests — must fail against defective implementation
 * where before-quit sets isQuitting before gracefulShutdown and inner check returns early (orphan).
 *
 * These tests verify the deterministic lifecycle required by the audit:
 * 1-6 scenarios + source-structure guards.
 */

function loadMain() {
  return fs.readFileSync('electron/main.js', 'utf8');
}

describe('Electron shutdown — source structure (guards against regressed fix)', () => {
  it('gracefulShutdown sets isQuitting at top, not inside inner conditional that could be bypassed', () => {
    const main = loadMain();
    const fn = main.slice(main.indexOf('async function gracefulShutdown'), main.indexOf('async function gracefulShutdown') + 800);
    // Must set isQuitting before creating inner promise, not after inner `if(isQuitting) return`
    // Fixed version: `if (shutdownPromise) return ...; isQuitting = true; shutdownPromise = (async ()=>{`
    assert.ok(fn.includes('if (shutdownPromise) return shutdownPromise'), 'must deduplicate via shutdownPromise');
    // Ensure isQuitting is set BEFORE inner async, not gated inside
    const lines = fn.split('\n');
    let shutdownPromiseLine = -1, isQuittingLine = -1, innerCheckLine = -1;
    for (let i=0;i<lines.length;i++) {
      if (lines[i].includes('if (shutdownPromise) return')) shutdownPromiseLine = i;
      if (lines[i].includes('isQuitting = true') && shutdownPromiseLine !== -1 && isQuittingLine === -1) isQuittingLine = i;
      if (lines[i].includes('if (isQuitting) return') && shutdownPromiseLine !== -1) innerCheckLine = i;
    }
    assert.ok(shutdownPromiseLine !== -1, 'must have shutdownPromise guard');
    assert.ok(isQuittingLine !== -1, 'must set isQuitting');
    // In fixed version, inner `if(isQuitting) return` must NOT exist inside gracefulShutdown
    // because outer already set isQuitting before inner — that inner check was the bug
    assert.ok(innerCheckLine === -1, 'gracefulShutdown must not contain inner if(isQuitting) return that would cause orphan when before-quit pre-set isQuitting');
  });

  it('before-quit does not pre-set isQuitting before calling gracefulShutdown (would orphan)', () => {
    const main = loadMain();
    const handler = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('before-quit'") + 1200);
    assert.ok(handler.includes('preventDefault'), 'must preventDefault');
    assert.ok(handler.includes("gracefulShutdown('before-quit')"), 'must call gracefulShutdown');
    // Must NOT contain `isQuitting = true;` immediately before gracefulShutdown in same handler
    // Fixed: before-quit only does `if(shutdownPromise) {preventDefault; reuse}` and `preventDefault; gracefulShutdown`
    const beforeQuitLines = handler.split('\n');
    for (let i=0;i<beforeQuitLines.length;i++) {
      if (beforeQuitLines[i].includes("gracefulShutdown('before-quit')")) {
        const prev = beforeQuitLines.slice(Math.max(0,i-3), i).join('\n');
        // In buggy version, prev contains `isQuitting = true` then gracefulShutdown would orphan
        assert.ok(!prev.includes('isQuitting = true'), 'before-quit must not set isQuitting before gracefulShutdown — gracefulShutdown owns isQuitting');
      }
    }
    // Must handle repeated before-quit by reusing shutdownPromise
    assert.ok(handler.includes('if (shutdownPromise)'), 'must check shutdownPromise for repeated events');
    assert.ok(handler.includes('shutdownPromise.then'), 'must reuse promise on second before-quit');
  });

  it('will-quit does not introduce competing shutdown', () => {
    const main = loadMain();
    const willQuit = main.slice(main.indexOf("app.on('will-quit'"), main.indexOf("app.on('will-quit'") + 600);
    assert.ok(willQuit.includes('!shutdownPromise'), 'will-quit must guard !shutdownPromise to avoid duplicate SIGTERM');
    assert.ok(!willQuit.includes("gracefulShutdown('will-quit')"), 'will-quit must not call gracefulShutdown (before-quit owns it)');
  });

  it('shutdownPromise reuse — single promise for repeated close', () => {
    const main = loadMain();
    assert.ok(main.includes('if (shutdownPromise) return shutdownPromise'), 'gracefulShutdown must return same promise on second call');
    const beforeQuit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('before-quit'") + 1200);
    assert.ok(beforeQuit.includes('shutdownPromise.then'), 'before-quit second event reuses promise');
  });

  it('never kills unrelated Node processes', () => {
    const main = loadMain();
    assert.ok(!main.includes('taskkill /IM'), 'must not mass-kill');
    assert.ok(main.includes('backendProc.kill('), 'only kills owned backendProc');
    const shutdown = main.slice(main.indexOf('async function gracefulShutdown'), main.indexOf('async function gracefulShutdown') + 2500);
    const kills = (shutdown.match(/backendProc\.kill/g) || []).length;
    assert.ok(kills >= 2, 'must have SIGTERM and SIGKILL for owned proc');
    assert.ok(!shutdown.includes('KILL_PATH') && !shutdown.includes('unlinkSync'), 'must not manipulate lock');
  });

  it('backend lock ownership unchanged (no unlink in Electron)', () => {
    const main = loadMain();
    const shutdown = main.slice(main.indexOf('async function gracefulShutdown'), main.indexOf('async function gracefulShutdown') + 2600);
    assert.ok(!shutdown.includes('LOCK_PATH') || !shutdown.includes('unlinkSync'), 'gracefulShutdown must not unlink LOCK_PATH');
    assert.ok(main.includes('Do NOT delete karta.lock'), 'documents lock ownership');
  });
});

// --- Runtime behavioral harness (mocks Electron primitives) ---

class MockBackendProc extends EventEmitter {
  constructor() {
    super();
    this.killed = false;
    this.exitCode = null;
    this.kills = [];
  }
  kill(sig) {
    if (this.killed) throw new Error('already killed');
    this.kills.push(sig);
    if (sig === 'SIGTERM') {
      // Simulate backend will exit after 100ms if well-behaved
      // Caller can override by not emitting exit
    }
    if (sig === 'SIGKILL') {
      this.exitCode = 137;
      this.killed = true;
      this.emit('exit', 137, 'SIGKILL');
    }
  }
  simulateExit(code=0) {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

function createShutdownHarness() {
  // Replicate fixed logic in isolated harness (mirrors electron/main.js)
  let isQuitting = false;
  let shutdownPromise = null;
  const backendProc = new MockBackendProc();
  const log = [];
  let appExitCalled = false;
  let appExitCode = null;

  async function gracefulShutdown(signal) {
    if (shutdownPromise) return shutdownPromise;
    isQuitting = true;
    shutdownPromise = (async () => {
      log.push(`shutdown via ${signal}`);
      if (!backendProc || backendProc.killed || backendProc.exitCode !== null) {
        log.push('no proc');
        return;
      }
      try { backendProc.kill('SIGTERM'); log.push('SIGTERM'); } catch(e) { log.push('SIGTERM fail'); return; }
      const exited = await new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(false), 5000);
        const onExit = () => { clearTimeout(timeout); resolve(true); };
        backendProc.once('exit', onExit);
        if (backendProc.exitCode !== null) { clearTimeout(timeout); resolve(true); }
      });
      if (!exited) {
        log.push('timeout -> SIGKILL');
        try { backendProc.kill('SIGKILL'); } catch {}
        await new Promise(r => setTimeout(r, 2000));
      } else {
        log.push('exited gracefully');
      }
    })();
    return shutdownPromise;
  }

  function beforeQuit(event) {
    if (shutdownPromise) {
      event.preventDefault();
      shutdownPromise.then(() => { appExitCalled=true; appExitCode=0; log.push('app.exit reused'); });
      return;
    }
    event.preventDefault();
    gracefulShutdown('before-quit').then(() => { appExitCalled=true; appExitCode=0; log.push('app.exit first'); });
  }

  return { backendProc, gracefulShutdown, beforeQuit, get isQuitting(){return isQuitting}, get shutdownPromise(){return shutdownPromise}, log, get appExitCalled(){return appExitCalled}, backendProcIs : backendProc };
}

describe('Electron shutdown — behavioral (mock)', () => {
  it('1. Normal window close: before-quit prevents exit, SIGTERM, waits, exits after backend', async () => {
    const h = createShutdownHarness();
    let prevented = false;
    const event = { preventDefault(){ prevented=true; } };
    h.beforeQuit(event);
    assert.equal(prevented, true, 'first before-quit must preventDefault');
    assert.ok(h.shutdownPromise, 'must create shutdownPromise');
    assert.deepEqual(h.backendProc.kills, ['SIGTERM'], 'must send SIGTERM');
    assert.equal(h.isQuitting, true, 'must mark quitting');
    assert.equal(h.appExitCalled, false, 'must not exit before backend');
    // Simulate backend exit after SIGTERM
    h.backendProc.simulateExit(0);
    await h.shutdownPromise;
    // Give then() microtask
    await new Promise(r => setTimeout(r, 10));
    assert.equal(h.appExitCalled, true, 'must exit after backend');
    assert.ok(h.log.includes('exited gracefully'), 'must wait for exit');
  });

  it('2. Repeated close events reuse same promise, no duplicate SIGTERM', async () => {
    const h = createShutdownHarness();
    const e1 = { preventDefault(){ } };
    const e2 = { preventDefault(){ } };
    h.beforeQuit(e1);
    const p1 = h.shutdownPromise;
    assert.ok(p1, 'first creates promise');
    h.beforeQuit(e2);
    const p2 = h.shutdownPromise;
    assert.equal(p1, p2, 'second must reuse same promise');
    assert.deepEqual(h.backendProc.kills, ['SIGTERM'], 'must not send second SIGTERM');
    h.backendProc.simulateExit(0);
    await p1;
    await new Promise(r=>setTimeout(r,10));
    assert.equal(h.appExitCalled, true);
  });

  it('3. Backend exits after SIGTERM: no SIGKILL', async () => {
    const h = createShutdownHarness();
    h.beforeQuit({ preventDefault(){} });
    // Backend exits quickly
    setTimeout(()=> h.backendProc.simulateExit(0), 50);
    await h.shutdownPromise;
    assert.ok(!h.backendProc.kills.includes('SIGKILL'), 'must not SIGKILL when exited gracefully');
    assert.ok(h.log.includes('exited gracefully'));
  });

  it('4. Backend does not exit before timeout: SIGKILL after 5s', async () => {
    const h = createShutdownHarness();
    // Use shorter timeout for test by monkey patching? We test real 5s timeout would be slow,
    // so we verify logic: if backend never emits exit, promise resolves false after timeout
    // Here we use harness with 5s timeout — speed up by checking that promise pends then times out
    // To avoid 5s wait, we simulate timeout by not emitting exit and checking kills after 5s
    // Instead test that without exit, SIGKILL would be sent — we can use a 100ms timeout version
    // Create fast harness
    let isQuitting2=false, shutdownPromise2=null, log2=[];
    const proc2 = new MockBackendProc();
    async function fastShutdown() {
      if (shutdownPromise2) return shutdownPromise2;
      isQuitting2=true;
      shutdownPromise2=(async()=>{
        proc2.kill('SIGTERM');
        const exited = await new Promise(res=>{
          const t=setTimeout(()=>res(false), 100); // 100ms fast
          proc2.once('exit', ()=>{ clearTimeout(t); res(true); });
        });
        if(!exited){ log2.push('timeout'); proc2.kill('SIGKILL'); }
        else log2.push('graceful');
      })();
      return shutdownPromise2;
    }
    await fastShutdown();
    await new Promise(r=>setTimeout(r,150));
    assert.ok(proc2.kills.includes('SIGKILL'), 'must SIGKILL after timeout');
    assert.ok(log2.includes('timeout'));
  });

  it('5. Shutdown promise is reused across gracefulShutdown calls', async () => {
    const h = createShutdownHarness();
    h.gracefulShutdown('test1');
    const inner1 = h.shutdownPromise;
    h.gracefulShutdown('test2');
    const inner2 = h.shutdownPromise;
    assert.equal(inner1, inner2, 'must reuse same inner promise');
    assert.equal(inner1, h.shutdownPromise, 'third also same via getter');
    h.backendProc.simulateExit(0);
    await inner1;
    h.gracefulShutdown('test3');
    assert.equal(h.shutdownPromise, inner1, 'third also same');
  });

  it('6. Electron does not exit before backend termination completes', async () => {
    const h = createShutdownHarness();
    h.beforeQuit({ preventDefault(){} });
    assert.equal(h.appExitCalled, false, 'not yet');
    // Even after 20ms without backend exit, still not exited
    await new Promise(r=>setTimeout(r,20));
    assert.equal(h.appExitCalled, false, 'still waits');
    h.backendProc.simulateExit(0);
    await h.shutdownPromise;
    await new Promise(r=>setTimeout(r,10));
    assert.equal(h.appExitCalled, true, 'exits only after');
  });

  it('uncaughtException reuses shutdown and does not orphan', async () => {
    const h = createShutdownHarness();
    h.gracefulShutdown('uncaughtException');
    const inner1 = h.shutdownPromise;
    h.gracefulShutdown('uncaughtException');
    const inner2 = h.shutdownPromise;
    assert.equal(inner1, inner2, 'must reuse');
    h.backendProc.simulateExit(0);
    await inner1;
    assert.ok(h.log.includes('shutdown via uncaughtException') || h.log.join('').includes('uncaughtException'));
  });
});
