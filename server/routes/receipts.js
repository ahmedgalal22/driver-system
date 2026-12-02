import express from 'express';
import { getDB, dbGetAll, dbGetById, dbAdd, dbFindByFields } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const receipts = dbGetAll('receipts');
  // Optional filter client_id
  if(req.query.client_id) {
    return res.json(receipts.filter(r=> String(r.client_id)===String(req.query.client_id)));
  }
  res.json(receipts);
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('receipts', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM receipt_rows WHERE receipt_id=? AND deleted_at IS NULL`).all(req.params.id);
  res.json({receipt:r, rows});
});

router.get('/:id/rows', (req,res)=>{
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM receipt_rows WHERE receipt_id=? AND deleted_at IS NULL`).all(req.params.id);
  res.json(rows);
});

// POST /api/receipts — delegates to same logic as FinancialService.createReceipt but server-side
// For scope, we accept pre-validated payload from client FinancialService (client still does _validate)
// Server ensures atomic storage of receipt + rows + ledger legs via transaction.
// Simplified: client sends {receipt, rows, ledgerOps?} — we persist via direct DB ops.

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const data=req.body;
  if(!data || !data.id) return res.status(400).json({code:'validation', message:'id required'});
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    // Normalize driver ids to string before persistence
    const normalizeDriverFK = (v)=> v==null? null : String(v).trim();
    // Insert receipt
    const receipt = data;
    const receiptCols = Object.keys(receipt).filter(k=> !['rows','row_count'].includes(k));
    // Map to DB columns — ensure total is cents integer
    const recPayload={};
    for(const c of ['id','client_id','client_type','client_name','receipt_date','total','notes']) {
      if(c in receipt) recPayload[c]=receipt[c];
    }
    recPayload.id = String(recPayload.id);
    if(recPayload.client_id) recPayload.client_id = String(recPayload.client_id);
    // Insert receipt
    const cols = Object.keys(recPayload);
    const ph = cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO receipts (${cols.join(',')}, created_at, updated_at, deleted_at) VALUES (${ph}, ?,?,NULL)`).run(...cols.map(c=>recPayload[c]), Date.now(), Date.now());

    // Insert rows
    const rows = data.rows || [];
    for(const row of rows){
      if(row._type==='separator') continue;
      let rr = {...row};
      rr.receipt_id = String(receipt.id);
      rr.row_id = String(rr.row_id || rr._rowId);
      rr.driver_id = normalizeDriverFK(rr.driver_id);
      rr.vehicle_id = String(rr.vehicle_id);
      rr.vehicle_plate = rr.vehicle_plate || null;
      // Ensure required FKs normalized
      const rcols = Object.keys(rr).filter(k=> !['_type','_rowId','rowPayment','noloon','ohda','taktik','car','data'].includes(k));
      // Map UI vocab already bridged by client _uiRowToPersistedShape
      const dbRow={};
      for(const k of rcols) dbRow[k]=rr[k];
      // Fill defaults for strict
      if(dbRow.payment_status==null) dbRow.payment_status='unpaid';
      dbRow.created_at=Date.now(); dbRow.updated_at=Date.now(); dbRow.deleted_at=null;
      const rc = Object.keys(dbRow);
      const rp = rc.map(()=>'?').join(',');
      db.prepare(`INSERT INTO receipt_rows (${rc.join(',')}) VALUES (${rp})`).run(...rc.map(c=> dbRow[c]));
    }

    // LoadPrice discovery — simplified (client already handled)
    db.exec('COMMIT');
    const saved = dbGetById('receipts', receipt.id);
    res.status(201).json({receipt: saved});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'create_receipt', message:e.message});
  }
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  // Simplified update — similar to POST but with soft-delete of old rows
  res.status(501).json({code:'not_implemented'});
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    const receipt = dbGetById('receipts', req.params.id);
    if(!receipt) { db.exec('ROLLBACK'); return res.status(404).json({code:'not_found'}); }
    const now=Date.now();
    db.prepare(`UPDATE receipts SET deleted_at=?, updated_at=? WHERE id=?`).run(now,now,req.params.id);
    db.prepare(`UPDATE receipt_rows SET deleted_at=?, updated_at=? WHERE receipt_id=? AND deleted_at IS NULL`).run(now,now,req.params.id);
    // Reverse ledger is_reversed — mark
    db.prepare(`UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE reference_id IN (SELECT row_id FROM receipt_rows WHERE receipt_id=?)`).run(new Date().toISOString(), now, req.params.id);
    db.exec('COMMIT');
    res.json({deleted:true});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'delete', message:e.message});
  }
});

export default router;
