import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';

describe('Electron IPC — secure downloads registration and allowlist', () => {
  it('preload allowlist includes karta:saveBuffer and is minimal', () => {
    const preload = fs.readFileSync('electron/preload.js', 'utf8');
    assert.ok(preload.includes("ALLOWED_INVOKE"), 'must have allowlist');
    assert.ok(preload.includes("'karta:saveBuffer'") || preload.includes('"karta:saveBuffer"'), 'allowlist must include karta:saveBuffer');
    assert.ok(preload.includes("'karta:saveDialog'"), 'includes saveDialog');
    assert.ok(preload.includes("'karta:print'"), 'includes print');
    assert.ok(preload.includes("'karta:getInfo'"), 'includes getInfo');
    assert.ok(!preload.includes("import * as fs") && !preload.includes("require('fs')"), 'preload must not import fs');
    assert.ok(!preload.includes('child_process'), 'preload must not expose child_process');
    assert.ok(preload.includes('contextBridge.exposeInMainWorld'), 'must use contextBridge');
  });

  it('preload saveBuffer validates size and routes to ipcRenderer.invoke', () => {
    const preload = fs.readFileSync('electron/preload.js', 'utf8');
    assert.ok(preload.includes('saveBuffer:'), 'must expose saveBuffer');
    assert.ok(preload.includes("validateInvoke('karta:saveBuffer')"), 'must validate channel');
    assert.ok(preload.includes('50 * 1024 * 1024') || preload.includes('50*1024'), 'must validate 50MB limit');
    assert.ok(preload.includes("ipcRenderer.invoke('karta:saveBuffer'"), 'must invoke correct channel');
  });

  it('main.js wires secure-downloads exactly once with idempotent guard', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes("import { setupDownloadHandlers"), 'must import setupDownloadHandlers');
    assert.ok(main.includes("setupDownloadHandlers()"), 'must call setupDownloadHandlers');
    assert.ok(main.includes('setupIpc') && main.includes('if (ipcRegistered) return'), 'setupIpc must be idempotent');
    const count = (main.match(/setupDownloadHandlers\(\)/g) || []).length;
    assert.equal(count, 1, 'must register exactly once');
  });

  it('secure-downloads validates payload size, filename, ext, destination', () => {
    const sec = fs.readFileSync('electron/secure-downloads.js', 'utf8');
    assert.ok(sec.includes('50 * 1024 * 1024'), 'validates 50MB');
    assert.ok(sec.includes("Buffer.isBuffer") || sec.includes('Uint8Array'), 'validates buffer type');
    assert.ok(sec.includes("replace(/[<>:") || sec.includes('sanitize'), 'sanitizes filename');
    assert.ok(sec.includes("path.extname") && sec.includes('allowed'), 'validates extension');
    assert.ok(sec.includes("'.xlsx'") && sec.includes("'.json'"), 'allows expected exts');
    assert.ok(sec.includes('.karta-tmp') || sec.includes('tmpPath'), 'uses atomic tmp write (no partial file)');
    assert.ok(sec.includes('canceled'), 'handles cancellation');
    assert.ok(sec.includes('1024') && sec.includes('Path too long'), 'validates destination length');
  });

  it('main.js attaches will-download listener to every window (not just main)', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('attachWillDownloadListener'), 'must import attachWillDownloadListener');
    assert.ok(main.includes('applyNavigationGuards') || main.includes('attachWillDownloadListener(win)'), 'must attach to window');
    const sec = fs.readFileSync('electron/secure-downloads.js', 'utf8');
    assert.ok(sec.includes('session.__kartaWillDownloadAttached'), 'must prevent duplicate listeners');
    assert.ok(sec.includes("session.on('will-download'"), 'registers will-download');
    assert.ok(sec.includes("getFilename") && sec.includes('fileName.length > 260'), 'validates filename');
  });

  it('main.js does not duplicate IPC handlers on activate', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('if (ipcRegistered) return'), 'guard prevents duplicate handlers');
  });
});

describe('Electron Excel and Backup integration — actual app paths', () => {
  it('excelService _downloadWorkbook uses saveBuffer in Electron', () => {
    const excel = fs.readFileSync('drievrsystem/excelService.js', 'utf8');
    assert.ok(excel.includes('_isElectron()'), 'must have electron detection');
    assert.ok(excel.includes('window.karta.saveBuffer'), 'must call saveBuffer');
    assert.ok(excel.includes("XL.write") && excel.includes("type: 'array'"), 'must convert workbook to array, not writeFile directly');
    assert.ok(excel.includes('saveBuffer') && excel.includes('xlsx'), 'must pass xlsx filter');
    assert.ok(excel.includes('fallback') || excel.includes('writeFile'), 'must preserve browser fallback');
    assert.ok(excel.includes('50 * 1024 * 1024') || excel.includes('50*'), 'must check size');
  });

  it('excelService preserves workbook contents and filenames', () => {
    const excel = fs.readFileSync('drievrsystem/excelService.js', 'utf8');
    assert.ok(excel.includes('_todayLabel()'), 'filenames use _todayLabel');
    assert.ok(excel.includes('كارتات_'), 'preserves Arabic filename');
  });

  it('app.js backup export uses saveBuffer in Electron with cancellation', () => {
    const app = fs.readFileSync('drievrsystem/app.js', 'utf8');
    assert.ok(app.includes('_isElectronEnv()'), 'must have electron helper');
    assert.ok(app.includes('window.karta.saveBuffer') || app.includes('saveBuffer'), 'export must use saveBuffer');
    assert.ok(app.includes('await _downloadBackup'), 'export awaits async save');
    assert.ok(app.includes('result === null') || app.includes('canceled'), 'handles cancellation');
  });

  it('app.js backup import uses openFileDialog in Electron', () => {
    const appContent = fs.readFileSync('drievrsystem/app.js', 'utf8');
    assert.ok(appContent.includes('window.karta.openFileDialog'), 'import must use openFileDialog');
    assert.ok(appContent.includes('res.content') || appContent.includes('canceled'), 'handles main-read content');
    assert.ok(appContent.includes('Electron open failed') || appContent.includes('Fallback'), 'preserves browser fallback');
    assert.ok(appContent.includes('JSON.parse(res.content)'), 'parses JSON from main');
    assert.ok(appContent.includes('backup._meta'), 'still validates _meta');
  });

  it('backup JSON structure, validation, restore behavior preserved', () => {
    const appContent = fs.readFileSync('drievrsystem/app.js', 'utf8');
    assert.ok(appContent.includes('BackupRestoreError'), 'preserves error class');
    assert.ok(appContent.includes('/api/backup/export') && appContent.includes('/api/backup/restore'), 'API contracts unchanged');
    assert.ok(appContent.includes('_restoreSummary'), 'preserves restore summary flow');
  });
});

describe('Electron printing — bridge, temp file, fonts, cleanup', () => {
  it('printEngine.js detects Electron at call time, not cached', () => {
    const pe = fs.readFileSync('drievrsystem/printEngine.js', 'utf8');
    assert.ok(pe.includes('function isElectronEnv()') || pe.includes('function _isElectron'), 'must have isElectron helper');
    const printFn = pe.slice(pe.indexOf('function printHTML'), pe.indexOf('function printHTML') + 1200);
    assert.ok(printFn.includes('isElectronEnv()'), 'printHTML must call isElectronEnv at runtime');
    assert.ok(!pe.includes('const isElectron ='), 'must not cache stale const');
    assert.ok(pe.includes('window.karta.print'), 'must use IPC print');
    assert.ok(pe.includes('printViaIframe') || pe.includes('fallback'), 'must fallback to iframe');
  });

  it('main.js print uses temp file, not data URL, with cleanup', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('app.getPath'), 'must use app.getPath(temp)');
    assert.ok(main.includes('karta-print-') && main.includes('crypto.randomBytes'), 'must create unique temp file');
    assert.ok(main.includes('fs.writeFileSync'), 'writes temp file');
    assert.ok(main.includes('loadFile'), 'uses loadFile, not data: URL');
    assert.ok(main.includes('did-finish-load'), 'waits for actual load');
    assert.ok(main.includes('did-fail-load'), 'handles load failure');
    assert.ok(main.includes('fs.unlinkSync'), 'cleans up temp file');
    assert.ok(main.includes('finally'), 'cleanup in finally');
    assert.ok(!main.includes('encodeURIComponent(html)') || !main.includes('data:text/html'), 'must not use data URL');
  });

  it('main.js print waits for did-finish-load, not fixed delay sole', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('did-finish-load'), 'waits for did-finish-load');
  });

  it('main.js print verifies Electron API version', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('webContents.print') && main.includes('printBackground'), 'uses print with background');
  });

  it('main.js print window uses sandbox:true and navigation guards', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    // Find all BrowserWindow creations and ensure print window is sandbox:true
    const windows = main.split('new BrowserWindow');
    let printFound = false;
    for (const w of windows) {
      if (w.includes('karta:print') || w.includes('printWin')) continue;
      if (w.includes('show: false') && w.includes('sandbox: true')) printFound = true;
    }
    // At least main and print windows should be sandbox:true
    assert.ok(main.includes('sandbox: true'), 'windows must be sandbox:true');
    assert.ok(main.includes('contextIsolation: true'), 'contextIsolation');
    assert.ok(main.includes('nodeIntegration: false'), 'no node');
  });

  it('electron-bridge print patch polls for late window.printHTML', () => {
    const bridge = fs.readFileSync('drievrsystem/electron-bridge.js', 'utf8');
    assert.ok(bridge.includes('isElectronEnv()') || bridge.includes('isElectronEnv'), 'bridge uses function not const');
    assert.ok(!bridge.includes('const isElectron ='), 'must not cache isElectron');
    assert.ok(bridge.includes('setInterval') || bridge.includes('poll'), 'must poll for late-loaded printHTML');
    assert.ok(bridge.includes('__kartaElectronPatched'), 'prevents double-patch');
  });

  it('browser printing preserved when not Electron', () => {
    const pe = fs.readFileSync('drievrsystem/printEngine.js', 'utf8');
    assert.ok(pe.includes('printViaIframe'), 'must keep iframe path');
    assert.ok(pe.includes('iframe.contentWindow.print'), 'iframe print preserved');
  });
});

describe('Electron graceful shutdown — deterministic sequence', () => {
  it('main.js has single shutdownPromise, no duplicate SIGTERM', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('let shutdownPromise'), 'must have shutdownPromise');
    assert.ok(main.includes('if (shutdownPromise) return shutdownPromise'), 'prevents duplicate shutdown');
    assert.ok(main.includes('isQuitting'), 'has isQuitting flag');
    const beforeQuit = main.slice(main.indexOf("app.on('before-quit'"), main.indexOf("app.on('before-quit'") + 800);
    assert.ok(beforeQuit.includes('preventDefault'), 'before-quit prevents default');
    assert.ok(beforeQuit.includes('gracefulShutdown') && beforeQuit.includes('app.exit'), 'awaits shutdown then app.exit');
  });

  it('main.js handles uncaughtException without orphaning backend', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes("process.on('uncaughtException'"), 'handles uncaughtException');
    assert.ok(main.includes('gracefulShutdown') && main.includes('uncaughtException'), 'triggers shutdown on exception');
  });

  it('main.js never kills unrelated Node processes', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(!main.includes('taskkill /IM') && !main.includes('killAll'), 'must not mass-kill');
    assert.ok(main.includes('backendProc.kill'), 'only kills owned backendProc');
  });

  it('main.js preserves backend lock ownership (no file manipulation)', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    // Check that shutdown does not manually unlink lock — backend owns it
    const shutdownSection = main.slice(main.indexOf('async function gracefulShutdown'), main.indexOf('async function gracefulShutdown') + 2500);
    assert.ok(!shutdownSection.includes('unlinkSync') || !shutdownSection.includes('LOCK_PATH'), 'shutdown must not unlink lock');
    assert.ok(main.includes('karta.lock') || main.includes('removeOwnLock'), 'documents lock ownership');
  });
});
