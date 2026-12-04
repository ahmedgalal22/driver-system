/**
 * dbProvider.js — routes all data access through SQLite HTTP APIs
 */
import { getCsrfToken } from './apiClient.js';

async function apiFetch(path, opts={}){
  const token = await getCsrfToken();
  const headers = {'Content-Type':'application/json','X-CSRF-Token':token, ...(opts.headers||{})};
  try{ if(typeof location!=='undefined' && location.origin) headers['Origin']=location.origin; }catch{}
  const res = await fetch(path, {credentials:'include', headers, ...opts});
  let body=null;
  const ct=res.headers.get('content-type')||'';
  if(ct.includes('application/json')) body=await res.json().catch(()=>null);
  else { const t=await res.text().catch(()=> ''); try{ body=JSON.parse(t);}catch{ body={message:t}; } }
  if(!res.ok) throw new Error(body?.message||`HTTP ${res.status}`);
  return body;
}

const STORE_TO_PATH = {
  vehicleOwners: '/api/vehicleOwners',
  vehicles: '/api/vehicles',
  drivers: '/api/drivers',
  offices: '/api/offices',
  loadPrices: '/api/loadPrices',
  receipts: '/api/receipts',
  receipt_rows: '/api/receipts',
  vehicle_ledger: '/api/financial',
  mainCapitalTreasury: '/api/treasury',
  adminCredentials: '/api/auth',
};

export const DBProvider = {
  async getAll(store){
    const base = STORE_TO_PATH[store];
    if(!base) throw new Error(`Unknown store ${store}`);
    if(store==='receipt_rows'){
      const all = await apiFetch('/api/receipts', {method:'GET'});
      const rows = [];
      for(const r of Array.isArray(all)?all:[]){
        if(Array.isArray(r.rows)) rows.push(...r.rows);
        else if(Array.isArray(r.receipt_rows)) rows.push(...r.receipt_rows);
      }
      return rows;
    }
    return apiFetch(base, {method:'GET'});
  },
  async get(store, id){
    const base = STORE_TO_PATH[store];
    if(!base) throw new Error(`Unknown store ${store}`);
    if(store==='receipt_rows'){
      const all = await this.getAll(store);
      return all.find(r=> String(r.row_id)===String(id))||null;
    }
    if(store==='receipts'){
      return apiFetch(`${base}/${encodeURIComponent(String(id))}`, {method:'GET'});
    }
    const all = await this.getAll(store);
    return all.find(r=> String(r.id)===String(id))||null;
  },
  async save(store, payload){
    const base = STORE_TO_PATH[store];
    if(!base) throw new Error(`Unknown store ${store}`);
    return apiFetch(base, {method:'POST', body: JSON.stringify(payload)});
  },
  async update(store, id, patch){
    const base = STORE_TO_PATH[store];
    if(!base) throw new Error(`Unknown store ${store}`);
    return apiFetch(`${base}/${encodeURIComponent(String(id))}`, {method:'PUT', body: JSON.stringify(patch)});
  },
  async delete(store, id){
    const base = STORE_TO_PATH[store];
    if(!base) throw new Error(`Unknown store ${store}`);
    return apiFetch(`${base}/${encodeURIComponent(String(id))}`, {method:'DELETE', body: JSON.stringify({})});
  },
  async hardDelete(store, id){ return this.delete(store,id); },
  async transaction(ops){
    const results=[];
    for(const op of ops){
      if(op.op==='add') results.push(await this.save(op.store, op.payload));
      else if(op.op==='update') results.push(await this.update(op.store, op.id, op.patch));
      else if(op.op==='delete') results.push(await this.delete(op.store, op.id));
      else throw new Error(`Unknown op ${op.op}`);
    }
    return results;
  },
  async findByFields(store, filters){
    const all = await this.getAll(store);
    return all.filter(r=> Object.entries(filters||{}).every(([k,v])=> String(r[k])===String(v)));
  },
  async getByIndex(store, indexName, value){
    return this.findByFields(store, {[indexName]: value});
  },
};
