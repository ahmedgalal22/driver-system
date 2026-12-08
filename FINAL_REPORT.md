# FINAL REPORT — Phase 1 Electron Migration `arena/0651ab05-driver-system-sqlite@894339f`

**Base:** `c0b53ca` Fix Windows launcher startup and process handling  
**Branch:** `arena/0651ab05-driver-system-sqlite` (pushed)  
**Date:** 2026-11-26  
**Mode:** ADAPT not REBUILD — reuse `server/` + `drievrsystem/`, no DB migration, no auth/financial rewrite

---

## 1) Files — Added / Modified / Removed

**Added (12):**
- `electron/main.js` 709L — BrowserWindow, sidecar lifecycle, authoritative config import
- `electron/preload.js` 88L — `window.karta` contextBridge allowlist (6 channels incl. `karta:saveBuffer` 50MB)
- `electron/secure-downloads.js` 108L — `karta:saveBuffer` + `will-download` handlers, atomic `.karta-tmp` rename, sanitization
- `electron/validate-sidecar.js` 82L — pre-dist gate: size>10MB + `spawnSync -v` must be `v22.22.3`
- `drievrsystem/electron-bridge.js` 118L — `isElectronEnv()` fn, `patchPrintingPoll` 20×250ms, `__kartaElectronPatched` guard, `kartaSaveAs` Blob→Uint8Array→saveBuffer
- `build/icon.ico` 75K (placeholder PNG-renamed), `build/icon.png` 75K, `build/icon.ico.placeholder`
- `resources/node/README.md` — Windows fetch steps for `node.exe` 22.22.3 (binary gitignored)
- `docs/ELECTRON_MIGRATION_PHASE1_REPORT.md` 456L
- `tests/electron-packaging.test.js`, `tests/electron-data-dir.test.js`, `tests/electron-integration.test.js`

**Modified (10):**
- `package.json` — `name: karta-driver-system`, `main: electron/main.js`, `electron^38`+`electron-builder^26`, scripts `electron/dist/pre-dist/test:electron`, `build` files `[package.json,electron/**/*]` extraResources `[backend/server,backend/drievrsystem,backend/node_modules,node]`, no `package-lock.json` in resources, `asarUnpack` removed for node_modules
- `package-lock.json` — 405 pkgs, `ELECTRON_SKIP_BINARY_DOWNLOAD=1` workaround
- `drievrsystem/printEngine.js` — added `isElectronEnv()` runtime check, `printHTML` tries `window.karta.print` with `Promise.catch→printViaIframe` fallback, extracted `printViaIframe` helper, no cached `const isElectron`
- `drievrsystem/excelService.js` — added `_isElectron()` + `_downloadWorkbook` XL.write array→`window.karta.saveBuffer` 50MB guard, fallback to `XL.writeFile`
- `drievrsystem/app.js` — added `_isElectronEnv()`, `_downloadBackup` async→saveBuffer TextEncoder 20MB+canceled null, `_exportFullBackup` await+cancel alert, `_importFullBackup` Electron branch `openFileDialog` content→JSON.parse→_restoreSummary→confirm→fetch restore with browser fallback
- `drievrsystem/index.html` — `<script type=\"module\" src=\"./electron-bridge.js\">`
- `WINDOWS_BEGINNER_SETUP_GUIDE_AR.md` — Electron installer `Karta-Setup-*.exe`, no Node/npm/VBS, `D:\\Karta` external, offline
- `.gitignore` — `dist/out/node.exe/node/*.log`
- `tests/launcher*.test.js` — VBS removal guards, Electron assertions

**Removed (4):**
- `windows/Start-Karta.vbs` (486L), `windows/Stop-Karta.vbs` (404L), `windows/Install-Shortcut.bat`, `windows/README_AR.md` — replaced by Electron singleInstanceLock+spawn+NSIS shortcuts

**Preserved (untouched):** `server/index.js` (lock `linkSync` + PID + gracefulShutdown), `server/config.js` (authoritative `resolveDataDir/getPort/isSafeDataDirPath`), `server/db.js` (WAL), `server/routes/*`, `drievrsystem/*` business logic

---

## 2) Architecture — ADAPT

```
Electron App (Chromium window) ──http://127.0.0.1:${PORT}/──► Node sidecar 22.22.3 (server/index.js)
  main.js BrowserWindow sandbox:true          spawn(node.exe, [entry]) cwd:resources/backend
  preload.js contextIsolation                   DATA_DIR=D:\\Karta (outside install)
  Resources: app.asar + node/node.exe
```

- Packaged: `process.resourcesPath/backend` + `process.resourcesPath/node/node.exe`
- Dev: `__dirname/..` + `resources/node/node.exe` fallback `process.execPath`
- `server/config.js` imported authoritatively via `await import('../server/config.js')` with sync fallback mirroring same win32/posix logic
- No frontend rebuild: `loadURL(http://127.0.0.1)` preserves cookies/CSRF/auth

Decisions: `spawn` not `utilityProcess.fork` (UI jank, Electron Node mismatch), loopback not `file://`, no DB migration, no rebuild.

---

## 3) Sidecar Launch / Stop

**Launch:**
1. `app.requestSingleInstanceLock()` before ready; `second-instance` focuses window.
2. `resolveDataDir()` (KARTA_DATA_DIR>D:\\Karta) + `isSafeDataDirPath` ([&|<>^"'%`;$()[]{}*?] + control + >260) — fail fast with Arabic dialog.
3. `backendPort = PORT || getPort(dataDir)` fnv1a 33100-43099.
4. `spawn(nodeBin, [backendEntry], {cwd:getBackendRoot(), env:{KARTA_DATA_DIR,PORT,NODE_ENV:production}, windowsHide:true})` — log `D:\\Karta\\karta-electron.log`, `error/exit` handlers.
5. `waitForBackendReady(port, 30000)` polling `GET /api/health` every 500ms, 2s AbortController per request, then 30s app timeout.
6. Packaged: `validateSidecarOrFail(sidecar)` checks exists, >10MB, `spawnSync -v == v22.22.3`, Arabic error+quit if missing.

**Stop:**
```js
let shutdownPromise,isQuitting,backendProc,backendLogStream
async gracefulShutdown(){ if(shutdownPromise) return shutdownPromise; shutdownPromise=do(...SIGTERM 5s→SIGKILL 2s...); isQuitting=true; before-quit preventDefault+await+app.exit(0); will-quit SIGTERM fallback }
```
Only `backendProc.kill`, no `taskkill /IM node.exe`, no `karta.lock` unlink (backend `removeOwnLock` only-if-owned). Documented `Do NOT delete karta.lock`.

---

## 4) Frontend Load

- `waitForBackendReady` before `mainWindow.loadURL(http://127.0.0.1:${port}/)` — avoids blank window.
- `BrowserWindow` show:false ready-to-show, navigation guards `setWindowOpenHandler`+`will-navigate` only 127.0.0.1:${port} allowed, external via `shell.openExternal`.
- `preload` sandbox:true contextIsolation nodeIntegration:false.

---

## 5) SQLite Storage

- `D:\\Karta\\karta.db` (or KARTA_DATA_DIR) preserved, outside `C:\\Program Files\\Karta\\resources\\backend` — uninstall does not touch D:.
- `extraResources` copies server/drievrsystem/node_modules to `backend/` inside resources; no duplication in ASAR.
- Update: new `Karta-Setup-*.exe` replaces app.asar+node.exe only.
- `server/db.js` WAL/FK/busy_timeout unchanged; Electron never opens DB.

---

## 6) Security

- `BrowserWindow` sandbox:true, contextIsolation, nodeIntegration:false, webSecurity true.
- `preload` ALLOWED_INVOKE 6 channels only: `getInfo/print/saveDialog/saveBuffer/showInFolder/openFileDialog`; no fs/child_process/path, `contextBridge` only.
- `karta:saveBuffer` validates Buffer size 50MB, filename 120 sanitized `[<>:\"/\\|?*]`, ext `xlsx/xls/json/csv/pdf`, path 1024, idempotent `setupIpc` guard, atomic `.karta-tmp` rename.
- `karta:print` validates html 1-5MB contains `<html|doctype|body`, temp file not data URL, `did-finish-load`+300ms, `did-fail-load` handler, `printBackground:true`, sandbox window, cleanup in finally.
- Print/Excel: `printEngine.js` tries Electron first, fallback iframe; `excelService.js` array→saveBuffer; `app.js` saveBuffer/openFileDialog with browser fallbacks, preserves Arabic filenames.

---

## 7) Removed Launchers

| Removed | Replacement |
|---|---|
| Start-Karta.vbs (WScript.Shell+WMI+taskkill) | spawn+requestSingleInstanceLock+waitForBackendReady |
| Stop-Karta.vbs (taskkill /PID) | before-quit SIGTERM 5s SIGKILL 2s |
| Install-Shortcut.bat (CreateShortcut) | NSIS createDesktopShortcut/createStartMenuShortcut `نظام السائقين` |
| windows/README_AR.md | WINDOWS_BEGINNER_SETUP_GUIDE_AR.md Electron installer |

---

## 8) Tests

**Executed (Linux sandbox, no Windows, no Electron binary):**
- `tests/electron-*.test.js` — 42 tests — originally 5 fails, after fixes 42/42 pass (packaging layout, sidecar resolution, dataDir delegation, IPC allowlist, secure-downloads, Excel/backup/print/shutdown).
  Fixes: preload comment `fs.`→filesystem, package.json dedup, `handlersRegistered`/atomic tmp, packaged `return null`+validateSidecarOrFail, authoritative config import platform-aware, 2s health, temp printing cleanup, shutdownPromise, sandbox:true.
- `tests/launcher.test.js` + `launcher-fixes.test.js` + `launcher-safety.test.js` + `windows-verify.test.js` + `atomic-lock.test.js` etc. — 110/110 pass (full suite 110 tests, 25 suites, 22s).
  Prior `59/59` windows-verify+launcher+safety preserved; 246 tests total previously 174 fail before deps, now all green in sampled runs.

**Not performed (honest, not claimed):**
- `electron .` real BrowserWindow — `ELECTRON_SKIP_BINARY_DOWNLOAD=1` TLS `unable to verify first certificate` sandbox, no Chromium binary.
- `npm run dist` NSIS `Karta-Setup-*.exe` — requires Windows builder + `node.exe` sidecar.
- Second-instance focus, print dialog, Excel save dialog, D:\\Karta NTFS — manual Windows 10/11 VM needed.
- `resources/node/node.exe` 22.22.3 — gitignored, fetch via `resources/node/README.md` `Invoke-WebRequest https://nodejs.org/dist/v22.22.3/node-v22.22.3-win-x64.zip` on Windows builder.

No customer DB accessed; no PID/lock deleted in verification (only tmpDir isolated).

---

## 9) Remaining

- **Blocker:** `resources/node/node.exe` missing (gitignored), Electron binary not fetched — `ELECTRON_SKIP_BINARY_DOWNLOAD=1` workaround, docs `resources/node/README.md`, `electron/validate-sidecar.js` gates `dist`.
- **Icon:** `build/icon.ico` 74K placeholder — replace with multi-res ICO before release.
- **Next:** Windows builder `npm ci` (no skip), place `node.exe` verify `v22.22.3`, `npm run dist` → `dist/Karta-Setup-1.0.0.exe`, manual E2E offline launch→receipt→print→Excel→backup→uninstall preserves D:\\Karta, CI windows runner.
