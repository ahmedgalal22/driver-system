import { createApp } from './app.js';
import { PORT, EXPECTED_ORIGIN, DATA_DIR, isProductionSecureCookieEnabled as _isSecureEnabled } from './config.js';
import { shouldWarnAboutInsecureProductionCookie } from './auth/store.js';
import { getDB } from './db.js';
import { performStartupRecovery as performBackupRecovery } from './routes/backup.js';
import { isRestoreInProgress } from './middleware/restoreGuard.js';
import fs from 'fs';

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
  console.error('[startup] recovery check failed:', e.message);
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
