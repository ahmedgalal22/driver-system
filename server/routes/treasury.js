import express from 'express';
import { dbAdd, dbGetAll, dbGetById, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { sanitizeError } from '../utils/errors.js';
import { Money } from '../utils/money.js';

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const all=dbGetAll('mainCapitalTreasury');
  res.json(all.map(r=> Money.decimalizeRecord(r)));
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('mainCapitalTreasury', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  res.json(Money.decimalizeRecord(r));
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const { type, amount, date, note } = req.body || {};
  if(type!=='deposit' && type!=='withdraw') return res.status(400).json({code:'validation', message:'type must be deposit or withdraw'});
  let cents;
  try{
    cents = Money.parseEgpToCents(amount, { label: 'amount', minCents: 0, allowZero: false });
  }catch(err){
    return res.status(400).json({code:'validation', message: sanitizeError(err)});
  }
  try{
    const payload={ id: crypto.randomUUID(), type, amount: cents, date: date||null, note: note||null };
    const saved=dbAdd('mainCapitalTreasury', payload);
    res.status(201).json(Money.decimalizeRecord(saved));
  }catch(e){ res.status(400).json({code:'create', message: sanitizeError(e)}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    const d=dbDelete('mainCapitalTreasury', req.params.id);
    res.json({deleted:true, id:d.id});
  }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

export default router;
