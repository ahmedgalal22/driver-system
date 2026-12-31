import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR, DB_PATH, PID_PATH, LOCK_PATH, isDriveAvailable, getDataDirDriveErrorMessage, isProductionSecureCookieEnabled as _isSecureEnabled, isValidPidString, isSafeDataDirPath, formatLockContent, parseLockContent, getExpectedScriptPath, normalizeScriptPathForMatch, isExpectedScriptInCmdline } from './config.js';
import { shouldWarnAboutInsecureProductionCookie } from './auth/store.js';
import { getDB } from './db.js';
import { performStartupRecovery as performBackupRecovery } from './routes/backup.js';
import { isRestoreInProgress } from './middleware/restoreGuard.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { verifyProcessIdentity, shouldDeleteLockAfterVerify } from './process-verify.js';

// Resolve expected script path for this installation (for lock ownership)
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXPECTED_SCRIPT = path.join(path.resolve(__dirname, '..'), 'server', 'index.js');

// Early drive availability check — fail fast with clear guidance before any fallback
if (!isDriveAvailable(DATA_DIR)) {
  console.error('[startup] ' + getDataDirDriveErrorMessage(DATA_DIR));
  console.error(`[startup] DATA_DIR=${DATA_DIR}`);
  console.error('[startup] Fix: set KARTA_DATA_DIR to an available drive, e.g. in PowerShell: $env:KARTA_DATA_DIR="E:\\Karta" or $env:KARTA_DATA_DIR="G:\\Karta" then run npm start again.');
  process.exit(1);
}

// Validate DATA_DIR for injection safety
if (!isSafeDataDirPath(DATA_DIR)) {
  console.error(`[startup] KARTA_DATA_DIR contains unsafe characters: "${DATA_DIR}" — rejected to prevent command injection. Use a plain path like D:\\KartaData or E:\\KartaData without symbols & | < > ^ " % ! etc.`);
  process.exit(1);
}

// Startup recovery: verify marker states before listening
try{
  getDB();
  const res = performBackupRecovery();
  if(res && res.handled){
    console.log(`[startup] recovery handled: ${res.action}`);
  }
  if(isRestoreInProgress()){
    console.error('[startup] restore marker still pending after recovery — service will serve 503 for business routes until manual recovery (see docs/recovery.md)');
  }
}catch(e){
  const msg = e && e.message ? e.message : String(e);
  if (e && e.code === 'KARTA_DB_REFUSED') {
    // Data-safety refusal: the database was left exactly as it was. Never continue
    // with a database the app could not open safely.
    console.error('[startup] ' + msg);
    console.error(`[startup] database=${DB_PATH} — left unchanged; no file was deleted`);
    console.error('[startup] Fix: back up the data folder, then either point KARTA_DATA_DIR at another folder or ask for the database to be upgraded. Nothing was deleted.');
    process.exit(3);
  }
  console.error('[startup] recovery check failed:', msg);
  if (msg.includes('KARTA_DATA_DIR') || msg.includes('is unavailable') || msg.includes('Failed to create Karta data directory')) {
    console.error(`[startup] DATA_DIR=${DATA_DIR} — ${msg}`);
    console.error('[startup] Fix: set KARTA_DATA_DIR to an available drive, e.g. in PowerShell: $env:KARTA_DATA_DIR="E:\\Karta" or $env:KARTA_DATA_DIR="G:\\Karta"');
    process.exit(1);
  }
}

// Secure cookie production check: warn if production without Secure flag
try{
  if(shouldWarnAboutInsecureProductionCookie()){
    console.warn('[startup] WARNING: NODE_ENV=production without SECURE_COOKIE — session cookies will lack Secure flag. Set SECURE_COOKIE=1 when terminating TLS, or use http-only local deployment.');
  }
  if(_isSecureEnabled()){
    console.log('[startup] Secure cookie enabled (production HTTPS)');
  }
}catch{}

const app = createApp();

// --- PID and LOCK helpers with strict ownership — Node is sole owner ---
function writePidFile(){
  try { fs.mkdirSync(path.dirname(PID_PATH), {recursive:true}); } catch {}
  try { fs.writeFileSync(PID_PATH, String(process.pid), 'utf8'); } catch(e){ console.warn('[startup] could not write PID file:', e.message); }
}
function writeLockFile(){
  // DEPRECATED: atomic publication is done in acquireLock before listen.
  // This function is kept for backward compat but must NOT be used to overwrite LOCK_PATH.
  // It is intentionally no-op to avoid non-exclusive overwrite race.
  console.warn('[startup] writeLockFile() deprecated — lock already atomically published before listen');
}

// Coordination file for serializing stale recovery — short-lived, startup only
function coordPathForLock(){ return path.join(path.dirname(LOCK_PATH), '.karta.acquire.lock'); }
function acquireCoordination(){
  const coordPath = coordPathForLock();
  try{ fs.mkdirSync(path.dirname(coordPath), {recursive:true}); }catch{}
  // Unique ownership token — PID alone can be reused, use crypto random
  const token = `${process.pid}.${Date.now()}.${crypto.randomBytes(16).toString('hex')}`;
  try{
    const fd = fs.openSync(coordPath, 'wx');
    try{
      const info = JSON.stringify({ pid: process.pid, at: Date.now(), script: EXPECTED_SCRIPT, token });
      fs.writeSync(fd, info, 0, 'utf8');
      if(typeof fs.fsyncSync === 'function') try{ fs.fsyncSync(fd); }catch{}
    }finally{ try{ fs.closeSync(fd); }catch{} }
    return { acquired:true, path: coordPath, token };
  }catch(e){
    if(e.code === 'EEXIST'){
      return { acquired:false, path: coordPath, reason:'exists', error:e };
    }
    throw e;
  }
}
function releaseCoordination(coord){
  if(!coord || !coord.acquired || !coord.token) return;
  try{
    const raw = fs.readFileSync(coord.path, 'utf8');
    let parsed;
    try{ parsed = JSON.parse(raw); }catch{ return; } // malformed — preserve
    if(!parsed || typeof parsed.token !== 'string') return; // missing/invalid — preserve
    if(parsed.token !== coord.token) return; // replacement — preserve
    // Only our exact token → safe to delete
    fs.unlinkSync(coord.path);
  }catch(e){
    if(e.code === 'ENOENT') return; // missing — safe, already gone
    // Any other read/parse error → preserve to avoid deleting another's file
    return;
  }
}
export { acquireCoordination as _acquireCoordinationForTests, releaseCoordination as _releaseCoordinationForTests, coordPathForLock as _coordPathForLockForTests };

// Atomic lock publication: no observer can see empty/partial LOCK_PATH
// Returns { ok:true, tmpPath, content } on success, { ok:false, reason, tmpPath } if exists, throws on unsupported
let ownedLockRaw = null; // exact JSON string we published and own
function publishLockAtomically(content){
  const dir = path.dirname(LOCK_PATH);
  try{ fs.mkdirSync(dir,{recursive:true}); }catch{}
  // Unique temp in same directory — never mistaken for real lock (pattern .tmp.)
  const unique = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = path.join(dir, `karta.lock.tmp.${unique}`);
  let fd = null;
  try{
    fd = fs.openSync(tmpPath, 'wx');
    fs.writeSync(fd, content, 0, 'utf8');
    if(typeof fs.fsyncSync === 'function') try{ fs.fsyncSync(fd); }catch{}
    fs.closeSync(fd); fd = null;
    // Atomic no-replace publish: hard-link already-complete file to LOCK_PATH
    // On Windows NTFS and Linux, linkSync fails with EEXIST if destination exists — never overwrites
    try{
      fs.linkSync(tmpPath, LOCK_PATH);
      ownedLockRaw = content;
      return { ok:true, tmpPath, content };
    }catch(e){
      if(e.code === 'EEXIST'){
        return { ok:false, reason:'exists', tmpPath, error:e };
      }
      // Unsupported filesystem (e.g., cross-device) — fail safely, do not fallback to non-atomic
      throw new Error(`[startup] Atomic lock publication unsupported: linkSync failed with ${e.code}: ${e.message}. Do not use non-atomic fallback.`);
    }
  }finally{
    if(fd !== null){ try{ fs.closeSync(fd); }catch{} }
    // Cleanup only our own temp — never delete another startup's temp
    if(tmpPath){
      try{ if(fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); }catch{}
    }
  }
}

function readFirstLineStrict(filePath){
  try{
    const raw = fs.readFileSync(filePath,'utf8');
    const lines = raw.split(/\r?\n/).map(l=>l.trim()).filter(l=>l!=='');
    if(lines.length===0) return { valid:false, malformed:true, value:'' };
    if(lines.length>1) return { valid:false, malformed:true, value:lines[0], raw };
    const first = lines[0];
    if(!isValidPidString(first)) return { valid:false, malformed:true, value:first, raw };
    return { valid:true, malformed:false, value:first, raw };
  }catch{ return { valid:false, malformed:false, value:'', raw:'' } }
}

function removeOwnPidFile(){
  try{
    if(!fs.existsSync(PID_PATH)) return;
    const info = readFirstLineStrict(PID_PATH);
    if(!info.valid){
      console.warn('[shutdown] PID file malformed, removing stale file');
      fs.unlinkSync(PID_PATH);
      return;
    }
    if(info.value === String(process.pid)){
      fs.unlinkSync(PID_PATH);
    } else {
      console.warn(`[shutdown] PID file belongs to ${info.value}, not current ${process.pid}, preserving`);
    }
  }catch{}
}
function removeOwnLockFile(){
  try{
    if(!fs.existsSync(LOCK_PATH)) return;
    const raw = fs.readFileSync(LOCK_PATH,'utf8');
    const info = parseLockContent(raw);
    if(!info.valid){
      // Malformed/empty with no PID is unverifiable — preserve, do not delete (spec 2)
      if(!info.pid){
        console.warn(`[shutdown] LOCK file malformed with no PID — unverifiable, preserving`);
        return;
      }
      // Malformed but has PID: only remove if exactly ours
      if(info.pid === String(process.pid)){
        // If we own it, ensure file hasn't been replaced by another process since we published
        if(ownedLockRaw && raw !== ownedLockRaw){
          console.warn(`[shutdown] LOCK file pid matches but content changed — replacement lock, preserving`);
          return;
        }
        fs.unlinkSync(LOCK_PATH);
      } else {
        console.warn(`[shutdown] LOCK file malformed belongs to PID ${info.pid}, not current ${process.pid}, preserving`);
      }
      return;
    }
    if(info.pid === String(process.pid)){
      if(ownedLockRaw && raw !== ownedLockRaw){
        console.warn(`[shutdown] LOCK file belongs to my PID but content differs — replacement, preserving`);
        return;
      }
      fs.unlinkSync(LOCK_PATH);
    } else {
      console.warn(`[shutdown] LOCK file belongs to PID ${info.pid}, not current ${process.pid}, preserving`);
    }
  }catch{}
}

function acquireLock(opts = {}){
  const expectedScript = EXPECTED_SCRIPT;
  const attemptAcquire = (retryAllowed=true, heldCoord=null)=>{
    // Serialize stale recovery via short-lived exclusive coordination file
    // This prevents two recoverers from both passing revalidation and deleting each other's new lock
    let coord = heldCoord;
    let acquiredHere = false;
    if(!coord){
      try{
        coord = acquireCoordination();
      }catch(e){
        console.error(`[startup] coordination acquire failed: ${e.message}`);
        return false;
      }
      if(!coord.acquired){
        console.warn(`[startup] another startup is acquiring lock (coordination held at ${coord.path}) — preserving existing lock ${LOCK_PATH}`);
        console.error(`[startup] If this persists, manually check ${coord.path} and ${LOCK_PATH}; remove coordination file only if no startup is running (health http://127.0.0.1:${PORT}/api/health). Preserving to avoid deleting replacement lock.`);
        return false;
      }
      acquiredHere = true;
    }
    try{
      // First try atomic publication while holding coordination
      const content = formatLockContent(process.pid, expectedScript, DATA_DIR);
      let pub;
      try{
        pub = publishLockAtomically(content);
      }catch(e){
        console.error(e.message);
        return false;
      }
      if(pub.ok){
        return true;
      }
      if(pub.reason !== 'exists'){
        console.warn('[startup] lock acquire error: publication failed', pub.reason);
        return false;
      }
      // Exists: parse and verify ownership with native Windows/Linux verification
      let raw, originalRaw;
      try{ raw = fs.readFileSync(LOCK_PATH,'utf8'); originalRaw = raw; }catch{ return false; }
      const info = parseLockContent(raw);

      // Malformed/empty/missing PID → unknown, preserve — never auto-delete
      let pidToVerify = info.pid;
      if(!info.valid){
        pidToVerify = info.pid || null;
        if(!pidToVerify || !isValidPidString(pidToVerify)){
          const empty = raw.trim() === '';
          const reason = empty ? 'empty-lock' : (!info.pid ? 'missing-pid' : 'invalid-pid-format');
          console.warn(`[startup] lock held but identity unverifiable (${reason}) — malformed, preserving`);
          console.error(`[startup] Lock verification returned unknown: ${reason}. Preserving lock ${LOCK_PATH}. Check health http://127.0.0.1:${PORT}/api/health and if not responding, manually remove lock only after verifying lock is not active. Raw: ${raw.slice(0,200)}`);
          return false;
        }
        // Has PID but malformed JSON — still verify (legacy or torn but has pid)
      }

      if(info.valid && info.pid === String(process.pid)){
        // Already our lock (re-acquired after coordination) — verify still matches owned content if any
        if(ownedLockRaw && raw !== ownedLockRaw){
          console.warn(`[startup] lock pid matches but content differs — replacement, preserving`);
          return false;
        }
        return true; // already owned
      }

      // Replaces legacy win32-verify-not-implemented-safefail stub — now uses native CIM verification via PowerShell
      // verifyKartaProcess win32-verify-not-implemented-safefail is superseded by verifyProcessIdentity (see server/process-verify.js)
      const verifyOpts = { ...opts, platform: opts.platform || process.platform };
      const verifyResult = verifyProcessIdentity(pidToVerify, info, expectedScript, DATA_DIR, verifyOpts);

      if(verifyResult.status === 'verified-karta'){
        console.warn(`[startup] lock held by active Karta PID ${info.pid}, not starting duplicate`);
        return false;
      }
      if(verifyResult.status === 'process-not-found' || verifyResult.status === 'different-process'){
        console.warn(`[startup] stale lock from PID ${info.pid} (${verifyResult.reason}), attempting safe recovery`);
        // Safe deletion: re-read before deleting to prevent race — confirm lock still same record
        // Coordination ensures no second recoverer can interleave between this re-read and unlink+publish
        let latestRaw;
        try{ latestRaw = fs.readFileSync(LOCK_PATH,'utf8'); }catch{ return false; }
        const deletionCheck = shouldDeleteLockAfterVerify(latestRaw, originalRaw, verifyResult);
        if(!deletionCheck.shouldDelete){
          console.warn(`[startup] stale lock recovery aborted: ${deletionCheck.reason} — preserving`);
          return false;
        }
        if(retryAllowed){
          try{ fs.unlinkSync(LOCK_PATH); }catch{ return false; }
          // Retry publication while still holding coordination (pass coord to avoid re-acquiring)
          return attemptAcquire(false, coord);
        }
        return false;
      }
      // unknown
      console.warn(`[startup] lock held by PID ${info.pid} but identity unverifiable (${verifyResult.reason}), not deleting`);
      console.error(`[startup] Lock verification returned unknown: ${verifyResult.reason}. Preserving lock ${LOCK_PATH}. Check health http://127.0.0.1:${PORT}/api/health and if not responding, manually remove lock only after verifying PID ${info.pid} is not Karta.`);
      return false;
    }catch(e){
      console.warn('[startup] lock verify error:', e.message);
      return false;
    }finally{
      if(acquiredHere && coord){
        releaseCoordination(coord);
      }
    }
  };
  const ok = attemptAcquire(true);
  if(!ok){
    console.error(`[startup] Another Karta instance holds lock ${LOCK_PATH}. If this is stale after crash, remove it manually or ensure previous process exited.`);
  }
  return ok;
}

// Acquire lock before listening to prevent concurrent races — Node sole owner
if(!acquireLock()){
  console.error(`[startup] Failed to acquire single-instance lock. Another instance may be starting or running for DATA_DIR=${DATA_DIR}.`);
  console.error(`[startup] If previous instance crashed, check health http://127.0.0.1:${PORT}/api/health and remove stale ${LOCK_PATH} only if health not ok.`);
  process.exit(1);
}

const server = app.listen({port: PORT, host:'127.0.0.1', exclusive:true}, ()=>{
  console.log(`Karta server listening on ${EXPECTED_ORIGIN}`);
  console.log(`DATA_DIR=${DATA_DIR}`);
  // Write PID only after successful bind — prevents misleading PID on startup failure
  writePidFile();
  // Lock already atomically published before listen; verify still owned (no overwrite)
  try{
    const cur = fs.readFileSync(LOCK_PATH,'utf8');
    if(cur !== ownedLockRaw){
      console.error(`[startup] lock changed after listen — expected own lock, found different content. Shutting down to avoid split-brain`);
      try{ server.close(()=>process.exit(1)); }catch{ process.exit(1); }
      setTimeout(()=>process.exit(1),2000).unref();
      return;
    }
  }catch(e){
    console.error(`[startup] lock missing after listen: ${e.message}`);
  }
});

server.on('error', (err)=>{
  if(err.code==='EADDRINUSE'){
    console.error(`Port ${PORT} already in use — another Karta instance running on same DATA_DIR or unrelated app occupying port. No fallback.`);
    try{ removeOwnLockFile(); }catch{}
    process.exit(1);
  }
  console.error(err);
  try{ removeOwnLockFile(); }catch{}
  process.exit(1);
});

function gracefulShutdown(signal){
  removeOwnPidFile();
  removeOwnLockFile();
  try { server.close(()=>process.exit(0)); } catch { process.exit(0); }
  setTimeout(()=>{ try{ removeOwnPidFile(); removeOwnLockFile(); }catch{}; process.exit(0); }, 3000).unref();
}
process.on('SIGINT', ()=> gracefulShutdown('SIGINT'));
process.on('SIGTERM', ()=> gracefulShutdown('SIGTERM'));
process.on('SIGBREAK', ()=> gracefulShutdown('SIGBREAK'));
process.on('SIGHUP', ()=> gracefulShutdown('SIGHUP'));
process.on('exit', ()=>{ try{ removeOwnPidFile(); removeOwnLockFile(); }catch{} });
process.on('uncaughtException', (e)=>{ console.error('[startup] uncaughtException:', e); removeOwnPidFile(); removeOwnLockFile(); process.exit(1); });
process.on('unhandledRejection', (e)=>{ console.error('[startup] unhandledRejection:', e); });

export { isValidPidString as _isValidPidStringForTests };
export { verifyProcessIdentity as _verifyProcessIdentityForTests };

