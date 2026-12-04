import express from 'express';
import { dbAdd, dbGetAll, dbGetById, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { sanitizeError } from '../utils/errors.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const all=dbGetAll('mainCapitalTreasury');
  res.json(all);
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('mainCapitalTreasury', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  res.json(r);
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const { type, amount, date, note } = req.body || {};
  if(type!=='deposit' && type!=='withdraw') return res.status(400).json({code:'validation', message:'type must be deposit or withdraw'});
  const numAmount=Number(amount);
  if(!Number.isFinite(numAmount) || numAmount<=0) return res.status(400).json({code:'validation', message:'amount must be positive number'});
  try{
    const payload={ id: crypto.randomUUID(), type, amount: Math.trunc(numAmount), date: date||null, note: note||null };
    const saved=dbAdd('mainCapitalTreasury', payload);
    res.status(201).json(saved);
  }catch(e){ res.status(400).json({code:'create', message: sanitizeError(e)}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    const d=dbDelete('mainCapitalTreasury', req.params.id);
    res.json({deleted:true, id:d.id});
  }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

export default router;
