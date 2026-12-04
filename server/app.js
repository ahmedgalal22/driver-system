import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDB } from './db.js';
import { restoreGuardMiddleware } from './middleware/restoreGuard.js';
import { authRequired } from './middleware/auth.js';
import { quoteId, quoteTable } from './utils/sql.js';

import authRoutes from './routes/auth.js';
import officesRoutes from './routes/offices.js';
import vehiclesRoutes from './routes/vehicles.js';
import ownersRoutes from './routes/owners.js';
import driversRoutes from './routes/drivers.js';
import receiptsRoutes from './routes/receipts.js';
import backupRoutes from './routes/backup.js';
import loadPricesRoutes from './routes/loadPrices.js';
import treasuryRoutes from './routes/treasury.js';
import kartaRoutes from './routes/karta.js';
import financialRoutes from './routes/financial.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function createApp(){
  const app = express();
  // Trusted proxy for IP identity: follow existing config; if set, X-Forwarded-For is trusted via req.ip.
  // Spec requires not trusting arbitrary forwarding headers unless configured — we set trust to 1 hop.
  app.set('trust proxy', 1);
  app.use(express.json({limit:'20mb'}));
  app.use(cookieParser());

  getDB();

  // Restore guard 503 — explicit, not BEGIN IMMEDIATE; must be before all business routes
  app.use(restoreGuardMiddleware);

  // API
  app.use('/api/auth', authRoutes);
  app.use('/api/offices', officesRoutes);
  app.use('/api/vehicles', vehiclesRoutes);
  app.use('/api/owners', ownersRoutes);
  app.use('/api/vehicleOwners', ownersRoutes);
  app.use('/api/drivers', driversRoutes);
  app.use('/api/receipts', receiptsRoutes);
  app.use('/api/backup', backupRoutes);
  app.use('/api/loadPrices', loadPricesRoutes);
  app.use('/api/treasury', treasuryRoutes);
  app.use('/api/karta', kartaRoutes);
  app.use('/api/financial', financialRoutes);

  // Health — allowed during restore
  app.get('/api/health', (req,res)=>{
    try{
      const db = getDB();
      const chk = db.prepare('PRAGMA integrity_check').get();
      res.json({ok: chk.integrity_check==='ok', db:'karta.db'});
    }catch(e){ res.status(500).json({ok:false, error:'health check failed'}); }
  });

  // Ledger / balances — MUST require auth (fix: previously passed through without 401)
  app.get('/api/vehicles/:id/ledger', authRequired, (req,res)=>{
    const db=getDB();
    const rows=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('vehicle_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0 ORDER BY ${quoteId('date')} DESC`).all(req.params.id);
    res.json(rows);
  });
  app.get('/api/offices/:id/balance', authRequired, (req,res)=>{
    const db=getDB();
    const rows=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('client_id')}=? AND ${quoteId('client_type')}='office' AND ${quoteId('owner_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id, req.params.id);
    res.json(rows);
  });

  // Static drievrsystem (no auth — serves SPA shell; API inside still gated)
  app.use(express.static(path.join(root, 'drievrsystem')));

  // SPA fallback (no auth)
  app.get('*', (req,res)=>{
    res.sendFile(path.join(root, 'drievrsystem', 'index.html'));
  });

  // Generic error handler — sanitize
  app.use((err, req, res, next)=>{
    console.error('[unhandled]', err && err.message ? err.message : err);
    res.status(500).json({code:'internal', message:'internal error'});
  });

  return app;
}
