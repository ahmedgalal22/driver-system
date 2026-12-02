import express from 'express';
import { getDB, dbGetAll, dbGetById } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { quoteId, quoteTable, validateColumn } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const receipts = dbGetAll('receipts');
  if(req.query.client_id) {
    return res.json(receipts.filter(r=> String(r.client_id)===String(req.query.client_id)));
  }
  res.json(receipts);
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('receipts', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
  res.json({receipt:r, rows});
});

router.get('/:id/rows', (req,res)=>{
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
  res.json(rows);
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const data=req.body;
  if(!data || !data.id) return res.status(400).json({code:'validation', message:'id required'});
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    const normalizeDriverFK = (v)=> v==null? null : String(v).trim() || null;

    const receipt = data;
    const recPayload={};
    for(const c of ['id','client_id','client_type','client_name','receipt_date','total','notes']) {
      if(c in receipt) recPayload[c]=receipt[c];
    }
    recPayload.id = String(recPayload.id);
    if(recPayload.client_id) recPayload.client_id = String(recPayload.client_id);
    for(const c of Object.keys(recPayload)) validateColumn('receipts', c);
    const cols = Object.keys(recPayload);
    const ph = cols.map(()=>'?').join(',');
    const sql = `INSERT INTO ${quoteTable('receipts')} (${cols.map(c=> quoteId(c)).join(',')}, ${quoteId('created_at')}, ${quoteId('updated_at')}, ${quoteId('deleted_at')}) VALUES (${ph}, ?,?,NULL)`;
    db.prepare(sql).run(...cols.map(c=>recPayload[c]), Date.now(), Date.now());

    const rows = data.rows || [];
    for(const row of rows){
      if(row._type==='separator') continue;
      let rr = {...row};
      rr.receipt_id = String(receipt.id);
      rr.row_id = String(rr.row_id || rr._rowId);
      rr.driver_id = normalizeDriverFK(rr.driver_id);
      rr.vehicle_id = String(rr.vehicle_id);
      rr.vehicle_plate = rr.vehicle_plate || null;
      const rcols = Object.keys(rr).filter(k=> !['_type','_rowId','rowPayment','noloon','ohda','taktik','car','data'].includes(k));
      const dbRow={};
      for(const k of rcols) dbRow[k]=rr[k];
      if(dbRow.payment_status==null) dbRow.payment_status='unpaid';
      dbRow.created_at=Date.now(); dbRow.updated_at=Date.now(); dbRow.deleted_at=null;
      for(const c of Object.keys(dbRow)) validateColumn('receipt_rows', c);
      const rc = Object.keys(dbRow);
      const rp = rc.map(()=>'?').join(',');
      const rowSql = `INSERT INTO ${quoteTable('receipt_rows')} (${rc.map(c=> quoteId(c)).join(',')}) VALUES (${rp})`;
      db.prepare(rowSql).run(...rc.map(c=> dbRow[c]));
    }

    db.exec('COMMIT');
    const saved = dbGetById('receipts', receipt.id);
    res.status(201).json({receipt: saved});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'create_receipt', message: sanitizeError(e)});
  }
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  res.status(501).json({code:'not_implemented'});
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    const receipt = dbGetById('receipts', req.params.id);
    if(!receipt) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(404).json({code:'not_found'}); }
    const now=Date.now();
    db.prepare(`UPDATE ${quoteTable('receipts')} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now,now,req.params.id);
    db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).run(now,now,req.params.id);
    db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('reference_id')} IN (SELECT ${quoteId('row_id')} FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=?)`).run(new Date().toISOString(), now, req.params.id);
    db.exec('COMMIT');
    res.json({deleted:true});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'delete', message: sanitizeError(e)});
  }
});

export default router;
