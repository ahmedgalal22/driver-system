import express from 'express';
import { dbAdd, dbGetAll, dbGetById, dbUpdate, dbDelete, getDB } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const {owner_id, plate} = req.query;
  let vs = dbGetAll('vehicles');
  if(owner_id) vs = vs.filter(v=> String(v.owner_id)===String(owner_id));
  if(plate) vs = vs.filter(v=> String(v.plate).trim().toLowerCase()===String(plate).trim().toLowerCase());
  res.json(vs);
});

router.get('/:id', (req,res)=>{
  const v=dbGetById('vehicles', req.params.id);
  if(!v) return res.status(404).json({code:'not_found'});
  res.json(v);
});

// POST /api/vehicles  {plate, owner_id, owner_name?, notes?}
router.post('/', originRequired, csrfRequired, (req,res)=>{
  const {plate, owner_id, owner_name, notes} = req.body || {};
  const p = typeof plate==='string'? plate.trim() : '';
  const oid = typeof owner_id==='string'? owner_id.trim() : '';
  if(!p) return res.status(400).json({code:'validation', message:'plate is required'});
  if(!oid) return res.status(400).json({code:'validation', message:'owner_id is required'});
  // verify owner exists
  const db=getDB();
  const owner = db.prepare(`SELECT * FROM vehicleOwners WHERE id=? AND deleted_at IS NULL`).get(oid);
  if(!owner) return res.status(404).json({code:'not_found', message:'owner not found'});
  try{
    const payload={id: crypto.randomUUID(), plate:p, owner_id: String(oid), owner_name: owner_name || owner.name || null, notes: notes || null};
    const saved=dbAdd('vehicles', payload);
    res.status(201).json(saved);
  }catch(e){ res.status(400).json({code:'create', message:e.message}); }
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  const patch={};
  if(req.body.plate!==undefined) patch.plate = String(req.body.plate).trim() || null;
  if(req.body.owner_id!==undefined) patch.owner_id = String(req.body.owner_id).trim() || null;
  if(req.body.owner_name!==undefined) patch.owner_name = req.body.owner_name;
  if(req.body.notes!==undefined) patch.notes = req.body.notes;
  try{
    const updated=dbUpdate('vehicles', req.params.id, patch);
    res.json(updated);
  }catch(e){ res.status(400).json({code:'update', message:e.message}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    const d=dbDelete('vehicles', req.params.id);
    res.json({deleted:true, id:d.id});
  }catch(e){ res.status(404).json({code:'not_found', message:e.message}); }
});

export default router;
