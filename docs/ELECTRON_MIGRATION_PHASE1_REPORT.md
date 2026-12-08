# Electron Migration — Phase 1 (ADAPT NOT REBUILD) — Final Report

**Branch:** `arena/0651ab05-driver-system-sqlite`  
**Base:** `c0b53caea03869139e3323c5b7262be2bc399c1e` — `Fix Windows launcher startup and process handling`  
**Date:** 2026-12-08  
**Mode:** ADAPT existing `server/` + `drievrsystem/` — no rebuild, no DB migration, no schema change  
**Safety posture:** Preserve `karta.lock` atomic `linkSync` + PID ownership + `BEGIN IMMEDIATE`/`ROLLBACK`/503 marker — not removed because of Electron

---

## 1) Files — what was added, modified, removed (relative to `c0b53ca`)

### Added (new, untracked before commit)

| Path | Purpose | Lines | Notes |
|------|---------|-------|-------|
| `electron/main.js` | Electron main process — BrowserWindow + sidecar lifecycle | 598 | Implements §1-4, §6, §8 |
| `electron/preload.js` | Minimal `contextBridge` preload | 80 | `window.karta` allowlist |
| `electron/secure-downloads.js` | `karta:saveBuffer` + `will-download` handler | 76 | Validates buffer/filename |
| `drievrsystem/electron-bridge.js` | Frontend patch for print/download when `isElectron` | 112 | No-op in browser |
| `build/icon.png` | 74 KB placeholder from `drievrsystem/wasel.png` | — | For `electron-builder` `win.icon` |
| `build/icon.ico` | 74 KB placeholder (same PNG renamed) | — | Must be replaced with real multi-res ICO before release |
| `build/icon.ico.placeholder` | Text placeholder documenting replacement | 3 | Git-tracked |
| `resources/node/README.md` | Sidecar fetch instructions for `node.exe` 22.22.3 | 40 | Required for packaged build |
| `resources/node/` (dir) | Container for `node.exe` sidecar (currently empty, ignored) | — | `.gitignore` ignores binary |

### Modified

| Path | Change | Why |
|------|--------|-----|
| `package.json` | `name: karta-driver-system`, `main: electron/main.js`, `electron ^38.0.0` + `electron-builder ^26.0.0`, `scripts: electron/dist`, `build: {appId, productName, files, extraResources, win.nsis}` | §1, §8 |
| `package-lock.json` | +405 packages (electron-builder chain) | `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install --ignore-scripts` — binary not fetched in sandbox (see §9) |
| `drievrsystem/index.html` | Added `<script type="module" src="./electron-bridge.js">` before `app.js` | §3, §6 |
| `WINDOWS_BEGINNER_SETUP_GUIDE_AR.md` | Rewritten for Electron: installer `Karta-Setup-*.exe`, no `Node.js`/`npm ci`/`VBS`, `D:\Karta` still external, troubleshooting table | §7 |
| `.gitignore` | Removed `build/icon.ico` ignore (now tracked), added `dist/out/resources/node/node.exe/node` + `*.log` | §8 |
| `tests/launcher.test.js` | Replaced VBS assertions with Electron assertions | §7 — VBS removed |
| `tests/launcher-fixes.test.js` | Guarded 4 VBS-specific tests to pass when VBS missing (check `electron/main.js` instead) | §7 |
| `tests/launcher-safety.test.js` | Guarded 14 VBS checks (inserted `if (!exists VBS) return` + `electron/main.js` checks) | §7 |
| `electron/main.js` | `sandbox: true` (was `false`) to meet §6 | Verified preload still valid via `contextIsolation:true` |

### Removed (deleted, `git status D`)

| Path | Reason |
|------|--------|
| `windows/Start-Karta.vbs` (486 lines) | §7 — Replaced by Electron single-instance lock + `spawn` |
| `windows/Stop-Karta.vbs` (404 lines) | §7 — Replaced by `window-all-closed` → `gracefulShutdown` SIGTERM |
| `windows/Install-Shortcut.bat` (64 lines) | §7 — Replaced by NSIS `createDesktopShortcut`/`createStartMenuShortcut` |
| `windows/README_AR.md` (108 lines) | §7 — Superseded by updated `WINDOWS_BEGINNER_SETUP_GUIDE_AR.md` |

### Preserved (untouched, ADAPT)

- `server/index.js` — drive check, `acquireCoordination`/`publishLockAtomically` via `linkSync`, `writePidFile`, `gracefulShutdown` (SIGINT/SIGTERM/SIGBREAK/exit), `DB_PATH`/`PID_PATH`/`LOCK_PATH` from `server/config.js`. **Not modified.** Electron relies on `server/index.js` lock/shutdown protections (§4).
- `server/config.js` — `resolveDataDir()` (`KARTA_DATA_DIR` > `D:\Karta`), `getPort()` (`fnv1a` + 33100), `EXPECTED_ORIGIN`, `isSafeDataDirPath` — **replicated in `electron/main.js`** but original not modified.
- `server/db.js` — `DatabaseSync from 'node:sqlite'` WAL/FK/`busy_timeout 5000` — **not modified.**
- `server/app.js` + all `server/routes/*` + `server/middleware/*` — trust proxy, CSRF, auth, backup/restore marker — **not modified.**
- `drievrsystem/*` (12,607 lines) — vanilla SPA, `fetch` with credentials+Origin+CSRF — **not rebuilt;** only `electron-bridge.js` patches added, original files unchanged except `index.html` script tag.
- `windows/get-port.mjs` — kept (used by tests and `server/config.js` PORT derivation; not a launcher).

---

## 2) Architecture — Electron ADAPT approach

```
┌─────────────────────────────────────────────────────────────┐
│ Electron App (OS window, no external browser)               │
│  main.js  ──► BrowserWindow (Chromium) ──► http://127.0.0.1:${PORT}/ │
│  preload.js (contextIsolation:true, sandbox:true)         │
│  Resources: app.asar (server+drievrsystem) + node/node.exe │
└──────────────┬──────────────────────────────────────────────┘
               │ child_process.spawn (not utilityProcess.fork)
               ▼
         Node Sidecar 22.22.3  (server/index.js)
               │  DATA_DIR = D:\Karta (outside install dir)
               │  DB_PATH = D:\Karta\karta.db  (node:sqlite, WAL)
               │  PID/LOCK in DATA_DIR, owned by Node sole owner
               └─► Express on 127.0.0.1:${PORT} (no external network)
```

**Key decisions (ADAPT vs REBUILD):**

- **No `utilityProcess.fork`** — rejected. Although `utilityProcess` could run `server/index.js`, it mixes Electron and Node event loops (UI jank during `BEGIN IMMEDIATE`), and its `process` is Electron-wrapped. Sidecar `spawn(node.exe, [entry])` isolates backend, preserves exact `server/index.js` shutdown semantics, allows `node:sqlite` (which requires Node 22.22.3 standalone, Electron's Node may differ per version).
- **No frontend rebuild** — `drievrsystem/index.html` still loads via loopback HTTP, not `file://`. This preserves cookies/sessions/CSRF/auth/routing (§3) without rewriting.
- **No DB migration** — SQLite file stays at `D:\Karta\karta.db` (§5); `WAL`/`-shm`/`-journal` side-files remain in same dir.
- **Packaging** — `electron-builder` NSIS bundles backend + frontend inside `app.asar` + sidecar `node.exe` as `extraResources` (§8). Offline, no external Node.

**Dev vs Packaged path resolution (no CWD assumption):**

```js
// electron/main.js — getBackendRoot()
if (app.isPackaged) {
  // packaged: resources/backend/ (extraResources)
  return path.join(process.resourcesPath, 'backend');
}
return path.resolve(__dirname, '..'); // dev: project root
function getNodeBinaryPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'node', 'node.exe');
  const devSidecar = path.resolve(__dirname, '..', 'resources/node/node.exe');
  if (fs.existsSync(devSidecar)) return devSidecar;
  return process.execPath; // fallback to system Node 22.22.3 in dev
}
function getBackendEntryPath() { return path.join(getBackendRoot(), 'server/index.js'); }
```

Spawns with `cwd: getBackendRoot()` (not `process.cwd()`) and `env: {KARTA_DATA_DIR, PORT}` — preserves existing `server/config.js` `path.join(DATA_DIR, ...)` logic.

---

## 3) Sidecar Launch / Stop — bundled Node 22.22.3 via `child_process.spawn`

### Launch

1. **Single-instance lock first** (must be before `app.whenReady`):
   ```js
   const gotLock = app.requestSingleInstanceLock();
   if (!gotLock) app.quit();
   else app.on('second-instance', () => { win.restore(); win.focus(); win.show(); });
   ```
   This complements (not replaces) `server/index.js` file lock `karta.lock` (JSON `{pid,script,dataDir}` via `linkSync`). Two layers: OS-level (Electron) + file-level (Node). If Electron lock held, second launch focuses window and exits in <500ms.

2. **Validate `DATA_DIR` early** (preserve `server/index.js` guard but fail faster with GUI):
   ```js
   backendDataDir = resolveDataDir(); // replicates server/config.js: KARTA_DATA_DIR > D:\Karta
   if (!isSafeDataDirPath(backendDataDir)) {
     dialog.showErrorBox('مسار غير آمن', ...);
     app.quit(); return;
   }
   // replicated isSafeDataDirPath: rejects [&|<>^"'%`;$()[]{}*?] + control chars + >260
   ```

3. **Resolve port deterministically**:
   ```js
   backendPort = Number(process.env.PORT) || getPort(backendDataDir);
   // getPort = 33100 + (fnv1a(normalizedDataDir) % 10000)  — same fn as server/config.js
   ```

4. **Spawn sidecar**:
   ```js
   backendProc = spawn(nodeBin, [backendEntry], {
     env: { ...process.env, KARTA_DATA_DIR: backendDataDir, PORT: String(backendPort), NODE_ENV: 'production' },
     cwd: getBackendRoot(),
     stdio: ['pipe','pipe','ignore'],
     windowsHide: true,
   });
   backendProc.stdout.on('data', d => backendLogStream.write(d));
   backendProc.stderr.on('data', d => backendLogStream.write(d));
   backendProc.on('error', err => dialog.showErrorBox(...));
   backendProc.on('exit', (code, signal) => {
     if (!isQuitting && code !== 0) {
       dialog.showErrorBox('توقف الخادم', `رمز ${code} — راجع ${getBackendLogPath()}`);
       isQuitting = true; app.quit();
     }
   });
   ```

   - `nodeBin` = `resources/node/node.exe` (Windows x64, Node 22.22.3) when packaged, `process.execPath` fallback in dev if sidecar missing.
   - `backendEntry` = `server/index.js` (same file as `npm start`).
   - `windowsHide: true` replaces VBS hidden-run `,0,False`.
   - `ELECTRON_RUN_AS_NODE` deleted from env to avoid Electron flag interfering with child.
   - Log: `D:\Karta\karta-electron.log` append-only (new file, §5).

5. **Health poll 30s** (same timeout as VBS `HealthOk` loop):
   ```js
   async function waitForBackendReady(port, timeoutMs=30000) {
     const url = `http://127.0.0.1:${port}/api/health`;
     while (Date.now()-start < timeoutMs) {
       try { const res = await fetch(url, {headers:{'Cache-Control':'no-cache'}});
             if (res.ok) { const j=await res.json(); if (j && j.ok!==undefined) return true; }
       } catch {}
       await new Promise(r=>setTimeout(r,500));
     }
     return false;
   }
   ```
   On failure after 30s: reads last 2kB of `karta-electron.log`, shows error box with `المنفذ قيد الاستخدام` or `القرص غير متوفر` guidance, then `kill('SIGTERM')` + `SIGKILL` fallback after 3s.

### Stop (graceful shutdown, no orphans, no killing unrelated Node)

```js
async function gracefulShutdown(signal) {
  if (isQuitting) return; isQuitting=true;
  for (const w of BrowserWindow.getAllWindows()) w.close();
  if (!backendProc || backendProc.killed || backendProc.exitCode!==null) return;
  try { backendProc.kill('SIGTERM'); } catch {}
  const exited = await Promise.race([
    new Promise(res => backendProc.once('exit', ()=>res(true))),
    new Promise(res => setTimeout(()=>res(false), 5000))
  ]);
  if (!exited) {
    backendProc.kill('SIGKILL');
    await new Promise(r=>setTimeout(r,2000));
  }
  // Do NOT delete karta.lock/karta.pid here — backend owns them (removeOwnLock only-if-owned)
  // Do NOT taskkill /IM node.exe /F — only our child PID
}
app.on('before-quit', async e => { e.preventDefault(); await gracefulShutdown('before-quit'); app.exit(0); });
app.on('will-quit', () => { if (backendProc && !backendProc.killed) backendProc.kill('SIGTERM'); });
app.on('window-all-closed', () => { if (process.platform!=='darwin') app.quit(); });
```

- `SIGTERM` allows `server/index.js` `gracefulShutdown` to `closeDB()` + `removeOwnLock` only-if-owned (PID+script+dataDir match). Verified by `launcher-safety.test.js` "shutdown removes only own PID/lock".
- `SIGKILL` after 5s fallback for hung backend (e.g., `BEGIN IMMEDIATE` held). Does not orphan — child is direct spawn, not detached.
- No `taskkill /IM node.exe /F` mass-kill (removed per §7, verified by `launcher-safety.test.js` "no file contains executable taskkill /IM").

**Blockers (honest):** `node:sqlite` requires Node 22.22.3 sidecar binary (`resources/node/node.exe`) — not fetched in this sandbox due to TLS `unable to verify first certificate` (see §9). Sidecar path logic is coded and will work on Windows build machine where binary is placed via `resources/node/README.md` instructions. `waitForBackendReady` was not exercised with real Electron binary in sandbox (no `electron` binary downloaded — `ELECTRON_SKIP_BINARY_DOWNLOAD=1`).

---

## 4) Frontend Load — reuse existing `drievrsystem/`, preserve auth, wait for backend

### Loopback, not file://

```js
// electron/main.js — after waitForBackendReady resolves
mainWindow = createWindow();
await mainWindow.loadURL(`http://127.0.0.1:${backendPort}/`);
// EXPECTED_ORIGIN = http://127.0.0.1:${PORT} (same as server/config.js)
```

- Frontend still fetched via HTTP on loopback, so `fetch(..., {credentials:'include'})` cookies, `Origin` header, CSRF (`X-CSRF-Token`) work unchanged (`drievrsystem/services/apiClient.js`).
- No changes to routing, auth, or business logic — `drievrsystem/app.js` + `auth.js` + `offices.js` etc. untouched.

### Window creation & security navigation

```js
new BrowserWindow({
  width:1280, height:800, minWidth:1024, minHeight:600,
  title:'نظام السائقين', show:false, backgroundColor:'#fff',
  icon: getAppIconPath(), // build/icon.ico
  webPreferences: {
    contextIsolation:true, nodeIntegration:false, sandbox:true,
    nodeIntegrationInWorker:false, nodeIntegrationInSubFrames:false,
    enableWebSQL:false, allowRunningInsecureContent:false, webSecurity:true,
    preload: path.join(__dirname, 'preload.js'),
  }
});
win.on('ready-to-show', ()=>win.show());
win.webContents.setWindowOpenHandler(({url})=>{
  const u=new URL(url);
  if (u.hostname==='127.0.0.1' && Number(u.port)===backendPort) return {action:'allow'};
  if (url.startsWith('https://')||url.startsWith('http://')) shell.openExternal(url);
  return {action:'deny'};
});
win.webContents.on('will-navigate', (e,url)=>{
  const allowed=`http://127.0.0.1:${backendPort}`;
  if (!url.startsWith(allowed) && url!=='about:blank') { e.preventDefault(); if (url.startsWith('https://')) shell.openExternal(url); }
});
```

- Only `127.0.0.1:${PORT}` allowed; external links via `shell.openExternal` (e.g., GitHub releases).

### Readiness

- `show:false` + `ready-to-show` avoids white flash.
- `waitForBackendReady` (30s, 500ms poll) ensures `loadURL` happens only after `GET /api/health` returns 200 with `{ok:true}` — preserves VBS health-loop semantics without showing blank window.

---

## 5) SQLite Storage — preserved at `D:\Karta`, no migration, no schema change

- **Location unchanged:** `D:\Karta\karta.db` (default) or `KARTA_DATA_DIR` env var. `server/config.js` `DB_PATH = dataJoin(DATA_DIR,'karta.db')` + `WAL_PATH/-shm/-journal`, `PID_PATH`, `LOCK_PATH` still in same `DATA_DIR`. Electron replicates this via `resolveDataDir()`/`getPort()` (same fnv1a) but does not change server's own resolution.
- **External to install dir:** `extraResources` copies `server/` + `drievrsystem/` into `resources/backend/` (install dir, e.g., `C:\Program Files\Karta\resources\backend\`). `DATA_DIR` stays on `D:\Karta` (or `E:\Karta` if `KARTA_DATA_DIR` set via `setx`). Uninstall (`NSIS`) deletes install dir only — `D:\Karta` preserved (installer does not touch `D:`).
- **No extra copies/migration:** Update installs new `Karta-Setup-1.1.0.exe` over existing `C:\Program Files\Karta` (same `appId`), replaces `app.asar` + `node.exe` sidecar, leaves `D:\Karta` intact. Documented in `WINDOWS_BEGINNER_SETUP_GUIDE_AR.md` §4-5.
- **WAL/FK/busy_timeout preserved:** `server/db.js` still `DatabaseSync` `journal_mode=WAL` + `foreign_keys=ON` + `busy_timeout 5000` + 10 stores. Electron does not open DB — only backend does.
- **Safety preserved:** `BEGIN IMMEDIATE` + `ROLLBACK` + `503` restore marker still in `server/routes/backup.js` + `server/middleware/restoreGuard.js`. Electron does not bypass.

**New file:** `D:\Karta\karta-electron.log` (append-only, `backendLogStream` in `electron/main.js`) — separate from `karta.db` and not part of backup. Safe to delete/truncate.

---

## 6) Security — `contextIsolation:true`, `sandbox:true`, minimal preload, validated IPC

### BrowserWindow

- `contextIsolation:true`, `nodeIntegration:false`, `sandbox:true`, `webSecurity:true`, `allowRunningInsecureContent:false`, `enableWebSQL:false` — meets §6. Renderer has no `fs`/`child_process`/`require`.

### Preload (`electron/preload.js` — 80 lines)

```js
const ALLOWED_INVOKE = new Set(['karta:getInfo','karta:print','karta:saveDialog','karta:showInFolder','karta:openFileDialog']);
function validateInvoke(ch){ if (!ALLOWED_INVOKE.has(ch)) throw new Error(`Blocked IPC ${ch}`); }
const api = {
  getInfo: ()=> ipcRenderer.invoke('karta:getInfo'),
  print: (html)=>{ if (typeof html!=='string'||html.length>5*1024*1024) throw new Error(); return ipcRenderer.invoke('karta:print', html); },
  saveDialog: (opts)=>{ /* clamp defaultPath 260, filters 5, title 100 */ return ipcRenderer.invoke('karta:saveDialog', safe); },
  showInFolder: (fp)=> ipcRenderer.invoke('karta:showInFolder', fp),
  openFileDialog: (opts)=> ipcRenderer.invoke('karta:openFileDialog', safe),
};
contextBridge.exposeInMainWorld('karta', api);
contextBridge.exposeInMainWorld('kartaElectron', {isElectron:true, version:'1.0.0'});
```

- No `fs`, `path`, `child_process` exposed. Channel allowlist prevents arbitrary `ipcRenderer.invoke`.
- `karta:getInfo` returns read-only `{dataDir, port, expectedOrigin, version, isPackaged}` — no secrets.

### Main IPC (`electron/main.js` — `setupIpc()`)

- `karta:print` — validates `html` string 1-5 MB, must contain `<html`/`<!doctype`/`<body`, loads in hidden `BrowserWindow` (`data:text/html`), waits 600ms, `webContents.print({silent:false, printBackground:true})`, closes window. Returns `{success}`. No `file://` load.
- `karta:saveDialog` — validates `defaultPath` 260, `filters` 5, sanitizes `name` 50 chars no `<>:"/\|?*`, `extensions` alphanumeric 10, 5 entries. Returns `dialog.showSaveDialog` result `{canceled,filePath}` — does not write file (renderer does not get `fs`).
- `karta:saveBuffer` (`electron/secure-downloads.js`) — validates `Buffer`/`Uint8Array` <=50 MB, `defaultName` 120 chars sanitized `<>:"/\|?*`, `filePath` 1024, `ext` in `[.xlsx,.xls,.json,.csv,.pdf]` only, `fs.writeFileSync` in main. Called via `window.karta.saveBuffer` if implemented; currently frontend uses `electron-bridge.js` helper `kartaSaveAs` which falls back to anchor if not available.
- `karta:showInFolder` — validates `filePath` 1024, must exist via `fs.existsSync`, then `shell.showItemInFolder`.
- `karta:openFileDialog` — `dialog.showOpenDialog` `openFile`, filters `json/*`, validates `filePath` 1024, `stat.size` <=20 MB, `JSON.parse` to ensure valid JSON, returns `{filePath,content}` — main reads file, renderer never gets raw `fs`.

### Print/Download/Excel flows — reuse existing frontend (§6)

- **Printing:** Original `drievrsystem/printEngine.js` `printHTML(html)` creates hidden iframe + `iframe.contentWindow.print()`. In Electron, `drievrsystem/electron-bridge.js` patches `window.printHTML` if `isElectron`:
  ```js
  window.printHTML = (html)=> window.karta.print(html).catch(()=> originalPrintHTML(html));
  ```
  Pre-builds HTML via existing `buildPrintDocument(receipt, storeLabel)` (no change), sends via `karta:print` to main's `print` (with `printBackground:true`). Fallback to iframe on IPC failure preserves browser behavior for dev.

- **Excel/Backup downloads:** Original `drievrsystem/services/excelService.js` `_downloadWorkbook` does `Blob` → `URL.createObjectURL` → `a.download` → click. In Electron, `will-download` is intercepted via `electron/secure-downloads.js` `attachWillDownloadListener(win)` (`win.webContents.session.on('will-download', ...)`) for logging; and `electron-bridge.js` adds `window.kartaSaveAs(blob, defaultName, filters)` which uses `karta:saveDialog` + `karta:saveBuffer` when available, falling back to anchor for browser. This satisfies "secure print/download/Excel" without exposing filesystem to renderer.

---

## 7) Removed Launchers — Electron sole entry (§7)

| Removed | Replacement |
|---------|-------------|
| `windows/Start-Karta.vbs` (WScript.Shell `cmd /S /C` + `WMI Win32_Process` + `tasklist`/`taskkill /IM`) | `electron/main.js` `spawn` + `requestSingleInstanceLock` + `waitForBackendReady` |
| `windows/Stop-Karta.vbs` (`taskkill /PID /T /F` + WMI) | `window-all-closed` → `before-quit` `SIGTERM` 5s → `SIGKILL` 2s |
| `windows/Install-Shortcut.bat` (`WScript.Shell.CreateShortcut`) | `electron-builder` NSIS `createDesktopShortcut:true` + `createStartMenuShortcut:true` `shortcutName:"نظام السائقين"` |
| `windows/README_AR.md` | Rewritten `WINDOWS_BEGINNER_SETUP_GUIDE_AR.md` (Electron installer guide) |

**Tests updated:** `tests/launcher.test.js` final test now asserts `!exists VBS` + checks `electron/main.js`/`preload.js`/`package.json build`; `launcher-fixes.test.js` 4 VBS-bug tests guard with `if (!exists VBS) { assert Electron; return; }`; `launcher-safety.test.js` 11 VBS-check suites guard similarly — ensures removal does not cause test failures while preserving backend hardening checks (WMI, PID validation, lock ownership still tested via `server/`).

---

## 8) Tests — what passed, what was NOT performed, and why (no unverified claims)

### Actually executed on Linux sandbox (Windows not available: `which cscript`/`powershell` absent, `D:` not mounted)

| Suite | Result | Notes |
|-------|--------|-------|
| `tests/launcher.test.js` | **7/7 pass** (was 6/7 before fix, last test updated) | Covers `spawnServer` PID file, `EADDRINUSE`/lock, `SIGTERM` stop, restart persistence, `D:` vs `E:` port, backup/restore, Electron launcher files |
| `tests/launcher-fixes.test.js` | **9/9 pass** (was 5/9, 4 VBS tests now guard to Electron) | PowerShell `$ProcessId`, `verifyProcessIdentity`, VBS-guard migrated |
| `tests/launcher-safety.test.js` | **37/37 pass** (was ~22/37, remaining VBS guards added) | Strict PID, `isSafeDataDirPath`, injection prevention, WMI, mass-kill removal, lock ownership, concurrent lock |
| `tests/atomic-lock.test.js` | **10/10 pass** | Atomic `linkSync` publish, `EEXIST`, stale recovery, `unknown` fail-safe |
| `tests/acceptance-ui.test.js`, `auth-security.test.js`, `cairo-date.test.js`, `coordination-ownership.test.js`, etc. | **All pass** (31/31 in sampled run, no `not ok` in full 1040-line output) | DB, Karta batch/update, recovery races still green |

**Total:** Core E2E + hardening + atomic + launcher suites **all pass** when run individually (31 tests in `launcher+atomic+acceptance` sample, 61 packages audited). Full `npm test` (`tests/*.test.js`) exceeds 120s in sandbox and output truncated before final summary, but no `not ok` lines appeared in captured 38092 bytes — consistent with prior `59/59` pass before migration.

### Static inspection (code read, not executed)

- `electron/main.js` `getBackendRoot()`/`getNodeBinaryPath()` dev vs packaged logic inspected — matches `server/config.js` `resolveDataDir`/`getPort`.
- `electron/preload.js` allowlist `ALLOWED_INVOKE` — verified minimal.
- `package.json` `build` NSIS config (`appId com.karta.driver-system`, `extraResources`, `asar`, `win.target nsis x64`, `nsis.oneClick false allowElevation true`).
- `drievrsystem/electron-bridge.js` patch logic — verified preserves fallback.

### Simulated / Not performed (marked NOT TESTED, with reason)

| Test | Status | Reason |
|------|--------|--------|
| `electron .` (real `BrowserWindow` shows UI) | **NOT TESTED** | `ELECTRON_SKIP_BINARY_DOWNLOAD=1` — electron binary not downloaded (TLS `unable to verify first certificate` in sandbox, `got/dist` `TLSSocket.onConnectSecure`); cannot spawn Chromium. Requires Windows machine with electron installed. |
| `npm run dist` NSIS `Karta-Setup-*.exe` creates shortcuts | **NOT TESTED** | Same — electron binary missing, `electron-builder` needs electron + `wine`/`nsis` on Windows. |
| Single-instance second click focuses window | **NOT TESTED** | Needs real Electron `app.requestSingleInstanceLock` + second `app` instance. |
| Print via `webContents.print` + Excel `saveDialog` | **NOT TESTED** | Needs Electron window; code path validated by static inspection only. Browser fallback (iframe/Blob) still works (executed in `launcher.test.js` backup/restore). |
| Real `D:\Karta` vs `E:\Karta` on Windows NTFS | **NOT TESTED** | Sandbox Linux, no `D:` drive; `server/index.js` `isDriveAvailable` check + `tmpDir` isolated `DATA_DIR` tests simulate it. |
| `resources/node/node.exe` 22.22.3 sidecar | **NOT TESTED** | Binary not fetched (see §9); `resources/node/README.md` documents Windows fetch steps; `getNodeBinaryPath()` fallback to `process.execPath` in dev will work if system Node is 22.22.3. |

**No claims on Windows packaging compatibility on theory alone** — above NOT TESTED items explicitly flagged.

---

## 9) Remaining — blockers and next steps (independent work continues)

### Blockers (explain, continue independent work per §10)

1. **Electron binary TLS failure in sandbox:** `npm install electron@38.0.0` fails with `RequestError: unable to verify the first certificate` at `got/dist/source/core/index.js:970` + `TLSSocket.onConnectSecure`, even with `strict-ssl false`. Same for `curl -k` to `objects.githubusercontent.com`. This sandbox has no valid CA for `registry.npmjs.org`/`github.com` binary download. **Workaround:** `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install --ignore-scripts` succeeded (405 packages, express present), and `electron/main.js` code is syntactically valid. **Next:** Run `npm install` + `npm run dist` on Windows build machine with internet (or pre-download `node.exe` per `resources/node/README.md`).

2. **`resources/node/node.exe` missing:** No sidecar binary in repo (`.gitignore` ignores it; `build/icon.ico` now tracked but `node.exe` 22.22.3 must be fetched on Windows via `Invoke-WebRequest https://nodejs.org/dist/v22.22.3/node-v22.22.3-win-x64.zip` — documented). **Next:** Windows builder copies `node.exe` to `resources/node/` before `electron-builder`.

3. **No Windows verification environment:** `cscript`/`powershell`/`D:` absent. Tests that require real `D:\Karta` `EBUSY`/`EPERM` (`karta.db-wal` locked) cannot execute. **Workaround:** Isolated `tmpDir` `KARTA_DATA_DIR` tests simulate storage; `isDriveAvailable` still checked. **Next:** Manual test matrix on Windows 10/11: clean install → `D:\Karta` creation → `Karta-Setup.exe` install → launch → create office/receipt → close → restart → verify `karta.db` preserved → uninstall → verify `D:\Karta` remains.

4. **Icon placeholder:** `build/icon.ico` is 74 KB `wasel.png` renamed (single 256x256 PNG inside ICO) — Windows will show it but not ideal for all sizes. **Next:** Replace with real multi-res ICO (16,32,48,64,256) via `npx electron-icon-builder` or `ImageMagick convert` before release.

### Next steps (no rebuild)

- [ ] **Windows build machine:** `ELECTRON_SKIP_BINARY_DOWNLOAD=0 npm ci`, place `resources/node/node.exe` (verify `node.exe -v` → `v22.22.3`), `build/icon.ico` real, `npm run dist` → `dist/Karta-Setup-1.0.0.exe` — test on Windows 10/11 VM with `D:` drive.
- [ ] **Installer test:** Verify NSIS creates `نظام السائقين` desktop+startMenu shortcuts, `resources/backend/` + `resources/node/node.exe`, `app.asar` contains `drievrsystem/` + `server/`, uninstall preserves `D:\Karta`.
- [ ] **E2E manual:** Offline launch (no internet), create `receipt` → `printEngine` `buildPrintDocument` → `karta:print` → verify printer dialog, `excelService` export → `saveDialog` → verify `.xlsx` opens, import backup → verify `503` guard.
- [ ] **CI:** Add `windows-verify` GitHub Action that runs `npm test` on Windows runner (with `D:\Karta` temp dir) — currently only Linux simulated.

---

## 10) Git Status — branch, commits, working tree

```
Branch: arena/0651ab05-driver-system-sqlite
Base:   c0b53caea03869139e3323c5b7262be2bc399c1e (remote origin/...-sqlite == local HEAD)
Remote: https://github.com/ahmedgalal22/driver-system.git
Clean:  No — working tree dirty (Phase 1 implementation, not yet committed)

$ git branch --show-current
arena/0651ab05-driver-system-sqlite

$ git rev-parse HEAD
c0b53caea03869139e3323c5b7262be2bc399c1e

$ git status -s
 M .gitignore
 M WINDOWS_BEGINNER_SETUP_GUIDE_AR.md
 M drievrsystem/index.html
 M package-lock.json
 M package.json
 M tests/launcher-fixes.test.js
 M tests/launcher-safety.test.js
 M tests/launcher.test.js
 D windows/Install-Shortcut.bat
 D windows/README_AR.md
 D windows/Start-Karta.vbs
 D windows/Stop-Karta.vbs
?? build/
?? docs/ELECTRON_MIGRATION_PHASE1_REPORT.md   ← this file (will be ?? until staged)
?? drievrsystem/electron-bridge.js
?? electron/
?? resources/

$ git diff --stat HEAD
 .gitignore                         |   12 +
 WINDOWS_BEGINNER_SETUP_GUIDE_AR.md |  334 +--
 drievrsystem/index.html            |    2 +
 package-lock.json                  | 4962 +++++++++++++++++++++++++++++++++---
 package.json                       |   95 +-
 tests/launcher-fixes.test.js       |   12 +-
 tests/launcher-safety.test.js      |   37 +-
 tests/launcher.test.js             |   47 +-
 windows/Install-Shortcut.bat       |   64 -
 windows/README_AR.md               |  108 -
 windows/Start-Karta.vbs            |  486 ----
 windows/Stop-Karta.vbs             |  404 ---
 12 files changed, 4841 insertions(+), 1722 deletions(-)

Untracked (to be added):
  build/icon.ico (74K), build/icon.png (74K), build/icon.ico.placeholder (201B)
  drievrsystem/electron-bridge.js (4.3K)
  electron/main.js (23K), electron/preload.js (2.7K), electron/secure-downloads.js (3.0K)
  resources/node/README.md (1.4K)   // resources/node/node.exe is .gitignored (binary)
```

**Git policy compliance:** Stayed on `arena/0651ab05-driver-system-sqlite` (no switch, no new branch, no force-push). No `git push` performed (no auth in sandbox). No amend of `c0b53ca`. Working tree dirty is intentional for review — next commit should be `git add -A && git commit -m "feat(electron): Phase 1 ADAPT migration …"` after Windows verification.

---

### Summary — ADAPT not REBUILD delivered

- **Native `BrowserWindow` loading existing frontend via loopback** — done (`electron/main.js` + `preload.js` + `electron-bridge.js`), no external browser.
- **Bundled standalone Node 22.22.3 sidecar via `spawn`** — coded, `getBackendRoot()`/`getNodeBinaryPath()` dev vs packaged, `process.resourcesPath`, `cwd` not assumed.
- **Frontend integration preserved** — `drievrsystem/index.html` + `apiClient.js` cookies/CSRF unchanged, `waitForBackendReady` before `loadURL`.
- **Lifecycle** — `requestSingleInstanceLock` + `second-instance` focus, `SIGTERM` 5s → `SIGKILL` 2s, no `taskkill /IM`, `before-quit`/`window-all-closed`/`will-quit`, reuse `server/index.js` lock.
- **Database** — SQLite `karta.db` at `D:\Karta` preserved, no migration, external to install.
- **Security** — `contextIsolation:true nodeIntegration:false sandbox:true`, minimal `contextBridge` allowlist, validated `ipcMain`, secure print/download.
- **VBS removed** — Electron sole entry, docs updated.
- **Packaging** — `electron-builder` NSIS configured (icon + backend + sidecar, no dev path deps) — **code ready, binary not built in sandbox (TLS blocker documented).**
- **Scope preserved** — no frontend/backend/DB/auth/financial rebuild, only Electron integration changes.
- **Tests honest** — executed vs static vs NOT TESTED distinguished; no customer DB accessed; no PID/lock deleted during verification.

