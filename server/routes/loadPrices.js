import express from 'express';
import { getDB, dbAdd, dbGetAll, dbGetById, dbUpdate, dbDelete } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { quoteId, quoteTable } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';
import { Money } from '../utils/money.js';
function canonicalizeRoutePlace(v){ return String(v??'').trim().replace(/\s+/g,' ').toLowerCase(); }
function canonicalRouteKey(l,d){ const a=canonicalizeRoutePlace(l); const b=canonicalizeRoutePlace(d); if(!a||!b) return null; return `${a}|${b}`; }

const router = express.Router();
router.use(authRequired);

router.get('/', (req,res)=>{
  const all = dbGetAll('loadPrices');
  res.json(all.map(r=> Money.decimalizeRecord(r)));
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('loadPrices', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  res.json(Money.decimalizeRecord(r));
});

router.post('/', originRequired, csrfRequired, (req,res)=>{
  const { loading, destination, price } = req.body || {};
  const l = typeof loading==='string'? loading.trim() : '';
  const d = typeof destination==='string'? destination.trim() : '';
  if(!l || !d) return res.status(400).json({code:'validation', message:'loading and destination required'});
  const canonical_loading = canonicalizeRoutePlace(l);
  const canonical_destination = canonicalizeRoutePlace(d);
  const canonical_route = canonicalRouteKey(l,d);
  const existing = dbGetAll('loadPrices').find(r=> String(r.canonical_route||'').toLowerCase()===canonical_route.toLowerCase());
  if(existing) return res.status(409).json({code:'duplicate', message:'route already exists'});
  let cents;
  try{
    cents = Money.parseEgpToCents(price, { label: 'price', minCents: 0 });
  }catch(err){
    return res.status(400).json({code:'validation', message: sanitizeError(err)});
  }
  try{
    const payload={ id: crypto.randomUUID(), loading:l, destination:d, canonical_loading, canonical_destination, canonical_route, price: cents };
    const saved=dbAdd('loadPrices', payload);
    res.status(201).json(Money.decimalizeRecord(saved));
  }catch(e){ res.status(400).json({code:'create', message: sanitizeError(e)}); }
});

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  const patch={};
  if(req.body.price!==undefined){
    try{
      patch.price = Money.parseEgpToCents(req.body.price, { label: 'price', minCents: 0 });
    }catch(err){
      return res.status(400).json({code:'validation', message: sanitizeError(err)});
    }
  }
  if(req.body.loading!==undefined || req.body.destination!==undefined){
    const curr=dbGetById('loadPrices', req.params.id);
    if(!curr) return res.status(404).json({code:'not_found'});
    const l = req.body.loading!==undefined ? String(req.body.loading).trim() : curr.loading;
    const d = req.body.destination!==undefined ? String(req.body.destination).trim() : curr.destination;
    if(!l || !d) return res.status(400).json({code:'validation', message:'loading and destination required'});
    const canonical_loading = canonicalizeRoutePlace(l);
    const canonical_destination = canonicalizeRoutePlace(d);
    const canonical_route = canonicalRouteKey(l,d);
    const dup=dbGetAll('loadPrices').find(r=> String(r.id)!==String(req.params.id) && String(r.canonical_route||'').toLowerCase()===canonical_route.toLowerCase());
    if(dup) return res.status(409).json({code:'duplicate'});
    patch.loading=l; patch.destination=d; patch.canonical_loading=canonical_loading; patch.canonical_destination=canonical_destination; patch.canonical_route=canonical_route;
  }
  try{
    const updated=dbUpdate('loadPrices', req.params.id, patch);
    res.json(Money.decimalizeRecord(updated));
  }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  try{
    // Soft delete with canonical_route undefined to free unique index
    const existing = dbGetById('loadPrices', req.params.id);
    if(!existing) return res.status(404).json({code:'not_found'});
    const db=getDB();
    // Use direct update to clear canonical_route
    db.prepare(`UPDATE ${quoteTable('loadPrices')} SET ${quoteId('canonical_route')}=NULL, ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(Date.now(), Date.now(), req.params.id);
    const deleted=db.prepare(`SELECT * FROM ${quoteTable('loadPrices')} WHERE ${quoteId('id')}=?`).get(req.params.id);
    res.json({deleted:true, id: deleted.id});
  }catch(e){ res.status(404).json({code:'not_found', message: sanitizeError(e)}); }
});

export default router;
