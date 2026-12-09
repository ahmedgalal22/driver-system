import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isHealthReady } from '../electron/health.js';
import fs from 'fs';

describe('Electron backend readiness — health check strictness', () => {
  it('HTTP 200 + ok:true → ready', () => {
    assert.equal(isHealthReady(true, { ok: true }), true);
  });
  it('HTTP 200 + ok:false → not ready (explicit false must not mark ready)', () => {
    assert.equal(isHealthReady(true, { ok: false }), false);
  });
  it('HTTP 200 + missing ok → not ready', () => {
    assert.equal(isHealthReady(true, {}), false);
    assert.equal(isHealthReady(true, { status: 'up' }), false);
    assert.equal(isHealthReady(true, null), false);
  });
  it('HTTP 200 + malformed JSON (null after catch) → not ready', () => {
    assert.equal(isHealthReady(true, null), false);
    assert.equal(isHealthReady(true, undefined), false);
    assert.equal(isHealthReady(true, 'not an object'), false);
  });
  it('Non-200 → not ready even with ok:true', () => {
    assert.equal(isHealthReady(false, { ok: true }), false);
    assert.equal(isHealthReady(false, { ok: false }), false);
    assert.equal(isHealthReady(false, {}), false);
  });
  it('Timeout when health never becomes ready (waitForBackendReady logic)', async () => {
    // Simulate waitForBackendReady with immediate timeout 50ms and 10ms poll that never returns true
    let isBackendReady = false;
    async function fakeWait(port, timeoutMs=50) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const resOk = false; // simulate non-200
        const json = { ok: true };
        if (isHealthReady(resOk, json)) { isBackendReady=true; return true; }
        await new Promise(r=>setTimeout(r,10));
      }
      return false;
    }
    const ready = await fakeWait(1234, 40);
    assert.equal(ready, false);
    assert.equal(isBackendReady, false);
  });

  it('production waitForBackendReady uses strict isHealthReady (source check)', () => {
    const main = fs.readFileSync('electron/main.js','utf8');
    assert.ok(main.includes("isHealthReady"), 'main must use isHealthReady helper');
    // Must not contain old loose check
    assert.ok(!main.includes("typeof j.ok === 'boolean'"), 'must not accept any boolean ok');
    assert.ok(main.includes("isHealthReady(res.ok"), 'must pass res.ok and json');
  });

  it('health helper imported from electron/health.js and used by production', async () => {
    const health = await import('../electron/health.js');
    assert.ok(typeof health.isHealthReady === 'function', 'health helper must be function');
    // Verify production file imports it
    const main = fs.readFileSync('electron/main.js','utf8');
    assert.ok(main.includes("from './health.js'") || main.includes('from \"./health.js\"'), 'main must import health helper');
  });
});
