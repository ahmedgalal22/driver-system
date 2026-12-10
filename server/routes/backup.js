import express from 'express';
import fs from 'fs';
import crypto from 'crypto';
import { getDB, CHILD_FIRST, PARENT_FIRST, STORES } from '../db.js';
import { RESTORE_MARKER_PATH } from '../config.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { setRestoreInProgress, isRestoreInProgress } from '../middleware/restoreGuard.js';
import { normalizeBackupEntry } from '../utils/normalize.js';
import { quoteId, quoteTable, validateColumn } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';
import { validateHashFormat } from '../auth/store.js';

const router = express.Router();
router.use(authRequired);

const BACKUP_FORMAT_VERSION=2;
const BACKUP_ENTRY_FORMAT='key-value-v1';
const MONETARY_UNIT='EGP-cents'; // integer piastres; 150050 = 1500.50 EGP

function stableJson(value){
  if(Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if(value && typeof value==='object'){
    const proto = Object.getPrototypeOf(value);
    // Handle null-prototype rows from node:sqlite DatabaseSync (null prototype) as well as plain objects
    if(proto===Object.prototype || proto===null){
      return `{${Object.keys(value).sort().map(k=> `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
    }
  }
  return JSON.stringify(value);
}
function perTableHash(rows, keyCol){
  const sorted = [...rows].sort((a,b)=> String(a[keyCol]||'').localeCompare(String(b[keyCol]||'')));
  const h=crypto.createHash('sha256');
  for(const r of sorted){ h.update(stableJson(r)); }
  return h.digest('hex');
}
function captureSnapshot(db){
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  const fkRows = db.prepare('PRAGMA foreign_key_check').all();
  const counts={};
  const hashes={};
  for(const s of STORES){
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    const rows=db.prepare(`SELECT * FROM ${quoteTable(s)}`).all();
    counts[s]=rows.length;
    hashes[s]=perTableHash(rows, keyCol);
  }
  return {integrity, fkCount: fkRows.length, fkRows, counts, hashes};
}
function verifySnapshot(db, expectedCounts, expectedHashes){
  const chk=db.prepare('PRAGMA integrity_check').get();
  if(chk.integrity_check!=='ok') return {ok:false, reason:'integrity_check failed: '+chk.integrity_check};
  const fk=db.prepare('PRAGMA foreign_key_check').all();
  if(fk.length!==0) return {ok:false, reason:'foreign_key_check failed: '+JSON.stringify(fk.slice(0,3))};
  for(const s of STORES){
    const rows=db.prepare(`SELECT * FROM ${quoteTable(s)}`).all();
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    if(expectedCounts && rows.length !== expectedCounts[s]) return {ok:false, reason:`count mismatch ${s}: ${rows.length} vs ${expectedCounts[s]}`};
    if(expectedHashes){
      const h=perTableHash(rows, keyCol);
      if(h !== expectedHashes[s]) return {ok:false, reason:`hash mismatch ${s}`};
    }
  }
  return {ok:true};
}

// Export
router.get('/export', (req,res)=>{
  const db=getDB();
  const storeNames=[...STORES].sort();
  const stores={};
  const recordCounts={};
  const tableHashes={};
  for(const s of storeNames){
    const rows=db.prepare(`SELECT * FROM ${quoteTable(s)}`).all();
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    stores[s]=rows.map(r=> ({key: r[keyCol], value: r}));
    recordCounts[s]=rows.length;
    tableHashes[s]=perTableHash(rows, keyCol);
  }
  const backup={
    _meta:{formatVersion:BACKUP_FORMAT_VERSION, entryFormat:BACKUP_ENTRY_FORMAT, databaseName:'karta.db', databaseVersion:1, exportedAt: new Date().toISOString(), storeNames, recordCounts, tableHashes, monetaryUnit: MONETARY_UNIT},
    stores
  };
  res.json(backup);
});

router.post('/export', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  const storeNames=[...STORES].sort();
  const stores={};
  const recordCounts={};
  const tableHashes={};
  for(const s of storeNames){
    const rows=db.prepare(`SELECT * FROM ${quoteTable(s)}`).all();
    const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
    stores[s]=rows.map(r=> ({key: r[keyCol], value: r}));
    recordCounts[s]=rows.length;
    tableHashes[s]=perTableHash(rows, keyCol);
  }
  const backup={
    _meta:{formatVersion:BACKUP_FORMAT_VERSION, entryFormat:BACKUP_ENTRY_FORMAT, databaseName:'karta.db', databaseVersion:1, exportedAt: new Date().toISOString(), storeNames, recordCounts, tableHashes, monetaryUnit: MONETARY_UNIT},
    stores
  };
  res.json(backup);
});

function isIntegerCentsField(store, field){
  // All monetary fields stored as INTEGER cents per schema
  const moneyByStore={
    receipts:['total'],
    receipt_rows:['driver_price','driver_settlement_price','advance','net','sarf','officeAmount','discount','add'],
    vehicle_ledger:['amount'],
    loadPrices:['price'],
    mainCapitalTreasury:['amount'],
  };
  return (moneyByStore[store]||[]).includes(field);
}
function validateIntegerCentsEntry(store, value){
  for(const col of Object.keys(value)){
    if(isIntegerCentsField(store, col)){
      const v=value[col];
      if(v===null || v===undefined) continue;
      if(typeof v!=='number' || !Number.isInteger(v)) throw new Error(`backup field ${store}.${col} must be integer cents, got ${JSON.stringify(v)}`);
      if(!Number.isSafeInteger(v)) throw new Error(`backup field ${store}.${col} exceeds safe integer`);
    }
  }
}
function validateBackup(backup){
  if(!backup || typeof backup!=='object') throw new Error('backup root must be object');
  if(!backup._meta || backup._meta.formatVersion!==2) throw new Error('unsupported formatVersion');
  if(backup._meta.entryFormat!==BACKUP_ENTRY_FORMAT) throw new Error('entryFormat unsupported');
  if(!backup._meta.monetaryUnit) throw new Error('backup missing monetaryUnit');
  if(backup._meta.monetaryUnit!==MONETARY_UNIT) throw new Error(`unsupported monetaryUnit: ${backup._meta.monetaryUnit}`);
  const storeNames=[...STORES].sort();
  const metaNames=[...(backup._meta.storeNames||[])].sort();
  if(JSON.stringify(metaNames)!==JSON.stringify(storeNames)) throw new Error('store set mismatch');
  for(const s of storeNames){
    if(!Array.isArray(backup.stores[s])) throw new Error(`store ${s} must be array`);
    if(backup._meta.recordCounts[s]!==backup.stores[s].length) throw new Error(`count mismatch ${s}`);
    for(let i=0;i<backup.stores[s].length;i++){
      const e=backup.stores[s][i];
      const norm=normalizeBackupEntry(s, e);
      backup.stores[s][i]=norm;
      const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
      const vKey = norm.value[keyCol];
      const eKey = norm.key;
      if(vKey!=null && String(vKey)!==String(eKey)){
        throw new Error(`key mismatch ${s} index ${i}: ${eKey} vs ${vKey}`);
      }
      // Validate all columns against allowlist to prevent injection via backup file
      for(const col of Object.keys(norm.value)){
        validateColumn(s, col);
      }
      validateIntegerCentsEntry(s, norm.value);
    }
  }
  const admin=backup.stores.adminCredentials;
  if(!admin || admin.length!==1) throw new Error('backup must contain exactly one admin');
  if(admin[0].value.id!=='admin' || !admin[0].value.password_hash || admin[0].value.deleted_at!==null) throw new Error('admin credential invalid');
  // New format: scrypt self-describing; reject old SHA-256 and malformed
  if(!validateHashFormat(admin[0].value.password_hash)) throw new Error('admin password hash malformed or unsupported format');
  if(backup._meta.tableHashes){
    for(const s of storeNames){
      const rows=backup.stores[s].map(e=> e.value);
      const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
      const h=perTableHash(rows, keyCol);
      if(h !== backup._meta.tableHashes[s]) throw new Error(`backup hash mismatch ${s}`);
    }
  }
}

export function performStartupRecovery(){
  if(!isRestoreInProgress()) return {handled:false};
  let marker;
  try{ marker=JSON.parse(fs.readFileSync(RESTORE_MARKER_PATH,'utf8')); }catch{ marker={state:'pending'}; }
  const db=getDB();
  let snap;
  try{ snap=captureSnapshot(db); }catch(e){ snap={integrity:'error', fkCount:999, counts:{}, hashes:{}}; }
  if(marker.state==='pending'){
    if(marker.preRestore){
      const ver=verifySnapshot(db, marker.preRestore.counts, marker.preRestore.hashes);
      if(ver.ok){
        const verified={state:'verified_rollback', verifiedAt: new Date().toISOString(), preRestore: marker.preRestore, current: snap};
        try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify(verified)); }catch{}
        try{ fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
        setRestoreInProgress(false);
        console.log('[startup recovery] verified rollback, marker cleared, service resumed');
        return {handled:true, action:'verified_rollback_cleared', marker:verified};
      } else {
        console.error('[startup recovery] pending marker, verification failed:', ver.reason, 'keeping 503');
        return {handled:true, action:'pending_verification_failed_keep_503', reason: ver.reason};
      }
    } else {
      if(snap.integrity==='ok' && snap.fkCount===0){
        console.warn('[startup recovery] pending marker without preRestore snapshot, but DB integrity ok — clearing marker to resume service. Manual check recommended.');
        try{ fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
        setRestoreInProgress(false);
        return {handled:true, action:'pending_no_snapshot_but_integrity_ok_cleared'};
      } else {
        console.error('[startup recovery] pending marker, integrity/fk failed, keeping 503');
        return {handled:true, action:'pending_integrity_failed_keep_503', snap};
      }
    }
  }
  if(marker.state==='gone'){
    try{ fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
    setRestoreInProgress(false);
    return {handled:true, action:'gone_cleared'};
  }
  if(marker.state==='verified_rollback'){
    try{ fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
    setRestoreInProgress(false);
    return {handled:true, action:'verified_rollback_gone_cleared'};
  }
  return {handled:false};
}

// Restore — one explicit transaction, child-first delete, parent-first insert, defer_foreign_keys, explicit ROLLBACK verification, marker 503
router.post('/restore', originRequired, csrfRequired, (req,res)=>{
  if(isRestoreInProgress()){
    return res.status(503).json({code:'restore_in_progress', message:'Restore already in progress'});
  }
  let backup=req.body;
  if(backup && backup.backup) backup=backup.backup;
  try{
    validateBackup(backup);
  }catch(e){
    console.error('[restore] validation failed:', sanitizeError(e));
    return res.status(400).json({code:'backup_validation', message: sanitizeError(e)});
  }

  const db=getDB();
  const preSnap=captureSnapshot(db);
  const marker={state:'pending', startedAt: new Date().toISOString(), preRestore:{counts: preSnap.counts, hashes: preSnap.hashes}};
  try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify(marker)); }catch{}
  setRestoreInProgress(true);

  try{
    db.exec('BEGIN IMMEDIATE');
    db.exec('PRAGMA defer_foreign_keys=ON');
    for(const s of CHILD_FIRST){
      if(STORES.includes(s)){
        db.prepare(`DELETE FROM ${quoteTable(s)}`).run();
      }
    }
    for(const s of PARENT_FIRST){
      if(!STORES.includes(s)) continue;
      const entries=backup.stores[s] || [];
      for(const e of entries){
        const val=e.value;
        const cols=Object.keys(val);
        for(const c of cols) validateColumn(s, c);
        const sql=`INSERT INTO ${quoteTable(s)} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${cols.map(()=>'?').join(',')})`;
        db.prepare(sql).run(...cols.map(c=> val[c]));
      }
    }
    db.exec('COMMIT');
    // Verification: integrity_check, foreign_key_check, counts, hashes
    const chk=db.prepare('PRAGMA integrity_check').get();
    if(chk.integrity_check!=='ok') throw new Error('integrity_check failed: '+chk.integrity_check);
    const fk=db.prepare('PRAGMA foreign_key_check').all();
    if(fk.length!==0) throw new Error('foreign_key_check failed: '+JSON.stringify(fk.slice(0,3)));
    for(const s of STORES){
      const keyCol = s==='receipt_rows' ? 'row_id' : 'id';
      const rows=db.prepare(`SELECT * FROM ${quoteTable(s)}`).all();
      if(rows.length !== backup._meta.recordCounts[s]) throw new Error(`count mismatch after restore ${s}: ${rows.length} vs ${backup._meta.recordCounts[s]}`);
      if(backup._meta.tableHashes){
        const h=perTableHash(rows, keyCol);
        if(h !== backup._meta.tableHashes[s]) throw new Error(`hash mismatch after restore ${s}`);
      }
    }
    try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify({state:'gone', finishedAt:new Date().toISOString()})); fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
    setRestoreInProgress(false);
    return res.json({ok:true});
  }catch(e){
    console.error('[restore] failed:', sanitizeError(e));
    // Explicit ROLLBACK: failed COMMIT does NOT auto-rollback in SQLite; verify via try
    let rolledBack=false;
    try{ db.exec('ROLLBACK'); rolledBack=true; }catch{}
    if(!rolledBack){
      try{ db.exec('ROLLBACK'); }catch{}
    }
    let postSnap;
    try{ postSnap=captureSnapshot(db); }catch{ postSnap=null; }
    let verified=false;
    let verifyReason=null;
    if(postSnap){
      const v=verifySnapshot(db, preSnap.counts, preSnap.hashes);
      if(v.ok) verified=true; else verifyReason=v.reason;
    } else {
      verifyReason='snapshot capture failed';
    }
    if(verified){
      const verifiedMarker={state:'verified_rollback', verifiedAt: new Date().toISOString(), preRestore:{counts: preSnap.counts, hashes: preSnap.hashes}, current: postSnap, originalError: sanitizeError(e)};
      try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify(verifiedMarker)); }catch{}
      try{ fs.unlinkSync(RESTORE_MARKER_PATH); }catch{}
      setRestoreInProgress(false);
      return res.status(500).json({code:'restore_failed_rolled_back', message: sanitizeError(e), verifiedRollback:true});
    } else {
      const pendingMarker={state:'pending', startedAt: marker.startedAt, error: sanitizeError(e), verifyReason, at: new Date().toISOString(), preRestore:{counts: preSnap.counts, hashes: preSnap.hashes}};
      try{ fs.writeFileSync(RESTORE_MARKER_PATH, JSON.stringify(pendingMarker)); }catch{}
      console.error('[restore] verification after rollback failed, marker retained for manual recovery. See docs/recovery.md');
      return res.status(503).json({code:'restore_failed_verification', message: 'Restore failed and original verification failed. Database may be corrupted. Retain marker and follow docs/recovery.md. '+sanitizeError(e)});
    }
  }
});

// Verification endpoint
router.get('/verify', (req,res)=>{
  const db=getDB();
  const chk=db.prepare('PRAGMA integrity_check').get();
  const fk=db.prepare('PRAGMA foreign_key_check').all();
  const counts=Object.fromEntries(STORES.map(s=> [s, db.prepare(`SELECT count(*) as c FROM ${quoteTable(s)}`).get().c]));
  res.json({integrity: chk.integrity_check, fkViolations: fk.length, storeCounts: counts});
});

export default router;
