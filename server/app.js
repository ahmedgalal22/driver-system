import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDB } from './db.js';
import { restoreGuardMiddleware } from './middleware/restoreGuard.js';

import authRoutes from './routes/auth.js';
import officesRoutes from './routes/offices.js';
import vehiclesRoutes from './routes/vehicles.js';
import ownersRoutes from './routes/owners.js';
import driversRoutes from './routes/drivers.js';
import receiptsRoutes from './routes/receipts.js';
import backupRoutes from './routes/backup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function createApp(){
  const app = express();
  app.use(express.json({limit:'20mb'}));
  app.use(cookieParser());

  // Ensure DB init
  getDB();

  // Restore guard 503 — explicit, not BEGIN IMMEDIATE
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

  // Health
  app.get('/api/health', (req,res)=>{
    try{
      const db = getDB();
      const chk = db.prepare('PRAGMA integrity_check').get();
      res.json({ok: chk.integrity_check==='ok', db:'karta.db'});
    }catch(e){ res.status(500).json({ok:false, error:e.message}); }
  });

  // Ledger / balances passthrough (minimal)
  app.get('/api/vehicles/:id/ledger', (req,res)=>{
    const db=getDB();
    const rows=db.prepare(`SELECT * FROM vehicle_ledger WHERE vehicle_id=? AND deleted_at IS NULL AND is_reversed=0 ORDER BY date DESC`).all(req.params.id);
    res.json(rows);
  });
  app.get('/api/offices/:id/balance', (req,res)=>{
    const db=getDB();
    const rows=db.prepare(`SELECT * FROM vehicle_ledger WHERE client_id=? AND client_type='office' AND owner_id=? AND is_reversed=0 AND deleted_at IS NULL`).all(req.params.id, req.params.id);
    res.json(rows);
  });

  // Static drievrsystem
  app.use(express.static(path.join(root, 'drievrsystem')));

  // SPA fallback
  app.get('*', (req,res)=>{
    res.sendFile(path.join(root, 'drievrsystem', 'index.html'));
  });

  return app;
}
