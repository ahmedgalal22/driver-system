import { app, BrowserWindow, dialog, ipcMain, shell, Menu } from 'electron';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { setupDownloadHandlers, attachWillDownloadListener } from './secure-downloads.js';
import { isHealthReady } from './health.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Single-instance lock — must be first ---
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      win.show();
    }
  });
}

// --- App metadata ---
app.setAppUserModelId('com.karta.driver-system');
const APP_NAME = 'نظام السائقين';
const APP_VERSION = app.getVersion();

// --- Reuse authoritative config helpers via import (authoritative = server/config.js)
// We cannot use static import before app ready due to potential side; use dynamic + fallback
let _config = null;
async function getConfigHelpers() {
  if (_config) return _config;
  try {
    _config = await import('../server/config.js');
    return _config;
  } catch (e) {
    // Fallback to embedded copy (should not happen, but ensures startup)
    console.warn('[main] failed to import server/config.js, using fallback', e.message);
    _config = {
      resolveDataDir: (opts = {}) => {
        const env = opts.env ?? process.env;
        const platform = opts.platform ?? process.platform;
        const raw = env.KARTA_DATA_DIR ?? env.DATA_DIR;
        if (raw != null && String(raw).trim() !== '') {
          const trimmed = String(raw).trim();
          if (platform === 'win32') return path.win32.resolve(trimmed);
          return path.resolve(trimmed);
        }
        // Same rule as server/config.js: the app's own folder, never a shared D:\Karta.
        // This fallback only runs when importing server/config.js failed, so it does not
        // look for an adoptable legacy database; the server does that itself.
        if (platform === 'win32') {
          // The app's own folder on a data drive, with the per-user folder as the
          // fallback when D: is missing. This path only runs when importing
          // server/config.js failed; the server resolves the folder again itself.
          try { if (fs.existsSync('D:\\')) return 'D:\\KartaData'; } catch {}
          const base = env.LOCALAPPDATA && String(env.LOCALAPPDATA).trim()
            ? path.win32.resolve(String(env.LOCALAPPDATA).trim())
            : path.win32.join(os.homedir(), 'AppData', 'Local');
          return path.win32.join(base, 'Karta');
        }
        return 'D:\\Karta';
      },
      getPort: (dataDir) => {
        // minimal fallback: will be overridden by server import
        let h = 0x811c9dc5;
        const norm = dataDir.replace(/\/+$/,'').replace(/\\+$/,'').toLowerCase();
        for (let i=0;i<norm.length;i++) h ^= norm.charCodeAt(i), h = Math.imul(h, 0x01000193);
        return 33100 + ((h >>> 0) % 10000);
      },
      isSafeDataDirPath: (p) => {
        if (typeof p !== 'string') return false;
        const t = p.trim();
        if (t === '') return false;
        if (t.length > 260) return false;
        if (/[\x00-\x1F\x7F]/.test(t)) return false;
        if (/[&|<>^"'`%;$()\[\]{}*?]/.test(t)) return false;
        return true;
      },
    };
    return _config;
  }
}

// Helpers that delegate to authoritative config (sync wrappers after init)
// For synchronous calls before async import, we provide inline fallback that will be corrected at runtime
// Why the app ended up in the folder it uses (for example "D: is not available,
// using the per-user folder"). Written to the log, never shown as a dialog.
let dataDirNotice = '';

function resolveDataDirSync() {
  // Try to use imported config if available, else fallback
  if (_config && _config.resolveDataDir) {
    return _config.resolveDataDir({ log: (m) => { dataDirNotice = String(m); console.warn(m); } });
  }
  const raw = process.env.KARTA_DATA_DIR ?? process.env.DATA_DIR;
  if (raw != null && String(raw).trim() !== '') {
    const trimmed = String(raw).trim();
    // Use win32 on Windows, posix otherwise — authoritative behavior
    if (process.platform === 'win32') return path.win32.resolve(trimmed);
    return path.resolve(trimmed);
  }
  if (process.platform === 'win32') {
    try { if (fs.existsSync('D:\\')) return 'D:\\KartaData'; } catch {}
    const base = process.env.LOCALAPPDATA && String(process.env.LOCALAPPDATA).trim()
      ? path.win32.resolve(String(process.env.LOCALAPPDATA).trim())
      : path.win32.join(os.homedir(), 'AppData', 'Local');
    return path.win32.join(base, 'Karta');
  }
  return 'D:\\Karta';
}
function isSafeDataDirPathSync(p) {
  if (_config && _config.isSafeDataDirPath) return _config.isSafeDataDirPath(p);
  if (typeof p !== 'string') return false;
  const t = p.trim();
  if (t === '') return false;
  if (t.length > 260) return false;
  if (/[\x00-\x1F\x7F]/.test(t)) return false;
  if (/[&|<>^"'`%;$()\[\]{}*?]/.test(t)) return false;
  return true;
}
function getPortSync(dataDir) {
  if (_config && _config.getPort) return _config.getPort(dataDir);
  // fallback fnv1a
  let h = 0x811c9dc5;
  const norm = (process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(dataDir) ? path.win32.resolve(dataDir) : path.resolve(dataDir)).replace(/\/+$/,'').replace(/\\+$/,'').toLowerCase();
  for (let i=0;i<norm.length;i++) { h ^= norm.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return 33100 + ((h >>> 0) % 10000);
}

// --- Resolve paths correctly in dev vs packaged ---
function getBackendRoot() {
  if (app.isPackaged) {
    const packagedBackend = path.join(process.resourcesPath, 'backend');
    if (fs.existsSync(packagedBackend)) return packagedBackend;
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked');
    if (fs.existsSync(path.join(unpacked, 'server', 'index.js'))) return unpacked;
    return app.getAppPath();
  }
  return path.resolve(__dirname, '..');
}

function getNodeBinaryPath() {
  if (app.isPackaged) {
    const sidecar = path.join(process.resourcesPath, 'node', 'node.exe');
    if (fs.existsSync(sidecar)) return sidecar;
    // Packaged must have sidecar — no fallback to process.execPath
    return null;
  }
  const devSidecar = path.resolve(__dirname, '..', 'resources', 'node', 'node.exe');
  if (fs.existsSync(devSidecar)) return devSidecar;
  return process.execPath; // dev fallback to system Node 22.22.3
}

function getBackendEntryPath() {
  const root = getBackendRoot();
  return path.join(root, 'server', 'index.js');
}

function getAppIconPath() {
  const candidates = [
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, 'icon.ico'),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return undefined;
}

let mainWindow = null;
let backendProc = null;
let backendPort = null;
let backendDataDir = null;
let isQuitting = false;
let isBackendReady = false;
let backendLogStream = null;
// Last output from the backend process, so a startup refusal can be shown to the
// user in its own words instead of a generic "the server stopped" box.
let backendStderrTail = '';
let shutdownPromise = null;

// --- Backend lifecycle ---
function getBackendLogPath() {
  const dir = backendDataDir || resolveDataDirSync();
  // Platform-aware join: if dir looks like Windows path, use win32, else posix
  if (/^[A-Za-z]:[\\/]/.test(dir)) return path.win32.join(dir, 'karta-electron.log');
  return path.join(dir, 'karta-electron.log');
}

function validateSidecarOrFail(nodeBin) {
  if (!nodeBin) {
    const msg = `ملف Node.js المضمن مفقود (resources/node/node.exe)\\n\\nالمسار المتوقع: ${path.join(process.resourcesPath, 'node', 'node.exe')}\\n\\nأعد تثبيت التطبيق من Karta-Setup الرسمي.`;
    dialog.showErrorBox('خطأ - نظام السائقين - ملف التشغيل مفقود', msg);
    return false;
  }
  // Verify version exactly v22.22.3 when file exists (skip in test where sidecar is Electron)
  // In dev with fallback to process.execPath, still check if that fallback is 22.22.3
  try {
    // Only verify if file looks like sidecar (not Electron binary)
    if (nodeBin.endsWith('node.exe')) {
      const result = spawnSync(nodeBin, ['-v'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      if (result.error) {
        // Could not execute - show error only if packaged
        if (app.isPackaged) {
          dialog.showErrorBox('خطأ - نظام السائقين', `تعذر التحقق من إصدار Node.js:\\n${result.error.message}\\n\\n${nodeBin}`);
          return false;
        }
      } else if (result.stdout) {
        const ver = String(result.stdout).trim();
        if (ver && ver !== 'v22.22.3') {
          const msg = `إصدار Node.js غير صحيح: ${ver}\\nالمطلوب: v22.22.3\\n\\nالمسار: ${nodeBin}\\n\\nأعد تثبيت التطبيق.`;
          dialog.showErrorBox('خطأ - نظام السائقين - إصدار غير صحيح', msg);
          if (app.isPackaged) return false;
        }
      }
    }
  } catch (e) {
    if (app.isPackaged) {
      dialog.showErrorBox('خطأ - نظام السائقين', `فشل التحقق من Node.js:\\n${e.message}`);
      return false;
    }
  }
  return true;
}

async function startBackend() {
  // Ensure config helpers loaded
  await getConfigHelpers();
  backendDataDir = resolveDataDirSync();
  if (!isSafeDataDirPathSync(backendDataDir)) {
    const msg = `مسار البيانات غير آمن أو يحتوي على رموز محظورة:\\n${backendDataDir}\\nالأحرف المحظورة: & | < > ^ " ' % ! \` ; $ ( ) [ ] { } * ?\\nاستخدم مسارًا بسيطًا مثل D:\\KartaData أو مسارًا على قرص آخر بدون رموز`;
    dialog.showErrorBox('خطأ - نظام السائقين - مسار غير آمن', msg);
    app.quit();
    return null;
  }

  // Port from authoritative config
  backendPort = _config ? _config.getPort(backendDataDir) : getPortSync(backendDataDir);
  if (process.env.PORT) backendPort = Number(process.env.PORT);

  const backendEntry = getBackendEntryPath();
  const nodeBin = getNodeBinaryPath();

  if (!validateSidecarOrFail(nodeBin)) {
    app.quit();
    return null;
  }

  if (!fs.existsSync(backendEntry)) {
    dialog.showErrorBox('خطأ - نظام السائقين', `تعذر العثور على ملفات الخادم:\\n${backendEntry}\\n\\nأعد تثبيت التطبيق.`);
    app.quit();
    return null;
  }

  try { fs.mkdirSync(backendDataDir, { recursive: true }); } catch {}

  try {
    const logPath = getBackendLogPath();
    const logDir = /^[A-Za-z]:[\\/]/.test(logPath) ? path.win32.dirname(logPath) : path.dirname(logPath);
    try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
    backendLogStream = fs.createWriteStream(logPath, { flags: 'a' });
    backendLogStream.write(`\n[${new Date().toISOString()}] Electron ${APP_VERSION} starting backend node=${nodeBin} entry=${backendEntry} dataDir=${backendDataDir} port=${backendPort}\n`);
    if (dataDirNotice) backendLogStream.write(`${dataDirNotice}\n`);
  } catch {}

  const env = {
    ...process.env,
    KARTA_DATA_DIR: backendDataDir,
    PORT: String(backendPort),
    NODE_ENV: process.env.NODE_ENV || 'production',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const cwd = getBackendRoot();

  try {
    backendProc = spawn(nodeBin, [backendEntry], {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (e) {
    const msg = `فشل تشغيل الخادم (لا يمكن بدء العملية):\\n${e.message}\\n\\nالملف: ${nodeBin}\\nالمسار: ${backendEntry}`;
    dialog.showErrorBox('خطأ - نظام السائقين', msg);
    app.quit();
    return null;
  }

  backendProc.stdout?.on('data', (data) => {
    const text = String(data);
    try { backendLogStream?.write(text); } catch {}
    console.log(`[backend] ${text.trimEnd()}`);
  });
  backendProc.stderr?.on('data', (data) => {
    const text = String(data);
    backendStderrTail = (backendStderrTail + text).slice(-4000);
    try { backendLogStream?.write(text); } catch {}
    console.error(`[backend] ${text.trimEnd()}`);
  });
  backendProc.on('error', (err) => {
    const msg = `فشل تشغيل الخادم:\\n${err.message}\\n\\nNode: ${nodeBin}\\nEntry: ${backendEntry}\\nDATA_DIR: ${backendDataDir}`;
    dialog.showErrorBox('خطأ - نظام السائقين', msg);
    app.quit();
  });
  backendProc.on('exit', (code, signal) => {
    const logMsg = `[backend] exited code=${code} signal=${signal} quitting=${isQuitting}\n`;
    try { backendLogStream?.write(logMsg); } catch {}
    console.log(logMsg.trim());
    if (!isQuitting && code !== 0 && code !== null) {
      const lastLine = backendStderrTail.split('\n').map(l=>l.trim()).filter(Boolean).pop() || '';
      const reason = lastLine.replace(/^\[startup\]\s*/, '');
      // Exit code 3 is the backend refusing to touch a database it cannot safely open.
      const isDataRefusal = code === 3 && reason !== '';
      const title = isDataRefusal ? 'خطأ - نظام السائقين - مشكلة في قاعدة البيانات' : 'خطأ - نظام السائقين - توقف الخادم';
      const detail = isDataRefusal
        ? `${reason}\n\nمسار البيانات: ${backendDataDir}\nالسجل الكامل: ${getBackendLogPath()}\n\nالتطبيق هيتقفل. مافيش أي بيانات اتمسحت.`
        : `توقف الخادم بشكل غير متوقع (رمز ${code}).${reason ? `\n\nآخر رسالة من الخادم:\n${reason}` : ''}\n\nراجع السجل: ${getBackendLogPath()}\n\nسيتم إغلاق التطبيق. أعد تشغيله.`;
      try { backendLogStream?.end(); } catch {}
      dialog.showErrorBox(title, detail);
      isQuitting = true;
      try { backendProc?.kill(); } catch {}
      app.quit();
    }
  });

  return backendProc;
}

async function waitForBackendReady(port, timeoutMs = 30000) {
  const start = Date.now();
  const url = `http://127.0.0.1:${port}/api/health`;
  while (Date.now() - start < timeoutMs) {
    try {
      const controller = new AbortController();
      const to = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: controller.signal });
      clearTimeout(to);
      if (isHealthReady(res.ok, await res.json().catch(() => null))) {
        isBackendReady = true;
        return true;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

function applyNavigationGuards(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.hostname === '127.0.0.1' && Number(u.port) === backendPort) {
        return { action: 'allow' };
      }
    } catch {}
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = `http://127.0.0.1:${backendPort}`;
    if (!url.startsWith(allowedOrigin) && url !== 'about:blank' && !url.startsWith('file://')) {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        event.preventDefault();
        shell.openExternal(url);
      } else if (!url.startsWith(allowedOrigin)) {
        event.preventDefault();
      }
    }
    // Block file:// navigation in main window (only print temp files use file:// in separate window)
    if (url.startsWith('file://') && win === mainWindow) {
      event.preventDefault();
    }
  });
  // Attach download listener exactly once per window session
  attachWillDownloadListener(win);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 600,
    title: APP_NAME,
    show: false,
    backgroundColor: '#ffffff',
    icon: getAppIconPath(),
    webPreferences: {
      partition: 'persist:karta-main',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      enableWebSQL: false,
      allowRunningInsecureContent: false,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  if (app.isPackaged) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'fileMenu', submenu: [{ role: 'quit', label: 'إغلاق' }] },
      { role: 'editMenu' },
      { role: 'viewMenu', submenu: [{ role: 'reload', label: 'إعادة تحميل' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
      { role: 'help', submenu: [{ label: `عن ${APP_NAME}`, click: () => dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: `${APP_NAME} v${APP_VERSION}\nالبيانات: ${backendDataDir}\nالمنفذ: ${backendPort}`, buttons: ['حسناً'] }) }] },
    ]));
  }

  win.on('ready-to-show', () => win.show());
  applyNavigationGuards(win);
  return win;
}

// --- IPC handlers (minimal, validated) ---
let ipcRegistered = false;
function setupIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  // Wire secure download handlers exactly once
  setupDownloadHandlers();

  ipcMain.handle('karta:getInfo', () => {
    return {
      dataDir: backendDataDir,
      port: backendPort,
      expectedOrigin: `http://127.0.0.1:${backendPort}`,
      version: APP_VERSION,
      isPackaged: app.isPackaged,
    };
  });

  // Printing via secure temp file (avoid data: URL limits)
  ipcMain.handle('karta:print', async (event, html) => {
    if (typeof html !== 'string') throw new Error('Invalid print HTML');
    if (html.length === 0) throw new Error('Empty print content');
    if (html.length > 5 * 1024 * 1024) throw new Error('Print content too large');
    if (!html.includes('<html') && !html.includes('<!doctype') && !html.includes('<body')) {
      throw new Error('Invalid print document');
    }
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (!senderWin) throw new Error('No window');

    // Create temp file securely
    const tmpDir = app.getPath('temp');
    const tmpFile = path.join(tmpDir, `karta-print-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.html`);
    let tempCreated = false;
    let printWin = null;
    try {
      fs.writeFileSync(tmpFile, html, 'utf8');
      tempCreated = true;

      printWin = new BrowserWindow({
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          enableWebSQL: false,
          webSecurity: true,
        },
      });
      // Apply same navigation guards to hidden print window
      printWin.webContents.setWindowOpenHandler(({ url }) => {
        // Print window should not navigate anywhere
        return { action: 'deny' };
      });
      printWin.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith('file://')) e.preventDefault();
      });

      await printWin.loadFile(tmpFile);

      // Wait for actual document load, not fixed delay
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Print load timeout')), 5000);
        printWin.webContents.once('did-finish-load', () => {
          clearTimeout(timeout);
          resolve();
        });
        printWin.webContents.once('did-fail-load', (e, code, desc) => {
          clearTimeout(timeout);
          reject(new Error(`Print load failed: ${desc} (${code})`));
        });
      });

      // Small delay for fonts to render (Cairo webfonts) — not sole mechanism
      await new Promise(r => setTimeout(r, 300));

      // Use Promise API if available, fallback to callback
      if (typeof printWin.webContents.print === 'function') {
        try {
          // Electron 38: webContents.print(options) returns Promise
          const result = printWin.webContents.print({ silent: false, printBackground: true });
          if (result && typeof result.then === 'function') {
            await result;
            return { success: true };
          }
        } catch {}
        // Fallback to callback style
        const printed = await new Promise((resolve) => {
          printWin.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
            if (!success) console.error('[print] failed:', failureReason);
            resolve(success);
          });
        });
        return { success: printed };
      }
      return { success: false };
    } catch (e) {
      throw e;
    } finally {
      try { if (printWin && !printWin.isDestroyed()) printWin.close(); } catch {}
      if (tempCreated) {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    }
  });

  ipcMain.handle('karta:saveDialog', async (event, opts) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('No window');
    if (opts && typeof opts !== 'object') throw new Error('Invalid options');
    const defaults = {
      title: 'حفظ الملف',
      defaultPath: (opts && typeof opts.defaultPath === 'string' && opts.defaultPath.length < 260) ? opts.defaultPath : 'karta-export.xlsx',
      filters: Array.isArray(opts?.filters) ? opts.filters.slice(0, 5) : [{ name: 'Excel', extensions: ['xlsx'] }, { name: 'JSON', extensions: ['json'] }],
    };
    defaults.filters = defaults.filters.map(f => ({
      name: String(f.name).slice(0, 50).replace(/[<>:\"/\\|?*]/g, ''),
      extensions: (Array.isArray(f.extensions) ? f.extensions : []).map(ext => String(ext).replace(/[^a-z0-9]/gi, '').slice(0, 10)).filter(Boolean).slice(0, 5),
    })).filter(f => f.extensions.length > 0);

    const res = await dialog.showSaveDialog(win, {
      title: defaults.title,
      defaultPath: defaults.defaultPath,
      filters: defaults.filters,
    });
    return res;
  });

  ipcMain.handle('karta:showInFolder', async (event, filePath) => {
    if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 1024) throw new Error('Invalid path');
    if (!fs.existsSync(filePath)) throw new Error('File not found');
    shell.showItemInFolder(filePath);
    return { success: true };
  });

  ipcMain.handle('karta:openFileDialog', async (event, opts) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('No window');
    const res = await dialog.showOpenDialog(win, {
      title: (opts && opts.title) ? String(opts.title).slice(0, 100) : 'اختر ملف النسخة الاحتياطية',
      filters: [{ name: 'Backup', extensions: ['json'] }, { name: 'All Files', extensions: ['*'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const fp = res.filePaths[0];
    if (fp.length > 1024) throw new Error('Path too long');
    let content = null;
    try {
      const stat = fs.statSync(fp);
      if (stat.size > 20 * 1024 * 1024) throw new Error('File too large (max 20MB)');
      content = fs.readFileSync(fp, 'utf8');
      JSON.parse(content);
    } catch (e) {
      throw new Error(`Failed to read backup: ${e.message}`);
    }
    return { canceled: false, filePath: fp, content };
  });
}

// --- App lifecycle ---
let readyLockAcquired = false;

async function createMainWindowWithBackend() {
  await getConfigHelpers();
  backendDataDir = resolveDataDirSync();
  backendPort = _config ? _config.getPort(backendDataDir) : getPortSync(backendDataDir);
  if (process.env.PORT) backendPort = Number(process.env.PORT);

  const expectedOrigin = `http://127.0.0.1:${backendPort}`;

  const backend = await startBackend();
  if (!backend) return;

  const ready = await waitForBackendReady(backendPort, 30000);
  if (!ready) {
    let logSnippet = '';
    try {
      const logPath = getBackendLogPath();
      if (fs.existsSync(logPath)) {
        const content = fs.readFileSync(logPath, 'utf8');
        logSnippet = content.slice(-2000);
      }
    } catch {}
    const msg = `فشل تشغيل الخادم خلال 30 ثانية.\nالرابط: ${expectedOrigin}\nالمنفذ: ${backendPort}\nالبيانات: ${backendDataDir}\n\nالسجل:\n${logSnippet.slice(-800)}\n\nالحلول:\n• تأكد أن المنفذ ${backendPort} غير مشغول بتطبيق آخر\n• تأكد أن القرص ${(/^[A-Za-z]:[\\/]/.test(backendDataDir) ? path.win32.parse(backendDataDir).root : path.parse(backendDataDir).root)} متاح\n• راجع السجل: ${getBackendLogPath()}`;
    dialog.showErrorBox('خطأ - نظام السائقين - فشل التشغيل', msg);
    isQuitting = true;
    if (backendProc && !backendProc.killed) {
      try { backendProc.kill('SIGTERM'); } catch {}
      await new Promise(r => setTimeout(r, 1000));
      try { if (!backendProc.killed && backendProc.exitCode === null) backendProc.kill('SIGKILL'); } catch {}
    }
    try { backendLogStream?.end(); } catch {}
    app.quit();
    return;
  }

  mainWindow = createWindow();
  setupIpc();

  const url = `http://127.0.0.1:${backendPort}/`;
  try {
    await mainWindow.loadURL(url);
  } catch (e) {
    dialog.showErrorBox('خطأ - تحميل الواجهة', `فشل تحميل الواجهة:\n${url}\n${e.message}`);
    app.quit();
    return;
  }
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  readyLockAcquired = true;
  await createMainWindowWithBackend();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      if (isBackendReady && backendProc && !backendProc.killed) {
        mainWindow = createWindow();
        setupIpc();
        await mainWindow.loadURL(`http://127.0.0.1:${backendPort}/`);
      } else {
        await createMainWindowWithBackend();
      }
    }
  });
});

// --- Deterministic graceful shutdown — single promise, no orphan, no competing termination ---
async function gracefulShutdown(signal) {
  if (shutdownPromise) return shutdownPromise;
  // Mark quitting immediately — suppresses backend exit error dialog (isQuitting gate)
  isQuitting = true;
  shutdownPromise = (async () => {
    console.log(`[app] shutdown via ${signal}`);

    try { backendLogStream?.write(`[${new Date().toISOString()}] App shutdown ${signal}\n`); } catch {}

    for (const w of BrowserWindow.getAllWindows()) {
      try { w.close(); } catch {}
    }

    if (!backendProc || backendProc.killed || backendProc.exitCode !== null) {
      try { backendLogStream?.end(); } catch {}
      return;
    }

    try {
      backendProc.kill('SIGTERM');
    } catch (e) {
      console.error('[app] kill SIGTERM failed', e.message);
      try { backendLogStream?.end(); } catch {}
      return;
    }

    const exited = await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), 5000);
      const onExit = () => { clearTimeout(timeout); resolve(true); };
      backendProc.once('exit', onExit);
      if (backendProc.exitCode !== null) { clearTimeout(timeout); resolve(true); }
    });

    if (!exited) {
      console.warn('[app] backend did not exit gracefully, forcing SIGKILL');
      try { backendLogStream?.write(`[${new Date().toISOString()}] Backend graceful timeout, SIGKILL\n`); } catch {}
      try { backendProc.kill('SIGKILL'); } catch {}
      await new Promise(r => setTimeout(r, 2000));
    }

    try { backendLogStream?.end(); } catch {}
    // Do NOT delete karta.lock — backend owns it via removeOwnLock (only-if-owned)
    // Do NOT kill unrelated Node processes — only owned backendProc
  })();
  return shutdownPromise;
}

app.on('before-quit', (event) => {
  if (!readyLockAcquired) return;
  if (shutdownPromise) {
    // Already shutting down — prevent second quit, reuse same promise
    event.preventDefault();
    shutdownPromise.then(() => app.exit(0));
    return;
  }
  // First before-quit — prevent immediate exit, start deterministic shutdown
  event.preventDefault();
  gracefulShutdown('before-quit').then(() => {
    // Use app.exit to avoid re-entering before-quit loop; will still emit will-quit but will-quit guard prevents duplicate
    app.exit(0);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  // Must not introduce competing shutdown — before-quit already handles deterministic termination
  // Only as last resort if will-quit fired without before-quit (e.g., direct app.exit)
  if (backendProc && !backendProc.killed && backendProc.exitCode === null && !shutdownPromise) {
    try { backendProc.kill('SIGTERM'); } catch {}
  }
});

// Handle unexpected main errors without leaving backend orphan — reuse same shutdownPromise
process.on('uncaughtException', (err) => {
  console.error('[app] uncaughtException', err);
  try { backendLogStream?.write(`[uncaughtException] ${err.stack || err.message}\n`); } catch {}
  dialog.showErrorBox('خطأ غير متوقع - نظام السائقين', `حدث خطأ غير متوقع:\n${err.message}\n\nراجع السجل: ${getBackendLogPath()}`);
  if (backendProc && !backendProc.killed) {
    gracefulShutdown('uncaughtException').then(() => app.quit());
  } else {
    // No backend to terminate — exit directly
    try { backendLogStream?.end(); } catch {}
  }
});
process.on('unhandledRejection', (reason) => {
  console.error('[app] unhandledRejection', reason);
  try { backendLogStream?.write(`[unhandledRejection] ${String(reason)}\n`); } catch {}
  // Do not leave orphan if unhandled rejection indicates backend failure — attempt graceful shutdown if backend still alive and no shutdown in progress
  if (backendProc && !backendProc.killed && backendProc.exitCode === null && !shutdownPromise) {
    console.warn('[app] unhandledRejection triggering graceful shutdown check');
  }
});

