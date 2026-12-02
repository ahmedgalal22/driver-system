import express from 'express';
import { getDB, dbAdd, dbGetAll, dbGetById, dbUpdate, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';

const router = express.Router();
router.use(authRequired);

// GET /api/offices
router.get('/', (req,res)=>{
  const offices = dbGetAll('offices');
  res.json(offices);
});

// POST /api/offices  {rows:[{name,phone}]}
router.post('/', originRequired, csrfRequired, (req,res)=>{
  const rows = req.body?.rows;
  if(!Array.isArray(rows) || rows.length===0) return res.status(400).json({code:'validation', message:'rows must be non-empty array'});
  const db = getDB();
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
  try{
    // Check duplicate inside transaction-like
    if(patch.name){
      const all=dbGetAll('offices');
      const dup=all.some(o=> String(o.id)!==String(req.params.id) && String(o.name||'').trim().toLowerCase()===patch.name.toLowerCase());
      if(dup) return res.status(409).json({code:'duplicate', message:`duplicate office name: ${patch.name}`});
    }
    // Rename propagation to receipt_rows.office snapshot text (case-insensitive)
    const db=getDB();
    const office = dbGetById('offices', req.params.id);
    if(!office) return res.status(404).json({code:'not_found'});
    if(patch.name && patch.name!==office.name){
      const oldLower=String(office.name||'').trim().toLowerCase();
      const newName=patch.name;
      // Get all receipts ids to filter
      const receipts = db.prepare(`SELECT id FROM receipts WHERE deleted_at IS NULL`).all().map(r=> String(r.id));
      const receiptIds = new Set(receipts);
      const rows = db.prepare(`SELECT * FROM receipt_rows WHERE deleted_at IS NULL`).all();
      for(const r of rows){
        if(receiptIds.has(String(r.receipt_id)) && String(r.office||'').trim().toLowerCase()===oldLower){
          db.prepare(`UPDATE receipt_rows SET office=?, updated_at=? WHERE row_id=?`).run(newName, Date.now(), r.row_id);
        }
      }
    }
    const updated=dbUpdate('offices', req.params.id, patch);
    res.json(updated);
  }catch(e){ res.status(400).json({code:'update', message:e.message}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    const deleted=dbDelete('offices', req.params.id);
    res.json({deleted:true, id:deleted.id});
  }catch(e){ res.status(404).json({code:'not_found', message:e.message}); }
});

// Hamola
router.post('/:id/hamola', originRequired, csrfRequired, (req,res)=>{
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
  const hamolaRows = office.hamolaRows ? JSON.parse(office.hamolaRows) : (Array.isArray(office.hamolaRows)? office.hamolaRows : []);
  const nextRow={id:crypto.randomUUID(), loading_place, destination_place, item_type:it};
  const next=[...hamolaRows, nextRow];
  const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(next)});
  res.json(updated);
});

router.put('/:id/hamola/:rowId', originRequired, csrfRequired, (req,res)=>{
  const office=dbGetById('offices', req.params.id);
  if(!office) return res.status(404).json({code:'not_found'});
  let rows;
  try{ rows = office.hamolaRows ? JSON.parse(office.hamolaRows) : []; }catch{ rows=[]; }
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
  rows[idx]=nextRow;
  const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(rows)});
  res.json(updated);
});

router.delete('/:id/hamola/:rowId', originRequired, csrfRequired, (req,res)=>{
  const office=dbGetById('offices', req.params.id);
  if(!office) return res.status(404).json({code:'not_found'});
  let rows;
  try{ rows = office.hamolaRows ? JSON.parse(office.hamolaRows) : []; }catch{ rows=[]; }
  const next=rows.filter(r=> String(r.id)!==String(req.params.rowId));
  if(next.length===rows.length) return res.status(404).json({code:'not_found'});
  const updated=dbUpdate('offices', req.params.id, {hamolaRows: JSON.stringify(next)});
  res.json(updated);
});

export default router;
