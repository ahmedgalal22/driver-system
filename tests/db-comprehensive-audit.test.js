import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

// Isolated audit test — verifies every table/column/constraint/index per comprehensive DB audit
describe('Comprehensive DB audit (fresh + settlement_group_id)', () => {
  let tmpDir;
  let dbModule;
  let db;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karta-audit-'));
    process.env.DATA_DIR = tmpDir;
    // Force fresh import with cache bust
    dbModule = await import('../server/db.js');
    db = dbModule.getDB();
  });

  after(() => {
    try { dbModule.closeDB(); } catch {}
    try { fs.rmSync(tmpDir, {recursive:true,force:true}); } catch {}
  });

  it('all 10 tables exist', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r=>r.name).filter(t=>!t.startsWith('sqlite_'));
    // 10 business stores + auth_sessions (persistent login, not part of STORES/backup)
    const expected = ['adminCredentials','auth_sessions','drivers','loadPrices','mainCapitalTreasury','offices','receipt_rows','receipts','vehicleOwners','vehicle_ledger','vehicles'].sort();
    assert.deepEqual(tables.sort(), expected);
  });

  it('vehicle_ledger has settlement_group_id and batch_id columns', () => {
    const cols = db.prepare("PRAGMA table_info(vehicle_ledger)").all().map(r=>r.name);
    assert.ok(cols.includes('settlement_group_id'), 'missing settlement_group_id');
    assert.ok(cols.includes('batch_id'), 'missing batch_id');
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vehicle_ledger'").get().sql;
    assert.ok(sql.includes('settlement_group_id TEXT'), 'sql missing settlement_group_id');
    assert.ok(sql.includes('batch_id TEXT'), 'sql missing batch_id');
    assert.ok(sql.includes("type IN ('deposit','withdraw','driver_karta_payment')"), 'CHECK missing driver_karta_payment');
  });

  it('receipt_rows has payment_status and driver_settlement_price', () => {
    const cols = db.prepare("PRAGMA table_info(receipt_rows)").all().map(r=>r.name);
    assert.ok(cols.includes('payment_status'));
    assert.ok(cols.includes('driver_settlement_price'));
    assert.ok(cols.includes('hamolaRows')===false); // belongs to offices
    const offCols = db.prepare("PRAGMA table_info(offices)").all().map(r=>r.name);
    assert.ok(offCols.includes('hamolaRows'));
  });

  it('all required indexes exist', () => {
    const idxs = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r=>r.name);
    const required = [
      'idx_vehicleOwners_name','idx_offices_name_active','idx_drivers_name',
      'idx_vehicles_plate','idx_receipts_client','idx_receipt_rows_receipt',
      'idx_ledger_vehicle','idx_ledger_reference','idx_ledger_settlement_group',
      'idx_loadPrices_route_active','idx_capital_type'
    ];
    for(const r of required) assert.ok(idxs.includes(r), `missing index ${r}`);
  });

  it('foreign keys enforced', () => {
    const fk = db.prepare('PRAGMA foreign_keys').get();
    assert.equal(fk.foreign_keys, 1);
    const vehFk = db.prepare('PRAGMA foreign_key_list(vehicles)').all();
    assert.ok(vehFk.some(f=>f.table==='vehicleOwners' && f.from==='owner_id'));
    const rowFk = db.prepare('PRAGMA foreign_key_list(receipt_rows)').all();
    assert.ok(rowFk.some(f=>f.table==='vehicles' && f.from==='vehicle_id' && f.on_delete==='RESTRICT'));
  });

  it('CHECK and UNIQUE constraints enforced', () => {
    assert.throws(()=> db.prepare("INSERT INTO receipts (id, total, created_at) VALUES (?,?,?)").run('chk-total', -1, Date.now()), /CHECK/);
    assert.throws(()=> db.prepare("INSERT INTO vehicle_ledger (type, amount, created_at) VALUES (?,?,?)").run('bad_type', 100, Date.now()), /CHECK/);
    // Unique
    const oid='uniq-owner-'+crypto.randomUUID();
    db.prepare('INSERT INTO vehicleOwners (id, vehicle_number, name, created_at) VALUES (?,?,?,?)').run(oid,'UNIQ-TEST-1','Owner1', Date.now());
    assert.throws(()=> db.prepare('INSERT INTO vehicleOwners (id, vehicle_number, name, created_at) VALUES (?,?,?,?)').run('other','UNIQ-TEST-1','Owner2', Date.now()), /UNIQUE/);
  });

  it('settlement_group_id & batch_id INSERT/SELECT/UPDATE work', () => {
    const ownerId=crypto.randomUUID();
    db.prepare('INSERT INTO vehicleOwners (id, vehicle_number, name, created_at) VALUES (?,?,?,?)').run(ownerId,'VN-AUDIT','OwnerAudit', Date.now());
    const driverId=crypto.randomUUID();
    db.prepare('INSERT INTO drivers (id, name, created_at) VALUES (?,?,?)').run(driverId,'DriverAudit', Date.now());
    const vehicleId=crypto.randomUUID();
    db.prepare('INSERT INTO vehicles (id, plate, owner_id, created_at) VALUES (?,?,?,?)').run(vehicleId,'PLATE-AUDIT', ownerId, Date.now());
    const receiptId=crypto.randomUUID();
    db.prepare('INSERT INTO receipts (id, receipt_date, total, created_at) VALUES (?,?,?,?)').run(receiptId,'2026-12-04', 0, Date.now());
    const rowId=crypto.randomUUID();
    db.prepare('INSERT INTO receipt_rows (row_id, receipt_id, driver_id, vehicle_id, driver_price, advance, net, sarf, officeAmount, discount, "add", payment_status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(rowId, receiptId, driverId, vehicleId, 0,0,0,0,0,0,0,'unpaid', Date.now());
    const gid=crypto.randomUUID(), bid=crypto.randomUUID(), now=new Date().toISOString();
    db.prepare('INSERT INTO vehicle_ledger (owner_id, vehicle_id, type, amount, reference_type, reference_id, date, applied_at, is_reversed, batch_id, settlement_group_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(driverId, vehicleId, 'driver_karta_payment', -1000, 'receipt_row', rowId, '2026-12-04', now, 0, bid, gid, Date.now());
    const row=db.prepare('SELECT * FROM vehicle_ledger WHERE settlement_group_id=?').get(gid);
    assert.ok(row);
    assert.equal(row.batch_id, bid);
    assert.equal(row.settlement_group_id, gid);
    // reversal via settlement_group_id
    db.prepare('UPDATE vehicle_ledger SET is_reversed=1, reversed_at=?, updated_at=? WHERE settlement_group_id=?').run(now, Date.now(), gid);
    const active=db.prepare('SELECT count(*) as c FROM vehicle_ledger WHERE settlement_group_id=? AND is_reversed=0').get(gid).c;
    assert.equal(active, 0);
  });

  it('repeated init idempotent and integrity_check ok', () => {
    const chk=db.prepare('PRAGMA integrity_check').get();
    assert.equal(chk.integrity_check,'ok');
    // Simulate repeated startup: close and reopen
    dbModule.closeDB();
    const db2=dbModule.getDB();
    const tables=db2.prepare("SELECT count(*) as c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().c;
    // 10 business + auth_sessions = 11
    assert.equal(tables, 11);
    // WAL still
    assert.equal(db2.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  });
});
