import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import { DB_PATH, DATA_DIR, isDriveAvailable, getDataDirDriveErrorMessage } from './config.js';
import { probeKartaDatabase } from './utils/kartaDbProbe.js';
import { normalizeRecordForStore } from './utils/normalize.js';
import { quoteId, quoteTable, quoteColumn, validateColumn } from './utils/sql.js';
import { Money } from './utils/money.js';

let db = null;

// All 10 business stores — no sessions table (in-memory Map per spec)
const STORES = [
  'adminCredentials','vehicles','vehicle_ledger','offices','loadPrices',
  'receipts','vehicleOwners','drivers','receipt_rows','mainCapitalTreasury'
];

// Child-first delete order (for RESTRICT semantics even when deferred)
const CHILD_FIRST = [
  'receipt_rows','vehicle_ledger','vehicles','drivers','receipts',
  'offices','vehicleOwners','loadPrices','mainCapitalTreasury','adminCredentials'
];
// Parent-first insert order
const PARENT_FIRST = [...CHILD_FIRST].reverse();

function ensureDataDir(){
  if (!isDriveAvailable(DATA_DIR)) {
    throw new Error(getDataDirDriveErrorMessage(DATA_DIR));
  }
  try {
    fs.mkdirSync(DATA_DIR, {recursive:true});
  } catch (e) {
    const base = e && e.message ? e.message : String(e);
    throw new Error(`Failed to create Karta data directory "${DATA_DIR}": ${base}. ${getDataDirDriveErrorMessage(DATA_DIR)}`);
  }
}

// ── Forward schema migration (never destructive) ─────────────────────────
// An existing database is upgraded in place. Karta never deletes a database
// file to resolve a schema difference: when a migration cannot be applied
// safely the server refuses to start and leaves the file untouched.
// Nothing in this file deletes karta.db, its -wal/-shm/-journal side files, the
// restore marker or a rollback copy. That is a hard rule, not a stage of the
// project: data that belongs to the user is never removed to make the app start.

export class KartaDatabaseRefusedError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'KartaDatabaseRefusedError';
    this.code = 'KARTA_DB_REFUSED';
    this.details = details;
  }
}

const NOTHING_TOUCHED = 'التطبيق ما فتحش القاعدة وما لمش أي حاجة فيها، والملف زي ما هو.';

function refuseForeignDatabase(info){
  const kind = info && info.kind;
  const head = kind === 'not-sqlite'
    ? `الملف «${DB_PATH}» اسمه karta.db لكنه مش ملف قاعدة بيانات SQLite صالح.`
    : `الملف «${DB_PATH}» اسمه karta.db لكنه مش قاعدة بيانات نظام السائقين (مفيهوش جداول النظام).`;
  throw new KartaDatabaseRefusedError(
    `${head} ${NOTHING_TOUCHED} انقل الملف ده بره الفولدر، أو غيّر مكان البيانات بمتغير KARTA_DATA_DIR، وبعدها شغّل التطبيق تاني.`,
    { kind, path: DB_PATH, tables: (info && info.tables) || [] }
  );
}

function assertKartaDatabaseFile(){
  const info = probeKartaDatabase(DB_PATH);
  if (info.kind === 'foreign' || info.kind === 'not-sqlite') refuseForeignDatabase(info);
  return info;
}

function refuseOlderLayout(cause){
  const base = cause && cause.message ? cause.message : String(cause);
  throw new KartaDatabaseRefusedError(
    `قاعدة البيانات في «${DB_PATH}» بترتيب جداول أقدم من الإصدار الحالي ومحتاجة ترقية، والترقية التلقائية ما نجحتش (${base}). القاعدة الأصلية زي ما هي ومافيش أي بيانات اتمسحت. اعمل نسخة احتياطية من الفولدر الأول، وبعدها كلّم الدعم لترقية القاعدة.`,
    { kind: 'older-layout', path: DB_PATH, cause: base }
  );
}

const VEHICLE_LEDGER_MIGRATED_COLUMNS = [['settlement_group_id','TEXT'],['batch_id','TEXT']];
const RECEIPTS_MIGRATED_COLUMNS = [['company_name','TEXT'],['company_phone','TEXT']];

function listTableNames(conn){
  try{ return conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>String(r.name)); }
  catch{ return []; }
}

function tableColumns(conn, table){
  try{ return conn.prepare(`PRAGMA table_info(${quoteId(table)})`).all().map(r=>String(r.name)); }
  catch{ return []; }
}

function addMissingColumns(conn, table, defs){
  const existing = tableColumns(conn, table);
  const added = [];
  for(const [name, type] of defs){
    if(existing.includes(name)) continue;
    conn.exec(`ALTER TABLE ${quoteId(table)} ADD COLUMN ${quoteId(name)} ${type}`);
    added.push(name);
  }
  return added;
}

function vehicleLedgerTypeCheckList(conn){
  const row = conn.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vehicle_ledger'").get();
  if(!row || !row.sql) return null;
  const m = /CHECK\s*\(\s*type\s+IN\s*\(([^)]*)\)\s*\)/i.exec(String(row.sql));
  return m ? m[1] : null;
}

function vehicleLedgerNeedsSettlementType(conn){
  const list = vehicleLedgerTypeCheckList(conn);
  if(list === null) return false; // no CHECK on type — nothing to widen
  return !list.toLowerCase().includes('driver_karta_payment');
}

// SQLite cannot alter a CHECK constraint in place, so the table is rebuilt
// with the same definition plus the missing allowed type. Every row and id is
// copied across inside one transaction; a failure rolls the rebuild back.
function rebuildVehicleLedgerForSettlementType(conn){
  const row = conn.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vehicle_ledger'").get();
  const sql = String((row && row.sql) || '');
  const widened = sql.replace(/CHECK\s*\(\s*type\s+IN\s*\(([^)]*)\)\s*\)/i, (full, list)=>
    `CHECK(type IN (${String(list).trim()},'driver_karta_payment'))`);
  if(widened === sql) throw new Error('cannot widen vehicle_ledger.type CHECK constraint');
  const ddl = widened.replace(/CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?["'`]?vehicle_ledger["'`]?/i, 'CREATE TABLE vehicle_ledger__migrating');
  if(ddl === widened) throw new Error('cannot rebuild vehicle_ledger table definition');
  const colList = tableColumns(conn, 'vehicle_ledger').map(c=> quoteId(c)).join(', ');
  if(!colList) throw new Error('vehicle_ledger has no columns');
  conn.exec('PRAGMA foreign_keys=OFF;');
  try{
    conn.exec('BEGIN IMMEDIATE');
    conn.exec(ddl);
    conn.exec(`INSERT INTO vehicle_ledger__migrating (${colList}) SELECT ${colList} FROM vehicle_ledger;`);
    conn.exec('DROP TABLE vehicle_ledger;');
    conn.exec('ALTER TABLE vehicle_ledger__migrating RENAME TO vehicle_ledger;');
    conn.exec('COMMIT');
  }catch(e){
    try{ conn.exec('ROLLBACK'); }catch{}
    throw e;
  }finally{
    try{ conn.exec('PRAGMA foreign_keys=ON;'); }catch{}
  }
}

function migrateExistingSchema(conn){
  const changes = [];
  const tables = listTableNames(conn);
  if(tables.length === 0) return changes;
  const known = tables.filter(t=> STORES.includes(t) || t === 'auth_sessions');
  if(known.length === 0) throw new Error('the file contains no Karta tables');
  if(tables.includes('vehicle_ledger')){
    const cols = tableColumns(conn, 'vehicle_ledger');
    for(const required of ['id','type','amount']){
      if(!cols.includes(required)) throw new Error(`vehicle_ledger is missing the required column "${required}"`);
    }
    if(vehicleLedgerNeedsSettlementType(conn)){
      rebuildVehicleLedgerForSettlementType(conn);
      changes.push('vehicle_ledger: type CHECK widened to allow driver_karta_payment (all rows preserved)');
    }
    const added = addMissingColumns(conn, 'vehicle_ledger', VEHICLE_LEDGER_MIGRATED_COLUMNS);
    if(added.length) changes.push(`vehicle_ledger: added column(s) ${added.join(', ')}`);
  }
  if(tables.includes('receipts')){
    const added = addMissingColumns(conn, 'receipts', RECEIPTS_MIGRATED_COLUMNS);
    if(added.length) changes.push(`receipts: added column(s) ${added.join(', ')}`);
  }
  return changes;
}

export function getDB(){
  if(db) return db;
  ensureDataDir();
  const exists = fs.existsSync(DB_PATH);
  // Never write into a file that is not ours: a karta.db from another program
  // in the same folder is left alone and the app refuses to start.
  if(exists) assertKartaDatabaseFile();
  const conn = new DatabaseSync(DB_PATH);
  // Connection-level settings only (they do not touch the file), so a database
  // that ends up refused is byte-for-byte what it was before the app started.
  conn.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  if(exists){
    let changes = [];
    try{
      changes = migrateExistingSchema(conn);
    }catch(e){
      try{ conn.close(); }catch{}
      if(e && e.code === 'KARTA_DB_REFUSED') throw e;
      refuseOlderLayout(e);
    }
    if(changes.length) console.warn('[db] Schema migration applied — ' + changes.join('; '));
  }
  // Only after the file is known to be ours and upgraded do we switch it to WAL.
  conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db = conn;
  initSchema(db, !exists);
  return db;
}

export function closeDB(){
  if(db){
    try{ db.close(); }catch{}
    db = null;
  }
}

function initSchema(conn, fresh=false){
  // Persistent login: auth_sessions must exist even on existing DBs (previous schema lacked it)
  // Must be before any business tables so upgraded installs get persistence without recreation.
  // Not part of STORES — excluded from backup/restore.
  conn.exec(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      csrf TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);`);

  // Always ensure schema exists — do not early-return for existing DB
  // An existing database is migrated forward in getDB(); an older layout that
  // cannot be migrated is refused there and the server does not start.
  // Enable FKs must be on
  conn.exec('PRAGMA foreign_keys=ON;');

  // 1. vehicleOwners
  conn.exec(`
    CREATE TABLE IF NOT EXISTS vehicleOwners (
      id TEXT PRIMARY KEY,
      vehicle_number TEXT NOT NULL,
      name TEXT NOT NULL,
      notes TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_vehicleOwners_name ON vehicleOwners(name) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_vehicleOwners_deleted ON vehicleOwners(deleted_at);`);
  // Optional partial unique on vehicle_number where active
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_vehicleOwners_number_active ON vehicleOwners(vehicle_number) WHERE deleted_at IS NULL;`);

  // 2. offices
  conn.exec(`
    CREATE TABLE IF NOT EXISTS offices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      hamolaRows TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_offices_name_active ON offices(name) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_offices_deleted ON offices(deleted_at);`);

  // 3. drivers — TEXT PK, not INTEGER
  conn.exec(`
    CREATE TABLE IF NOT EXISTS drivers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_drivers_name ON drivers(name) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_drivers_phone ON drivers(phone) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_drivers_deleted ON drivers(deleted_at);`);

  // 4. vehicles — owner_id -> vehicleOwners, NOT office_id
  conn.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id TEXT PRIMARY KEY,
      plate TEXT NOT NULL,
      owner_id TEXT REFERENCES vehicleOwners(id) ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
      owner_name TEXT,
      notes TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_vehicles_plate ON vehicles(plate) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_vehicles_owner ON vehicles(owner_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_vehicles_deleted ON vehicles(deleted_at);`);

  // 5. receipts
  conn.exec(`
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      client_id TEXT,
      client_type TEXT CHECK(client_type IN ('owner','office')),
      client_name TEXT,
      receipt_date TEXT,
      total INTEGER NOT NULL DEFAULT 0 CHECK(total >= 0),
      notes TEXT,
      company_name TEXT,
      company_phone TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipts_client ON receipts(client_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipts_date ON receipts(receipt_date) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipts_deleted ON receipts(deleted_at);`);

  // 6. receipt_rows — vehicle_id NOT NULL RESTRICT
  conn.exec(`
    CREATE TABLE IF NOT EXISTS receipt_rows (
      row_id TEXT PRIMARY KEY,
      receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
      driver_id TEXT REFERENCES drivers(id) ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
      vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
      vehicle_plate TEXT,
      driver_price INTEGER NOT NULL DEFAULT 0,
      driver_settlement_price INTEGER,
      loading TEXT,
      destination TEXT,
      office TEXT,
      advance INTEGER NOT NULL DEFAULT 0,
      net INTEGER NOT NULL DEFAULT 0,
      sarf INTEGER NOT NULL DEFAULT 0,
      kartano TEXT,
      date TEXT,
      driver_name TEXT,
      type TEXT,
      weight TEXT,
      weight2 TEXT,
      deficit TEXT,
      weightTotal TEXT,
      officeAmount INTEGER NOT NULL DEFAULT 0,
      discount INTEGER NOT NULL DEFAULT 0,
      "add" INTEGER NOT NULL DEFAULT 0,
      row_order INTEGER,
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid')),
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipt_rows_receipt ON receipt_rows(receipt_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipt_rows_driver ON receipt_rows(driver_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipt_rows_vehicle ON receipt_rows(vehicle_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_receipt_rows_receipt_driver ON receipt_rows(receipt_id, driver_id) WHERE deleted_at IS NULL;`);

  // 7. vehicle_ledger
  conn.exec(`
    CREATE TABLE IF NOT EXISTS vehicle_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT,
      owner_name TEXT,
      client_id TEXT,
      client_type TEXT,
      client_name TEXT,
      vehicle_id TEXT REFERENCES vehicles(id) ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
      vehicle_plate TEXT,
      type TEXT CHECK(type IN ('deposit','withdraw','driver_karta_payment')),
      effect TEXT,
      amount INTEGER NOT NULL,
      reference_type TEXT,
      reference_id TEXT,
      date TEXT,
      applied_at TEXT,
      is_reversed INTEGER NOT NULL DEFAULT 0,
      reversed_at TEXT,
      note TEXT,
      maintenance_type TEXT,
      maintenance_quantity REAL,
      batch_id TEXT,
      settlement_group_id TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_vehicle ON vehicle_ledger(vehicle_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_reference ON vehicle_ledger(reference_id) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_reference_type ON vehicle_ledger(reference_type) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_effect ON vehicle_ledger(effect) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_type ON vehicle_ledger(type) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_is_reversed ON vehicle_ledger(is_reversed) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_ref_active ON vehicle_ledger(reference_id, is_reversed) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_deleted ON vehicle_ledger(deleted_at);`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_settlement_group ON vehicle_ledger(settlement_group_id) WHERE deleted_at IS NULL;`);

  // 8. loadPrices
  conn.exec(`
    CREATE TABLE IF NOT EXISTS loadPrices (
      id TEXT PRIMARY KEY,
      loading TEXT,
      destination TEXT,
      canonical_loading TEXT,
      canonical_destination TEXT,
      canonical_route TEXT,
      price INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_loadPrices_route_active ON loadPrices(canonical_route) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_loadPrices_deleted ON loadPrices(deleted_at);`);

  // 9. mainCapitalTreasury
  conn.exec(`
    CREATE TABLE IF NOT EXISTS mainCapitalTreasury (
      id TEXT PRIMARY KEY,
      type TEXT CHECK(type IN ('deposit','withdraw')),
      amount INTEGER NOT NULL,
      date TEXT,
      note TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER
    ) STRICT;
  `);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_capital_type ON mainCapitalTreasury(type) WHERE deleted_at IS NULL;`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_capital_deleted ON mainCapitalTreasury(deleted_at);`);

  // 10. adminCredentials — deleted_at must be NULL
  conn.exec(`
    CREATE TABLE IF NOT EXISTS adminCredentials (
      id TEXT PRIMARY KEY CHECK(id='admin'),
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER,
      deleted_at INTEGER CHECK(deleted_at IS NULL)
    ) STRICT;
  `);
}

// Helpers for normalize before insert
export function normalizeForStore(store, payload){
  return normalizeRecordForStore(store, payload);
}

// Integer-cents validation for monetary columns — ensures DB write boundary rejects floats
const MONETARY_COLUMNS = {
  receipts: new Set(['total']),
  receipt_rows: new Set(['driver_price','driver_settlement_price','advance','net','sarf','officeAmount','discount','add']),
  vehicle_ledger: new Set(['amount']),
  loadPrices: new Set(['price']),
  mainCapitalTreasury: new Set(['amount']),
};
function assertStoreIntegerCents(store, record){
  const cols = MONETARY_COLUMNS[store];
  if(!cols) return;
  for(const col of cols){
    if(col in record){
      Money.assertIntegerCents(record[col], `${store}.${col}`);
    }
  }
}

// Generic CRUD with driver normalization + timestamps
export function dbAdd(store, payload){
  const dbc = getDB();
  quoteTable(store);
  let rec = normalizeForStore(store, payload);
  const now = Date.now();
  rec.updated_at = now;
  if((rec).created_at == null) rec.created_at = now;
  if(rec.deleted_at === undefined) rec.deleted_at = null;

  // For drivers: generate UUID if no id
  if(store==='drivers' && !rec.id){
    rec.id = crypto.randomUUID();
  }

  // Validate monetary fields are integer cents before INSERT
  assertStoreIntegerCents(store, rec);

  const cols = Object.keys(rec);
  cols.forEach(c=> validateColumn(store, c));
  const placeholders = cols.map(()=> '?').join(',');
  const sql = `INSERT INTO ${quoteTable(store)} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${placeholders})`;
  const stmt = dbc.prepare(sql);
  stmt.run(...cols.map(c=> rec[c] === undefined ? null : rec[c]));
  // return inserted with id
  return dbGetById(store, rec.id ?? rec.row_id);
}

export function dbGetAll(store, filters=null){
  const dbc = getDB();
  quoteTable(store);
  let rows = dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId('deleted_at')} IS NULL`).all();
  if(filters){
    for(const k of Object.keys(filters)) validateColumn(store, k);
    rows = rows.filter(r=> Object.entries(filters).every(([k,v])=> r[k]===v));
  }
  return rows;
}

export function dbGetById(store, id){
  const dbc = getDB();
  quoteTable(store);
  const keyCol = store==='receipt_rows' ? 'row_id' : 'id';
  const row = dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId(keyCol)}=? AND ${quoteId('deleted_at')} IS NULL`).get(id);
  return row || null;
}

export function dbGetByIdIncludeDeleted(store, id){
  const dbc = getDB();
  quoteTable(store);
  const keyCol = store==='receipt_rows' ? 'row_id' : 'id';
  return dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId(keyCol)}=?`).get(id) || null;
}

export function dbGetByIndex(store, index, value){
  // Map indexes to columns for SQLite
  const idxMap = {
    'by_vehicle':'vehicle_id','by_reference_id':'reference_id','by_reference_type':'reference_type',
    'by_effect':'effect','by_type':'type','by_is_reversed':'is_reversed','by_deleted':'deleted_at',
    'by_plate':'plate','by_office':'owner_id','by_name':'name','by_phone':'phone',
    'by_canonical_route':'canonical_route','by_receipt':'receipt_id','by_driver':'driver_id'
  };
  const col = idxMap[index] || index;
  quoteTable(store);
  validateColumn(store, col);
  const dbc = getDB();
  // handle compound
  if(Array.isArray(value)){
    // for by_ref_active [reference_id,is_reversed]
    validateColumn(store, 'reference_id'); validateColumn(store, 'is_reversed');
    return dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId('reference_id')}=? AND ${quoteId('is_reversed')}=? AND ${quoteId('deleted_at')} IS NULL`).all(value[0], value[1]);
  }
  return dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId(col)}=? AND ${quoteId('deleted_at')} IS NULL`).all(value);
}

export function dbFindByFields(store, filters={}, options={}){
  const dbc = getDB();
  quoteTable(store);
  for(const k of Object.keys(filters)) validateColumn(store, k);
  let rows = dbc.prepare(`SELECT * FROM ${quoteTable(store)}`).all();
  const includeDeleted = options.includeDeleted===true;
  return rows.filter(r=>{
    if(!includeDeleted && r.deleted_at !== null) return false;
    return Object.entries(filters).every(([k,v])=> r[k]===v);
  });
}

export function dbUpdate(store, id, patch){
  const dbc = getDB();
  quoteTable(store);
  const existing = dbGetByIdIncludeDeleted(store, id);
  if(!existing) throw new Error(`Record ${id} not found in ${store}`);
  if(existing.deleted_at !== null) throw new Error(`Record ${id} is soft-deleted`);
  let merged = {...existing, ...patch};
  merged = normalizeForStore(store, merged);
  merged.updated_at = Date.now();
  const cols = Object.keys(patch);
  cols.forEach(c=> validateColumn(store, c));
  // Validate monetary integer cents on patch before UPDATE
  assertStoreIntegerCents(store, patch);
  // always update updated_at
  const setClause = cols.map(c=> `${quoteId(c)}=?`).join(', ') + `, ${quoteId('updated_at')}=?`;
  const keyCol = store==='receipt_rows' ? 'row_id' : 'id';
  const sql = `UPDATE ${quoteTable(store)} SET ${setClause} WHERE ${quoteId(keyCol)}=?`;
  const vals = cols.map(c=> merged[c] === undefined ? null : merged[c]);
  vals.push(merged.updated_at, id);
  dbc.prepare(sql).run(...vals);
  return dbGetById(store, id);
}

export function dbDelete(store, id){
  const dbc = getDB();
  quoteTable(store);
  const existing = dbGetByIdIncludeDeleted(store, id);
  if(!existing) throw new Error(`Record ${id} not found in ${store}`);
  if(existing.deleted_at !== null) throw new Error(`Record ${id} already deleted`);
  const now = Date.now();
  const keyCol = store==='receipt_rows' ? 'row_id' : 'id';
  dbc.prepare(`UPDATE ${quoteTable(store)} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId(keyCol)}=?`).run(now, now, id);
  return dbc.prepare(`SELECT * FROM ${quoteTable(store)} WHERE ${quoteId(keyCol)}=?`).get(id);
}

export function dbHardDelete(store, id){
  const dbc = getDB();
  quoteTable(store);
  const keyCol = store==='receipt_rows' ? 'row_id' : 'id';
  dbc.prepare(`DELETE FROM ${quoteTable(store)} WHERE ${quoteId(keyCol)}=?`).run(id);
}

export function dbTransaction(ops){
  const dbc = getDB();
  const results=[];
  dbc.exec('BEGIN IMMEDIATE');
  try{
    for(const op of ops){
      if(op.op==='add'){
        results.push(dbAdd(op.store, op.payload));
      } else if(op.op==='update'){
        results.push(dbUpdate(op.store, op.id, op.patch));
      } else if(op.op==='delete'){
        if(op.hard) results.push(dbHardDelete(op.store, op.id));
        else results.push(dbDelete(op.store, op.id));
      } else throw new Error(`Unknown op ${op.op}`);
    }
    dbc.exec('COMMIT');
    return results;
  }catch(e){
    let rolledBack=false;
    try{ dbc.exec('ROLLBACK'); rolledBack=true; }catch{}
    if(!rolledBack){ try{ dbc.exec('ROLLBACK'); }catch{} }
    throw e;
  }
}

// For restore: export order lists
export { CHILD_FIRST, PARENT_FIRST, STORES };
