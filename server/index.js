import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR, PID_PATH, isDriveAvailable, getDataDirDriveErrorMessage, isProductionSecureCookieEnabled as _isSecureEnabled } from './config.js';
import { shouldWarnAboutInsecureProductionCookie } from './auth/store.js';
import { getDB } from './db.js';
import { performStartupRecovery as performBackupRecovery } from './routes/backup.js';
import { isRestoreInProgress } from './middleware/restoreGuard.js';
import fs from 'fs';
import path from 'path';

// Early drive availability check — fail fast with clear guidance before any fallback
if (!isDriveAvailable(DATA_DIR)) {
  console.error('[startup] ' + getDataDirDriveErrorMessage(DATA_DIR));
  console.error(`[startup] DATA_DIR=${DATA_DIR}`);
  console.error('[startup] Fix: set KARTA_DATA_DIR to an available drive, e.g. in PowerShell: $env:KARTA_DATA_DIR="E:\\Karta" or $env:KARTA_DATA_DIR="G:\\Karta" then run npm start again.');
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

// Write PID file for Windows launcher single-instance and stop mechanism
function writePidFile(){
  try { fs.mkdirSync(path.dirname(PID_PATH), {recursive:true}); } catch {}
  try { fs.writeFileSync(PID_PATH, String(process.pid), 'utf8'); } catch(e){ console.warn('[startup] could not write PID file:', e.message); }
}
function removePidFile(){
  try { if(fs.existsSync(PID_PATH)) fs.unlinkSync(PID_PATH); } catch {}
}
writePidFile();

const server = app.listen({port: PORT, host:'127.0.0.1', exclusive:true}, ()=>{
  console.log(`Karta server listening on ${EXPECTED_ORIGIN}`);
  console.log(`DATA_DIR=${DATA_DIR}`);
  // Re-write PID after successful listen (ensures DATA_DIR exists)
  writePidFile();
});

server.on('error', (err)=>{
  if(err.code==='EADDRINUSE'){
    console.error(`Port ${PORT} already in use — another Karta instance running on same DATA_DIR or unrelated app occupying port. No fallback.`);
    try { if(fs.existsSync(PID_PATH)) { const existingPid=fs.readFileSync(PID_PATH,'utf8').trim(); if(!existingPid) removePidFile(); }} catch {}
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

function gracefulShutdown(signal){
  removePidFile();
  try { server.close(()=>process.exit(0)); } catch { process.exit(0); }
  // Failsafe: force exit after 3s
  setTimeout(()=>{ try{ removePidFile(); }catch{}; process.exit(0); }, 3000).unref();
}
process.on('SIGINT', ()=> gracefulShutdown('SIGINT'));
process.on('SIGTERM', ()=> gracefulShutdown('SIGTERM'));
process.on('exit', ()=>{ try{ removePidFile(); }catch{} });
process.on('uncaughtException', (e)=>{ console.error('[startup] uncaughtException:', e); removePidFile(); process.exit(1); });
