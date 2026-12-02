import fs from 'fs';
import { RESTORE_MARKER_PATH } from '../config.js';

let restoreInProgress = false;

export function setRestoreInProgress(v){ restoreInProgress = v; }
export function isRestoreInProgress(){
  if(restoreInProgress) return true;
  if(fs.existsSync(RESTORE_MARKER_PATH)){
    try{
      const j = JSON.parse(fs.readFileSync(RESTORE_MARKER_PATH,'utf8'));
      // Only pending blocks; gone/verified_rollback are transient states prior to unlink
      if(j.state && j.state !== 'gone' && j.state !== 'verified_rollback') return true;
      // If file exists but state is gone/verified_rollback, we still treat as blocked until unlink succeeds
      // To avoid race, treat any existing file as blocking unless we successfully handled startup recovery
      // Startup recovery clears verified states, so any remaining file here is pending
      if(j.state === 'pending') return true;
      if(j.state === 'gone' || j.state === 'verified_rollback') return true;
    }catch{
      return true;
    }
    return true;
  }
  return false;
}

export function restoreGuardMiddleware(req,res,next){
  if(isRestoreInProgress()){
    const p = req.path;
    // Allowed during restore: health, backup export/verify/status, auth status
    // Business routes must 503: offices, vehicles, drivers, owners, receipts, vehicle ledger/balance
    if(p.startsWith('/api/backup') || p.startsWith('/api/health') || p.startsWith('/api/auth/status') || p.startsWith('/api/auth/csrf')) return next();
    return res.status(503).json({code:'restore_in_progress', message:'Restore in progress, try later'});
  }
  next();
}
