/**
 * dbProvider.js — Unified Mid-layer DB Provider
 */

import { DB } from '../database.js';

const USE_HTTP = typeof location !== 'undefined' && location.hostname === '127.0.0.1' && location.port !== '';

async function httpFetch(path, opts={}){
  const res = await fetch(path, {credentials:'include', ...opts, headers:{'Content-Type':'application/json', ...(opts.headers||{})}});
  if(!res.ok){
    const t = await res.text().catch(()=> res.statusText);
    throw new Error(`HTTP ${res.status} ${path}: ${t}`);
  }
  const ct = res.headers.get('content-type') || '';
  if(ct.includes('application/json')) return res.json();
  return res.text();
}

export const DBProvider = {
  async getAll(store, filters = null) {
    return DB.getAll(store, filters);
  },
  async get(store, id) {
    return DB.getById(store, id);
  },
  async save(store, payload) {
    return DB.add(store, payload);
  },
  async update(store, id, patch) {
    return DB.update(store, id, patch);
  },
  async delete(store, id) {
    return DB.delete(store, id);
  },
  async hardDelete(store, id) {
    return DB.hardDelete(store, id);
  },
  async transaction(opsOrCallback, meta) {
    return DB.transaction(opsOrCallback, meta);
  },
  async findByFields(store, filters, options = {}) {
    return DB.findByFields(store, filters, options);
  },
  async getByIndex(store, indexName, value, options = {}) {
    return DB.getByIndex(store, indexName, value, options);
  }
};
