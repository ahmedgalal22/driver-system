import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getDB, CHILD_FIRST, PARENT_FIRST, STORES } from '../db.js';
import { DB_PATH, DATA_DIR, RESTORE_MARKER_PATH } from '../config.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { setRestoreInProgress, isRestoreInProgress } from '../middleware/restoreGuard.js';
import { normalizeBackupEntry } from '../utils/normalize.js';

const router = express.Router();
router.use(authRequired);

const BACKUP_FORMAT_VERSION=2;
const BACKUP_ENTRY_FORMAT='key-value-v1';

// Export
router.get('/export', (req,res)=>{
  const db=getDB();
  const storeNames=[...STORES].sort();
  const stores={};
  const recordCounts={};
  for(const s of storeNames){
    const rows=db.prepare(`SELECT * FROM ${s}`).all();
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    stores[s]=rows.map(r=> ({key: r[keyCol], value: r}));
    recordCounts[s]=rows.length;
  }
  const backup={
    _meta:{formatVersion:BACKUP_FORMAT_VERSION, entryFormat:BACKUP_ENTRY_FORMAT, databaseName:'karta.db', databaseVersion:1, exportedAt: new Date().toISOString(), storeNames, recordCounts},
    stores
  };
  res.json(backup);
});

router.post('/export', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  const storeNames=[...STORES].sort();
  const stores={};
  const recordCounts={};
  for(const s of storeNames){
    const rows=db.prepare(`SELECT * FROM ${s}`).all();
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    stores[s]=rows.map(r=> ({key: r[keyCol], value: r}));
    recordCounts[s]=rows.length;
  }
  const backup={
    _meta:{formatVersion:BACKUP_FORMAT_VERSION, entryFormat:BACKUP_ENTRY_FORMAT, databaseName:'karta.db', databaseVersion:1, exportedAt: new Date().toISOString(), storeNames, recordCounts},
    stores
  };
  res.json(backup);
});

function validateBackup(backup){
  if(!backup || typeof backup!=='object') throw new Error('backup root must be object');
  if(!backup._meta || backup._meta.formatVersion!==2) throw new Error('unsupported formatVersion');
  if(backup._meta.entryFormat!==BACKUP_ENTRY_FORMAT) throw new Error('entryFormat unsupported');
  const storeNames=[...STORES].sort();
  const metaNames=[...(backup._meta.storeNames||[])].sort();
  if(JSON.stringify(metaNames)!==JSON.stringify(storeNames)) throw new Error('store set mismatch');
  for(const s of storeNames){
    if(!Array.isArray(backup.stores[s])) throw new Error(`store ${s} must be array`);
    if(backup._meta.recordCounts[s]!==backup.stores[s].length) throw new Error(`count mismatch ${s}`);
    // Normalize numeric driver ids to string before validation
    for(let i=0;i<backup.stores[s].length;i++){
      const e=backup.stores[s][i];
      const norm=normalizeBackupEntry(s, e);
      backup.stores[s][i]=norm;
      // key-path validation: value's keyPath must equal entry.key (string-normalized)
      const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
      const vKey = norm.value[keyCol];
      const eKey = norm.key;
      if(vKey!=null && String(vKey)!==String(eKey)){
        throw new Error(`key mismatch ${s} index ${i}: ${eKey} vs ${vKey}`);
      }
    }
  }
  const admin=backup.stores.adminCredentials;
  if(!admin || admin.length!==1) throw new Error('backup must contain exactly one admin');
  if(admin[0].value.id!=='admin' || !admin[0].value.password_hash || admin[0].value.deleted_at!==null) throw new Error('admin credential invalid');
}

// Restore — one explicit transaction, child-first delete, parent-first insert, defer_foreign_keys, explicit ROLLBACK, marker 503
router.post('/restore', originRequired, csrfRequired, (req,res)=>{
  if(isRestoreInProgress()){
    return res.status(503).json({code:'restore_in_progress', message:'Restore already in progress'});
  }
  let backup=req.body;
  // Support {backup:{...}} wrapper
  if(backup && backup.backup) backup=backup.backup;
  try{
    validateBackup(backup);
  }catch(e){
    return res.status(400).json({code:'backup_validation', message:e.message});
  }

  const db=getDB();
  // Create restore marker pending
  const marker={state:'pending', startedAt: new Date().toISOString()};
  try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify(marker)); }catch{}
  setRestoreInProgress(true);

  // Explicit app-enforced 503 — BEGIN IMMEDIATE alone does not provide it; we enforce via middleware
  let committed=false;
  try{
    db.exec('BEGIN IMMEDIATE'); // one explicit transaction
    db.exec('PRAGMA defer_foreign_keys=ON'); // defers all FKs regardless of DEFERRABLE per implementation notes
    // Child-first deletion — ensures RESTRICT (immediate even when deferred) passes
    for(const s of CHILD_FIRST){
      if(STORES.includes(s)){
        db.prepare(`DELETE FROM ${s}`).run();
      }
    }
    // Parent-first insertion
    for(const s of PARENT_FIRST){
      if(!STORES.includes(s)) continue;
      const entries=backup.stores[s] || [];
      for(const e of entries){
        const val=e.value;
        // Normalize before insert (numeric -> string already done)
        const cols=Object.keys(val);
        const ph=cols.map(()=>'?').join(',');
        const sql=`INSERT INTO ${s} (${cols.join(',')}) VALUES (${ph})`;
        db.prepare(sql).run(...cols.map(c=> val[c]));
      }
    }
    db.exec('COMMIT');
    committed=true;
    // Verification: integrity_check + counts
    const chk=db.prepare('PRAGMA integrity_check').get();
    if(chk.integrity_check!=='ok') throw new Error('integrity_check failed: '+chk.integrity_check);
    // Update marker to gone
    try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify({state:'gone', finishedAt:new Date().toISOString()})); fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
    setRestoreInProgress(false);
    return res.json({ok:true});
  }catch(e){
    // Explicit ROLLBACK if transaction remains active — failed COMMIT does NOT auto-rollback
    try{
      // Check if transaction active by trying rollback
      db.exec('ROLLBACK');
    }catch{}
    // Do NOT remove marker until rollback completed — keep 503
    try{
      fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify({state:'pending', error:e.message, at:new Date().toISOString()}));
    }catch{}
    // Keep restoreInProgress true so 503 remains until operator retries or manual recovery
    // For test, we leave marker but return error; caller can retry after fixing backup
    // Explicitly keep restore guard active
    return res.status(500).json({code:'restore_failed', message:e.message});
  }
});

// Verification endpoint
router.get('/verify', (req,res)=>{
  const db=getDB();
  const chk=db.prepare('PRAGMA integrity_check').get();
  res.json({integrity: chk.integrity_check, storeCounts: Object.fromEntries(STORES.map(s=> [s, db.prepare(`SELECT count(*) as c FROM ${s}`).get().c]))});
});

export default router;
