import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR, isDriveAvailable, getDataDirDriveErrorMessage, isProductionSecureCookieEnabled as _isSecureEnabled } from './config.js';
import { shouldWarnAboutInsecureProductionCookie } from './auth/store.js';
import { getDB } from './db.js';
import { performStartupRecovery as performBackupRecovery } from './routes/backup.js';
import { isRestoreInProgress } from './middleware/restoreGuard.js';
import fs from 'fs';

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

const server = app.listen({port: PORT, host:'127.0.0.1', exclusive:true}, ()=>{
  console.log(`Karta server listening on ${EXPECTED_ORIGIN}`);
  console.log(`DATA_DIR=${DATA_DIR}`);
});

server.on('error', (err)=>{
  if(err.code==='EADDRINUSE'){
    console.error(`Port ${PORT} already in use — another Karta instance running on same DATA_DIR or unrelated app occupying port. No fallback.`);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

process.on('SIGINT', ()=>{ server.close(()=>process.exit(0)); });
process.on('SIGTERM', ()=>{ server.close(()=>process.exit(0)); });
