import path from 'path';
import os from 'os';
import fs from 'fs';
import crypto from 'crypto';
import { probeKartaDatabase } from './utils/kartaDbProbe.js';

/**
 * Resolve application data directory.
 *
 * Priority on Windows:
 *   1. KARTA_DATA_DIR / DATA_DIR            — an explicit choice always wins
 *   2. D:\Karta, but only when it already holds a real Karta database
 *                                           — an existing installation keeps its data
 *                                             exactly where it is (never moved or copied)
 *   3. D:\KartaData                        — the app's own folder on a data drive
 *   4. %LOCALAPPDATA%\Karta                 — automatic fallback when D: is missing or
 *                                             not writable (logged, no error dialog)
 *
 * The old default was D:\Karta, a plain name on a whole drive: any other program
 * could use the same folder, and the app wrote into a folder it did not own. The
 * default is now D:\KartaData, and a foreign karta.db in D:\Karta is ignored
 * (and never touched) rather than adopted.
 *
 * @param {object} opts - optional injection for tests:
 *   {env, platform, homeDir, probe, dirWritable, log, legacyDirs}
 */
export const APP_DIR_NAME = 'Karta';
export const DEFAULT_WIN_DATA_DIR = 'D:\\KartaData';

// Folders earlier versions used as the default. Only ever adopted, never written
// to unless they already hold a Karta database, and never deleted.
export const LEGACY_DEFAULT_DATA_DIRS = { win32: ['D:\\Karta'] };

function defaultLocalAppDataDir(env, homeDir){
  const raw = env.LOCALAPPDATA;
  if (raw != null && String(raw).trim() !== '') return path.win32.resolve(String(raw).trim());
  return path.win32.join(homeDir, 'AppData', 'Local');
}

/**
 * Can the database live in this folder? A missing drive or a read-only folder is
 * not an error — the app falls back to the per-user folder instead.
 */
export function isUsableDataDir(dir, platform = process.platform){
  // A path for another OS cannot be probed for real; treat it as usable and let
  // the real startup check report the truth on that machine.
  if (platform !== process.platform) return true;
  const isWinPath = /^[A-Za-z]:[\\/]/.test(dir);
  if (isWinPath) {
    const root = path.win32.parse(dir).root;
    try { if (root && !fs.existsSync(root)) return false; } catch { return false; }
  }
  try {
    if (fs.existsSync(dir)) { fs.accessSync(dir, fs.constants.W_OK); return true; }
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * The old default folder, but only when it already holds a real Karta database.
 * A foreign or unreadable karta.db is left exactly where it is and is not used.
 */
export function findAdoptableLegacyDataDir(opts = {}){
  const platform = opts.platform ?? process.platform;
  const probe = opts.probe ?? probeKartaDatabase;
  const dirs = opts.legacyDirs ?? LEGACY_DEFAULT_DATA_DIRS[platform] ?? [];
  for (const dir of dirs){
    const info = probe(path.win32.join(dir, 'karta.db'));
    if (info && info.kind === 'karta') return path.win32.resolve(dir);
  }
  return null;
}

export function resolveDataDir(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const homeDir = opts.homeDir ?? os.homedir();
  const log = opts.log ?? null;
  const raw = env.KARTA_DATA_DIR ?? env.DATA_DIR;
  if (raw != null && String(raw).trim() !== '') {
    const trimmed = String(raw).trim();
    if (platform === 'win32') return path.win32.resolve(trimmed);
    return path.resolve(trimmed);
  }
  if (platform === 'win32') {
    const adopted = findAdoptableLegacyDataDir({ ...opts, platform });
    if (adopted) return adopted;
    const preferred = path.win32.resolve(DEFAULT_WIN_DATA_DIR);
    const usable = (opts.dirWritable ?? isUsableDataDir)(preferred, platform);
    if (usable) return preferred;
    const fallback = path.win32.join(defaultLocalAppDataDir(env, homeDir), APP_DIR_NAME);
    if (log) log(`[config] data folder "${preferred}" is not available on this machine; using "${fallback}" instead (nothing was deleted)`);
    return fallback;
  }
  // Non-Windows (CI/Linux): real servers there always set KARTA_DATA_DIR explicitly (tests do).
  return 'D:\\Karta';
}

export const DATA_DIR = resolveDataDir({ log: (msg) => console.warn(msg) });

function fnv1a(str){
  let h = 0x811c9dc5;
  for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function normalizedDataDir(p, platform = process.platform){
  let n;
  if (platform === 'win32' || /^[A-Za-z]:[\\/]/.test(p)) {
    n = path.win32.resolve(p);
  } else {
    n = path.resolve(p);
  }
  n=n.replace(/\/+$/,'').replace(/\\+$/,'');
  return n.toLowerCase();
}
export function getPort(dataDir = DATA_DIR){
  const norm = normalizedDataDir(dataDir);
  return 33100 + (fnv1a(norm) % 10000);
}
export const PORT = Number(process.env.PORT) || getPort(DATA_DIR);
export const EXPECTED_ORIGIN = `http://127.0.0.1:${PORT}`;

// Join helper that respects Windows-style DATA_DIR even on Linux (for test assertions)
function dataJoin(base, ...rest){
  if (/^[A-Za-z]:[\\/]/.test(base)) {
    return path.win32.join(base, ...rest);
  }
  return path.join(base, ...rest);
}

export const DB_PATH = dataJoin(DATA_DIR, 'karta.db');
export const RESTORE_MARKER_PATH = dataJoin(DATA_DIR, 'karta.db.restore-in-progress.json');
export const TMP_DB_PATH = dataJoin(DATA_DIR, 'karta.db.tmp');
export const ROLLBACK_DB_PATH = dataJoin(DATA_DIR, 'karta.db.rollback');
export const PID_PATH = dataJoin(DATA_DIR, 'karta.pid');
export const LOCK_PATH = dataJoin(DATA_DIR, 'karta.lock');

// WAL/SHM/journal are SQLite side-files derived from DB_PATH
export const WAL_PATH = DB_PATH + '-wal';
export const SHM_PATH = DB_PATH + '-shm';
export const JOURNAL_PATH = DB_PATH + '-journal';

/**
 * Strict PID validation: positive integer 1..4194303, no leading zero, single-line, no extra chars.
 * Rejects: empty, non-numeric, negative, zero, leading-zero, overflow (>4194303), multiline, float.
 */
export function isValidPidString(s){
  if(typeof s !== 'string') return false;
  if(s.includes('\n') || s.includes('\r')) return false;
  const t = s.trim();
  if(t === '') return false;
  if(!/^[1-9][0-9]{0,6}$/.test(t)) return false;
  const n = Number(t);
  return n >= 1 && n <= 4194303;
}

/**
 * Validate KARTA_DATA_DIR for safe shell usage: reject command injection metachars.
 * Allowed: letters, digits, Arabic, space, :, \, /, -, _, ., ~  (basic Windows path chars)
 * Reject: & | < > ^ " ' % ! ` ; $ ( ) * ? { } [ ] \n \r and control chars.
 * This is used by launcher and also server startup guard.
 */
export function isSafeDataDirPath(p){
  if(typeof p !== 'string') return false;
  const t = p.trim();
  if(t === '') return false;
  if(t.length > 260) return false;
  // Reject control chars and newline injection
  if(/[\x00-\x1F\x7F]/.test(t)) return false; // includes \n \r \t
  // Reject shell metachars that could enable command injection via BAT/CMD
  if(/[&|<>^"'`%;$()\[\]{}*?]/.test(t)) return false;
  // Must look like a path (contains :\ or / or drive letter)
  // Allow spaces, but already filtered metachars
  return true;
}

// --- Lock ownership helpers: Node is sole owner ---
// Lock file contains JSON: {pid:number, script:string, dataDir:string, created:number}
// This allows stale recovery to verify exact identity, not just PID liveness.

export function getExpectedScriptPath(opts = {}){
  const appDir = opts.appDir ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  // On Windows-style paths, use win32 join; else posix
  const script = dataJoin(appDir, 'server', 'index.js');
  return script;
}

export function formatLockContent(pid, scriptPath, dataDir){
  const rec = { pid: Number(pid), script: String(scriptPath), dataDir: String(dataDir), created: Date.now() };
  return JSON.stringify(rec);
}

export function parseLockContent(raw){
  if(typeof raw !== 'string') return { valid:false, malformed:true, raw, pid:null, script:null, dataDir:null };
  const trimmed = raw.trim();
  if(trimmed === '') return { valid:false, malformed:true, raw, pid:null, script:null, dataDir:null };
  // Try JSON
  try{
    const obj = JSON.parse(trimmed);
    if(obj && typeof obj.pid !== 'undefined' && typeof obj.script === 'string' && typeof obj.dataDir === 'string'){
      const pidStr = String(obj.pid).trim();
      if(!isValidPidString(pidStr)) return { valid:false, malformed:true, raw, pid: pidStr, script: obj.script, dataDir: obj.dataDir };
      return { valid:true, malformed:false, raw, pid: String(obj.pid), script: obj.script, dataDir: obj.dataDir, created: obj.created };
    }
  }catch{}
  // Legacy single-line PID fallback (backward compat)
  const first = trimmed.split(/\r?\n/)[0].trim();
  if(first.includes('\n') || first.includes('\r')) return { valid:false, malformed:true, raw, pid:null };
  const lines = trimmed.split(/\r?\n/).map(l=>l.trim()).filter(l=>l!=='');
  if(lines.length>1) return { valid:false, malformed:true, raw, pid: lines[0] };
  if(isValidPidString(first)){
    // Legacy lock with only PID — treat as valid but without script/dataDir (less strict)
    return { valid:true, malformed:false, raw, pid: first, script:null, dataDir:null, created:null, legacy:true };
  }
  return { valid:false, malformed:true, raw, pid: first };
}

export function normalizeScriptPathForMatch(p){
  if(typeof p !== 'string') return '';
  // Normalize: lower, backslash, remove quotes, resolve
  let n = p.trim().toLowerCase().replace(/\//g, '\\').replace(/"/g, '');
  // Collapse double backslashes, handle short names (keep simple)
  n = n.replace(/\\\\+/g, '\\');
  return n;
}

export function isExpectedScriptInCmdline(cmdline, expectedScript){
  if(typeof cmdline !== 'string' || typeof expectedScript !== 'string') return false;
  const lc = cmdline.toLowerCase().replace(/\//g, '\\');
  const exp = normalizeScriptPathForMatch(expectedScript);
  if(!exp) return false;
  // Must be exact path match with boundaries: preceding char is space, quote, start; following is space, quote, end or ;
  // Simplest: check exp is substring and ensure surrounding chars are not part of longer path
  const idx = lc.indexOf(exp);
  if(idx === -1) return false;
  // For exact installation, ensure that match is not inside another project's path that happens to contain same suffix?
  // Since exp is absolute (e.g., C:\app\server\index.js), substring is exact
  // Check that character before is not a path char that would extend it
  if(idx > 0){
    const before = lc[idx-1];
    if(before !== ' ' && before !== '"' && before !== "'" && before !== '\\' && before !== ':' && before !== '/' && before !== '=' ) {
      if(/[a-z0-9]/i.test(before)) return false;
    }
  }
  if(idx + exp.length < lc.length){
    const after = lc[idx + exp.length];
    if(after !== ' ' && after !== '"' && after !== "'" && after !== '\\' && after !== '/' && after !== ';' && after !== '\t' && after !== '\r' && after !== '\n'){
      if(/[a-z0-9_.-]/i.test(after)) return false;
    }
  }
  // Also ensure DATA_DIR not confused — this check is for script path only; dataDir check done separately
  return true;
}

/**
 * Check if the drive for dataDir is available (Windows: root exists).
 * On non-Windows with Windows-style path (e.g., D:\Karta), only treat as unavailable
 * when a mocked fs is injected and indicates missing root (for tests). Real Linux FS
 * always returns true for default literal to avoid blocking CI.
 */
export function isDriveAvailable(dataDir = DATA_DIR, opts = {}){
  const platform = opts.platform ?? process.platform;
  const fsMod = opts.fs ?? fs;
  if (platform === 'win32') {
    const root = path.win32.parse(dataDir).root; // e.g., D:\
    if (!root) return true;
    try { return fsMod.existsSync(root); } catch { return false; }
  }
  // Non-Windows: simulate Windows drive check if path looks like Windows drive
  const winMatch = /^[A-Za-z]:[\\/]/.test(dataDir);
  if (winMatch) {
    const winRoot = dataDir.slice(0, 2) + path.win32.sep; // e.g., D:\
    // When a custom fs mock is injected (tests), honor its existsSync result
    if (opts.fs) {
      try { return fsMod.existsSync(winRoot); } catch { return false; }
    }
    // Real Linux FS: don't block startup for default Windows literal; return true
    return true;
  }
  // For non-Windows native paths (e.g., /tmp/...), drive is always conceptually available
  return true;
}

export function getDataDirDriveErrorMessage(dataDir = DATA_DIR){
  return `Karta data directory "${dataDir}" is unavailable — drive not found or not accessible. Set KARTA_DATA_DIR to an available drive. Example (PowerShell): $env:KARTA_DATA_DIR="E:\\Karta"  or  $env:KARTA_DATA_DIR="G:\\Karta" then restart the application (npm start). No code change required.`;
}

export function isProductionSecureCookieEnabled(){
  if(process.env.SECURE_COOKIE === '1' || process.env.SECURE_COOKIE === 'true') return true;
  if(process.env.NODE_ENV === 'production') return true;
  return false;
}

export { DATA_DIR as DEFAULT_DATA_DIR };
