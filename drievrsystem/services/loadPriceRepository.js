import { apiGetLoadPrices, apiCreateLoadPrice, apiUpdateLoadPrice, apiDeleteLoadPrice } from './apiClient.js';
import { createPersistenceCommand, PersistenceCommandType } from './persistenceCommand.js';
export const LoadPriceRepository = {
  async getAll(){ return apiGetLoadPrices(); },
  async getById(id){ const all=await apiGetLoadPrices(); return all.find(r=> String(r.id)===String(id))||null; },
  async findActiveByCanonicalRoute(canonicalRoute){
    if(!canonicalRoute) return null;
    const all=await apiGetLoadPrices();
    return all.find(r=> String(r.canonical_route||'').toLowerCase()===String(canonicalRoute).toLowerCase())||null;
  },
  prepareCreate(record, meta={}){ return createPersistenceCommand(PersistenceCommandType.ADD,'LoadPrice',record.id,{payload:record, meta}); },
  async updatePrice(id, price){ return apiUpdateLoadPrice(id,{price}); },
  async delete(id){ return apiDeleteLoadPrice(id); },
};
