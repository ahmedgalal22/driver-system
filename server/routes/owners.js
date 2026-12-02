import express from 'express';
import { dbAdd, dbGetAll, dbGetById, dbUpdate, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { sanitizeError } from '../utils/errors.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  res.json(dbGetAll('vehicleOwners'));
});

router.get('/:id', (req,res)=>{
  const o=dbGetById('vehicleOwners', req.params.id);
  if(!o) return res.status(404).json({code:'not_found'});
  res.json(o);
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const {vehicle_number, notes} = req.body || {};
  const vn = typeof vehicle_number==='string'? vehicle_number.trim() : '';
  if(!vn) return res.status(400).json({code:'validation', message:'vehicle_number required'});
  const exists = dbGetAll('vehicleOwners').some(o=> String(o.vehicle_number).trim().replace(/\s+/g,' ').toLowerCase()===vn.replace(/\s+/g,' ').toLowerCase());
  if(exists) return res.status(409).json({code:'duplicate', message:'رقم المركبة مستخدم بالفعل'});
  try{
    const rec=dbAdd('vehicleOwners', {id: crypto.randomUUID(), vehicle_number:vn, name:vn, notes: notes || null});
    res.status(201).json(rec);
  }catch(e){ res.status(400).json({code:'create', message: sanitizeError(e)}); }
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  const patch={};
  if(req.body.vehicle_number!==undefined){
    const vn=String(req.body.vehicle_number).trim();
    if(!vn) return res.status(400).json({code:'validation', message:'vehicle_number required'});
    const exists=dbGetAll('vehicleOwners').some(o=> String(o.id)!==String(req.params.id) && String(o.vehicle_number).trim().toLowerCase()===vn.toLowerCase());
    if(exists) return res.status(409).json({code:'duplicate'});
    patch.vehicle_number=vn; patch.name=vn;
  }
  if(req.body.notes!==undefined) patch.notes= req.body.notes || null;
  try{ res.json(dbUpdate('vehicleOwners', req.params.id, patch)); }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{ res.json({deleted:true, id: dbDelete('vehicleOwners', req.params.id).id}); }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

export default router;
