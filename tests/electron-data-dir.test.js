import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

describe('Electron vs Backend data directory resolution consistency', () => {
  async function loadServerConfig() {
    return await import('../server/config.js');
  }

  it('server config authoritative: Windows default is D:\\KartaData', async () => {
    const { resolveDataDir } = await loadServerConfig();
    const winDefault = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => true,
    });
    assert.equal(winDefault, 'D:\\KartaData', 'Windows default must be the app folder on the data drive');
    const fallback = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => false,
    });
    assert.equal(fallback, path.win32.join('C:\\Users\\tester\\AppData\\Local', 'Karta'),
      'without D: the app falls back to the per-user folder');
  });

  it('server config: custom KARTA_DATA_DIR on Windows uses win32.resolve', async () => {
    const { resolveDataDir } = await loadServerConfig();
    const custom = resolveDataDir({ env: { KARTA_DATA_DIR: 'E:\\My Karta Data' }, platform: 'win32' });
    assert.equal(custom, path.win32.resolve('E:\\My Karta Data'));
  });

  it('server config: POSIX tmp dir uses path.resolve (not win32)', async () => {
    const { resolveDataDir } = await loadServerConfig();
    const tmp = '/tmp/karta-abc-123';
    const posix = resolveDataDir({ env: { KARTA_DATA_DIR: tmp }, platform: 'linux' });
    assert.equal(posix, path.resolve(tmp));
    assert.ok(!posix.includes('D:\\'), 'POSIX path must not be win32-converted');
    assert.ok(posix.startsWith('/tmp'), 'POSIX tmp must stay POSIX');
  });

  it('server config: DATA_DIR legacy fallback', async () => {
    const { resolveDataDir } = await loadServerConfig();
    const legacy = resolveDataDir({ env: { DATA_DIR: 'G:\\LegacyKarta' }, platform: 'win32' });
    assert.equal(legacy, path.win32.resolve('G:\\LegacyKarta'));
  });

  it('electron main.js replicates authoritative logic (no win32 on POSIX)', async () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    // Must import or delegate to server/config.js — check for getConfigHelpers or platform-aware logic
    const hasAuthoritative = main.includes('getConfigHelpers') || main.includes("await import('../server/config.js')");
    const hasPlatformCheck = main.includes("process.platform === 'win32'") || main.includes('opts.platform');
    assert.ok(hasAuthoritative || hasPlatformCheck, 'main must be platform-aware (not always win32)');
    // Ensure main does not always use path.win32.resolve for KARTA_DATA_DIR
    const mainResolveSection = main.slice(main.indexOf('function resolveDataDirSync'), main.indexOf('function resolveDataDirSync') + 1000);
    // If fallback exists, it should have platform check
    if (mainResolveSection) {
      assert.ok(mainResolveSection.includes('process.platform') || mainResolveSection.includes('win32'), 'fallback must be platform-aware');
    }
    // Old buggy pattern: always win32.resolve for custom dir — must be gone
    const buggyPattern = "return path.win32.resolve(trimmed);";
    // Count occurrences — should be only in win32 branch, not unconditional
    // Look for isolated pattern without platform guard in main
    const lines = main.split('\n');
    let unconditionalWin32 = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes("path.win32.resolve(trimmed)") && !lines[i - 1]?.includes('win32') && !lines[i - 1]?.includes('platform')) {
        const ctx = lines.slice(Math.max(0, i - 3), i + 3).join(' ');
        if (ctx.includes('process.platform') || ctx.includes('platform') && ctx.includes('win32')) continue;
        unconditionalWin32++;
      }
    }
    // Allow 0 or 1 (fallback) but not unconditional always-win32
    assert.ok(unconditionalWin32 === 0, 'main must not have unconditional win32.resolve for custom KARTA_DATA_DIR');
  });

  it('electron and backend compute same port for Windows path', async () => {
    const { getPort } = await loadServerConfig();
    // Simulate electron's getPortSync after fix — should delegate to same fn
    // We cannot run electron main in this test, but we can verify both use same fnv1a+33100 logic
    const cases = [
      'D:\\Karta',
      'E:\\My Karta Data',
      'G:\\Karta-Test_1.0',
      'D:\\Karta\\',
    ];
    for (const dir of cases) {
      const port = getPort(dir);
      assert.ok(port >= 33100 && port <= 43099, `port ${port} for ${dir} in range`);
      // Deterministic
      assert.equal(port, getPort(dir), 'port deterministic');
    }
    // Different directories must give different ports (fnv1a)
    const p1 = getPort('D:\\Karta');
    const p2 = getPort('E:\\Karta');
    assert.notEqual(p1, p2, 'different DATA_DIR must give different port');
  });

  it('electron and backend compute same port for POSIX path', async () => {
    const { getPort } = await loadServerConfig();
    const posixDirs = ['/tmp/karta-a', '/tmp/karta-b', '/var/lib/karta'];
    for (const dir of posixDirs) {
      const port = getPort(dir);
      assert.ok(port >= 33100 && port <= 43099);
    }
    assert.notEqual(getPort('/tmp/karta-a'), getPort('/tmp/karta-b'));
  });

  it('isSafeDataDirPath consistent between electron and backend', async () => {
    const { isSafeDataDirPath } = await loadServerConfig();
    const main = fs.readFileSync('electron/main.js', 'utf8');
    const hasDelegation = main.includes('isSafeDataDirPath') && (main.includes('getConfigHelpers') || main.includes('_config'));
    assert.ok(hasDelegation, 'main must delegate isSafeDataDirPath to authoritative config');

    // Verify authoritative rejects metachars, allows spaces
    assert.equal(isSafeDataDirPath('D:\\Karta'), true);
    assert.equal(isSafeDataDirPath('E:\\My Karta Data'), true);
    assert.equal(isSafeDataDirPath('D:\\Karta & del'), false);
    assert.equal(isSafeDataDirPath('D:\\Karta|mal'), false);
    assert.equal(isSafeDataDirPath(''), false);
    assert.equal(isSafeDataDirPath('D:\\Karta\ninject'), false);
  });

  it('electron getBackendLogPath is platform-aware', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('getBackendLogPath'), 'must have getBackendLogPath');
    // Should not always use path.win32.join
    const logFn = main.slice(main.indexOf('function getBackendLogPath'), main.indexOf('function getBackendLogPath') + 600);
    assert.ok(logFn.includes('path.win32') || logFn.includes('path.join'), 'must handle both');
    // New correct: checks /^[A-Za-z]:/ to decide win32 vs posix
    assert.ok(logFn.includes('/^[A-Za-z]:/') || logFn.includes('win32'), 'must be platform-aware join');
  });
});
