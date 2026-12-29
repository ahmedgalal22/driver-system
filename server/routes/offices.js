import express from 'express';
import { getDB, dbAdd, dbGetAll, dbGetById, dbUpdate, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { quoteId, quoteTable } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const offices = dbGetAll('offices');
  res.json(offices);
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  let rows = req.body?.rows;
  // Backward compat: accept single {name} payload (test harness 3.5b-2)
  if(!Array.isArray(rows)){
    const singleName = req.body?.name;
    if(typeof singleName==='string' && singleName.trim()){
      rows=[{name: singleName.trim(), phone: req.body?.phone}];
    }
  }
  if(!Array.isArray(rows) || rows.length===0) return res.status(400).json({code:'validation', message:'rows must be non-empty array'});
  const existing = dbGetAll('offices');
  const existingNames = new Set(existing.map(o=> String(o.name||'').trim().toLowerCase()));
  const seen=new Set();
  const payloads=[];
  for(const row of rows){
    if(!row || typeof row!=='object') return res.status(400).json({code:'validation', message:'office row must be plain object'});
    const name = typeof row.name==='string'? row.name.trim() : '';
    if(!name) return res.status(400).json({code:'validation', message:'name is required'});
    const lower=name.toLowerCase();
    if(existingNames.has(lower) || seen.has(lower)) return res.status(409).json({code:'duplicate', message:`duplicate office name: ${name}`});
    seen.add(lower);
    payloads.push({id: crypto.randomUUID(), name, phone: row.phone ? String(row.phone).trim() || null : null});
  }
  const results = payloads.map(p=> dbAdd('offices', p));
  // compat: single-name payload expects single object, rows array expects array
  const wasSingleCompat = !Array.isArray(req.body?.rows) && typeof req.body?.name==='string' && req.body.name.trim();
  if(wasSingleCompat && results.length===1) return res.status(201).json(results[0]);
  res.status(201).json(results);
});

router.get('/:id', (req,res)=>{
  const o = dbGetById('offices', req.params.id);
  if(!o) return res.status(404).json({code:'not_found'});
  res.json(o);
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  const {name, phone} = req.body || {};
  const patch={};
  if(name!==undefined){
    const t=String(name).trim();
    if(!t) return res.status(400).json({code:'validation', message:'name is required'});
    patch.name=t;
  }
  if(phone!==undefined) patch.phone = phone==null ? null : String(phone).trim() || null;
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    if(patch.name){
      const all=dbGetAll('offices');
      const dup=all.some(o=> String(o.id)!==String(req.params.id) && String(o.name||'').trim().toLowerCase()===patch.name.toLowerCase());
      if(dup) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(409).json({code:'duplicate', message:`duplicate office name: ${patch.name}`}); }
    }
    const office = dbGetById('offices', req.params.id);
    if(!office) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(404).json({code:'not_found'}); }
    if(patch.name && patch.name!==office.name){
      const oldLower=String(office.name||'').trim().toLowerCase();
      const newName=patch.name;
      const receipts = db.prepare(`SELECT ${quoteId('id')} FROM ${quoteTable('receipts')} WHERE ${quoteId('deleted_at')} IS NULL`).all().map(r=> String(r.id));
      const receiptIds = new Set(receipts);
      const rows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('deleted_at')} IS NULL`).all();
      for(const r of rows){
        if(receiptIds.has(String(r.receipt_id)) && String(r.office||'').trim().toLowerCase()===oldLower){
          db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('office')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('row_id')}=?`).run(newName, Date.now(), r.row_id);
        }
      }
      // The ledger keeps name snapshots for office entries; keep them in step
      // with the rename so old and new receipts never show two names.
      const ledgerRows = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('client_type')}='office'`).all();
      for(const e of ledgerRows){
        const sameId = String(e.client_id||'') === String(office.id);
        const sameClientName = String(e.client_name||'').trim().toLowerCase() === oldLower;
        if(!sameId && !sameClientName) continue;
        const nextOwnerName = String(e.owner_name||'').trim().toLowerCase() === oldLower ? newName : e.owner_name;
        const nextNote = (typeof e.note==='string' && office.name) ? e.note.split(office.name).join(newName) : e.note;
        db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('client_name')}=?, ${quoteId('owner_name')}=?, ${quoteId('note')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`)
          .run(newName, nextOwnerName, nextNote, Date.now(), e.id);
      }
    }
    const updated=dbUpdate('offices', req.params.id, patch);
    db.exec('COMMIT');
    res.json(updated);
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'update', message: sanitizeError(e)});
  }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    const deleted=dbDelete('offices', req.params.id);
    res.json({deleted:true, id:deleted.id});
  }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

function _hamolaKeyForRow(row){
  const l = String(row.loading_place ?? row.loading ?? '').trim().toLowerCase();
  const d = String(row.destination_place ?? row.direction ?? row.taktik ?? '').trim().toLowerCase();
  const t = String(row.item_type ?? row.type ?? '').trim().toLowerCase();
  return [l,d,t].join('|');
}
router.post('/:id/hamola', originRequired, csrfRequired, (req,res)=>{
  try{
    const office=dbGetById('offices', req.params.id);
    if(!office) return res.status(404).json({code:'not_found'});
    const row=req.body;
    if(!row || typeof row!=='object') return res.status(400).json({code:'validation', message:'row must be plain object'});
    const loading_place = String(row.loading_place ?? row.loading ?? '').trim();
    const destination_place = String(row.destination_place ?? row.direction ?? row.taktik ?? '').trim();
    const item_type = row.item_type ?? row.type;
    const it = item_type==null ? null : String(item_type).trim() || null;
    if(!loading_place) return res.status(400).json({code:'validation', message:'loading_place required'});
    if(!destination_place) return res.status(400).json({code:'validation', message:'destination_place required'});
    let hamolaRows;
    if (office.hamolaRows == null || office.hamolaRows === '') hamolaRows = [];
    else if (Array.isArray(office.hamolaRows)) hamolaRows = office.hamolaRows;
    else if (typeof office.hamolaRows === 'string') {
      const t = office.hamolaRows.trim();
      if (t === '' || t === 'null') hamolaRows = [];
      else {
        try { hamolaRows = JSON.parse(t); if(!Array.isArray(hamolaRows)) throw new Error('hamolaRows JSON is not array'); } catch(e){ return res.status(500).json({code:'corrupt', message: sanitizeError(e)}); }
      }
    } else hamolaRows = [];
    // dedup: do not insert duplicate (case-insensitive key)
    const newKey = [loading_place.toLowerCase(), destination_place.toLowerCase(), (it ?? '').toLowerCase()].join('|');
    if (hamolaRows.some(r => _hamolaKeyForRow(r) === newKey)) {
      // idempotent: already exists, return existing without duplicate
      return res.json(office);
    }
    const nextRow={id:crypto.randomUUID(), loading_place, destination_place, item_type:it};
    const next=[...hamolaRows, nextRow];
    const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(next)});
    res.json(updated);
  }catch(e){ res.status(500).json({code:'hamola_add', message: sanitizeError(e)}); }
});

router.put('/:id/hamola/:rowId', originRequired, csrfRequired, (req,res)=>{
  try{
    const office=dbGetById('offices', req.params.id);
    if(!office) return res.status(404).json({code:'not_found'});
    let rows;
    if (office.hamolaRows == null || office.hamolaRows === '') rows = [];
    else if (Array.isArray(office.hamolaRows)) rows = office.hamolaRows;
    else if (typeof office.hamolaRows === 'string') {
      const t = office.hamolaRows.trim();
      if (t === '' || t === 'null') rows = [];
      else {
        try { rows = JSON.parse(t); if(!Array.isArray(rows)) throw new Error('hamolaRows JSON is not array'); } catch(e){ return res.status(500).json({code:'corrupt', message: sanitizeError(e)}); }
      }
    } else rows = [];
    const idx=rows.findIndex(r=> String(r.id)===String(req.params.rowId));
    if(idx===-1) return res.status(404).json({code:'not_found', message:'hamola row not found'});
    const patch=req.body || {};
    const curr=rows[idx];
    const nextRow={
      id: curr.id,
      loading_place: String(patch.loading_place ?? patch.loading ?? curr.loading_place).trim(),
      destination_place: String(patch.destination_place ?? patch.direction ?? patch.taktik ?? curr.destination_place).trim(),
      item_type: patch.item_type!==undefined || patch.type!==undefined ? (String(patch.item_type ?? patch.type ?? '').trim() || null) : curr.item_type
    };
    if(!nextRow.loading_place) return res.status(400).json({code:'validation', message:'loading_place required'});
    if(!nextRow.destination_place) return res.status(400).json({code:'validation', message:'destination_place required'});
    rows[idx]=nextRow;
    const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(rows)});
    res.json(updated);
  }catch(e){ res.status(500).json({code:'hamola_update', message: sanitizeError(e)}); }
});

router.delete('/:id/hamola/:rowId', originRequired, csrfRequired, (req,res)=>{
  try{
    const office=dbGetById('offices', req.params.id);
    if(!office) return res.status(404).json({code:'not_found'});
    let rows;
    if (office.hamolaRows == null || office.hamolaRows === '') rows = [];
    else if (Array.isArray(office.hamolaRows)) rows = office.hamolaRows;
    else if (typeof office.hamolaRows === 'string') {
      const t = office.hamolaRows.trim();
      if (t === '' || t === 'null') rows = [];
      else {
        try { rows = JSON.parse(t); if(!Array.isArray(rows)) throw new Error('hamolaRows JSON is not array'); } catch(e){ return res.status(500).json({code:'corrupt', message: sanitizeError(e)}); }
      }
    } else rows = [];
    const next=rows.filter(r=> String(r.id)!==String(req.params.rowId));
    if(next.length===rows.length) return res.status(404).json({code:'not_found'});
    const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(next)});
    res.json(updated);
  }catch(e){ res.status(500).json({code:'hamola_delete', message: sanitizeError(e)}); }
});

export default router;
