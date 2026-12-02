import fs from 'fs';
import { RESTORE_MARKER_PATH } from '../config.js';

let restoreInProgress = false;

export function setRestoreInProgress(v){ restoreInProgress = v; }
export function isRestoreInProgress(){
  if(restoreInProgress) return true;
  if(fs.existsSync(RESTORE_MARKER_PATH)){
    try{
      const j = JSON.parse(fs.readFileSync(RESTORE_MARKER_PATH,'utf8'));
      if(j.state && j.state !== 'gone') return true;
    }catch{}
    return true;
  }
  return false;
}

export function restoreGuardMiddleware(req,res,next){
  // Allow health and backup status even during restore? Spec says 503 for business routes
  // We return 503 for all except /api/backup/* and /api/health
  if(isRestoreInProgress()){
    const p = req.path;
    if(p.startsWith('/api/backup') || p.startsWith('/api/health') || p.startsWith('/api/auth/status')) return next();
    return res.status(503).json({code:'restore_in_progress', message:'Restore in progress, try later'});
  }
  next();
}
