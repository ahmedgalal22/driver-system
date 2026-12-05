import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR, PID_PATH, LOCK_PATH, isDriveAvailable, getDataDirDriveErrorMessage, isProductionSecureCookieEnabled as _isSecureEnabled, isValidPidString, isSafeDataDirPath, formatLockContent, parseLockContent, getExpectedScriptPath, normalizeScriptPathForMatch, isExpectedScriptInCmdline } from './config.js';
import { shouldWarnAboutInsecureProductionCookie } from './auth/store.js';
import { getDB } from './db.js';
import { performStartupRecovery as performBackupRecovery } from './routes/backup.js';
import { isRestoreInProgress } from './middleware/restoreGuard.js';
import fs from 'fs';
import path from 'path';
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
  console.error(`[startup] KARTA_DATA_DIR contains unsafe characters: "${DATA_DIR}" — rejected to prevent command injection. Use a plain path like D:\\Karta or E:\\Karta without symbols & | < > ^ " % ! etc.`);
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
  try { fs.mkdirSync(path.dirname(LOCK_PATH), {recursive:true}); } catch {}
  try {
    const content = formatLockContent(process.pid, EXPECTED_SCRIPT, DATA_DIR);
    fs.writeFileSync(LOCK_PATH, content, 'utf8');
  } catch(e){ console.warn('[startup] could not write LOCK file:', e.message); }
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
      // Only delete malformed without PID (truly corrupted); malformed but extracted PID must go through verification path
      if(!info.pid){
        console.warn('[shutdown] LOCK file malformed with no PID — stale corrupted, removing');
        fs.unlinkSync(LOCK_PATH); return;
      }
      // Malformed but has PID: could be another instance's lock changed mid-write — preserve, let acquisition handle via verification
      if(info.pid === String(process.pid)){
        fs.unlinkSync(LOCK_PATH);
      } else {
        console.warn(`[shutdown] LOCK file malformed belongs to PID ${info.pid}, not current ${process.pid}, preserving`);
      }
      return;
    }
    if(info.pid === String(process.pid)){
      fs.unlinkSync(LOCK_PATH);
    } else {
      console.warn(`[shutdown] LOCK file belongs to PID ${info.pid}, not current ${process.pid}, preserving`);
    }
  }catch{}
}

function acquireLock(opts = {}){
  const expectedScript = EXPECTED_SCRIPT;
  const attemptAcquire = (retryAllowed=true)=>{
    try{
      fs.mkdirSync(path.dirname(LOCK_PATH), {recursive:true});
      const fd = fs.openSync(LOCK_PATH, 'wx');
      const content = formatLockContent(process.pid, expectedScript, DATA_DIR);
      fs.writeSync(fd, content, 0, 'utf8');
      fs.closeSync(fd);
      return true;
    }catch(e){
      if(e.code!=='EEXIST') {
        console.warn('[startup] lock acquire error:', e.message);
        return false;
      }
      // Exists: parse and verify ownership with native Windows/Linux verification
      let raw, originalRaw;
      try{ raw = fs.readFileSync(LOCK_PATH,'utf8'); originalRaw = raw; }catch{ return false; }
      const info = parseLockContent(raw);

      // Determine PID to verify — for malformed, try to extract PID if possible
      let pidToVerify = info.pid;
      if(!info.valid){
        pidToVerify = info.pid || null;
        if(!pidToVerify || !isValidPidString(pidToVerify)){
          console.warn('[startup] malformed lock with no valid PID — treating as stale corrupted, recovering');
          // Safe deletion with revalidation: confirm lock unchanged
          let latestRaw;
          try{ latestRaw = fs.readFileSync(LOCK_PATH,'utf8'); }catch{ return false; }
          if(latestRaw !== originalRaw){
            console.warn('[startup] stale lock recovery aborted: lock-changed-between-inspection-and-deletion — preserving');
            return false;
          }
          if(retryAllowed){ try{ fs.unlinkSync(LOCK_PATH); }catch{ return false; } return attemptAcquire(false); }
          return false;
        }
        // Has PID but malformed JSON — still verify
      }

      if(info.valid && info.pid === String(process.pid)){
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
        let latestRaw;
        try{ latestRaw = fs.readFileSync(LOCK_PATH,'utf8'); }catch{ return false; }
        const deletionCheck = shouldDeleteLockAfterVerify(latestRaw, originalRaw, verifyResult);
        if(!deletionCheck.shouldDelete){
          console.warn(`[startup] stale lock recovery aborted: ${deletionCheck.reason} — preserving`);
          return false;
        }
        if(retryAllowed){
          try{ fs.unlinkSync(LOCK_PATH); }catch{ return false; }
          return attemptAcquire(false);
        }
        return false;
      }
      // unknown
      console.warn(`[startup] lock held by PID ${info.pid} but identity unverifiable (${verifyResult.reason}), not deleting`);
      console.error(`[startup] Lock verification returned unknown: ${verifyResult.reason}. Preserving lock ${LOCK_PATH}. Check health http://127.0.0.1:${PORT}/api/health and if not responding, manually remove lock only after verifying PID ${info.pid} is not Karta.`);
      return false;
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
  writeLockFile();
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

