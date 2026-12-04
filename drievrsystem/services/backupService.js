/**
 * backupService.js — SQLite backup contract helpers
 */
export const BACKUP_FORMAT_VERSION = 2;
export const BACKUP_ENTRY_FORMAT = 'key-value-v1';
export function createExclusiveOperationGuard(){
  let active=false;
  return Object.freeze({
    tryAcquire(){ if(active) return false; active=true; return true; },
    release(){ active=false; },
    get active(){ return active; },
  });
}
export class BackupRestoreError extends Error {
  constructor(phase, cause){ super(cause?.message||String(cause||'backup restore failed')); this.name='BackupRestoreError'; this.phase=phase; this.cause=cause; }
}
export function parseBackupJson(text){
  if(typeof text!=='string') throw new Error('[Backup] backup file must be text.');
  try{ return JSON.parse(text);}catch{ throw new Error('[Backup] backup file is not valid JSON.'); }
}
// SQLite export/import is handled by server /api/backup/* endpoints
export async function createBackupSnapshot(){ throw new Error('Use /api/backup/export'); }
export function validateBackupSnapshot(){ throw new Error('Use server validation'); }
export async function restoreValidatedBackup(){ throw new Error('Use /api/backup/restore'); }
export async function restoreAndVerifyBackup(){ throw new Error('Use /api/backup/restore'); }
export async function verifyRestoredBackup(){ throw new Error('Use /api/backup/verify'); }
export function serializeBackupSnapshot(){ throw new Error('Use server export'); }
export function getActiveStoreNames(){ throw new Error('Use server export'); }
