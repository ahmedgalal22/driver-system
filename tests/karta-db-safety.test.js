/**
 * karta-db-safety.test.js
 *
 * The rule these tests hold: the app never deletes user data to make itself
 * start. An existing database is upgraded in place when that is possible; when
 * it is not, the app refuses to start, says why in Arabic, and leaves the file
 * (and the rollback copy and the restore marker) exactly as they were.
 *
 * They also hold the data-folder rule: the app's data lives in its own folder
 * (%LOCALAPPDATA%\Karta on Windows), not in a shared D:\Karta, and a folder that
 * already holds someone else's karta.db is refused instead of written into.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { probeKartaDatabase } from '../server/utils/kartaDbProbe.js';
import { resolveDataDir, findAdoptableLegacyDataDir, isUsableDataDir, LEGACY_DEFAULT_DATA_DIRS, DEFAULT_WIN_DATA_DIR } from '../server/config.js';

const ROOT = process.cwd();
const created = [];

function tmpDir(){
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'karta-db-safety-'));
  created.push(d);
  return d;
}
after(()=>{
  for(const d of created){ try{ fs.rmSync(d, { recursive:true, force:true }); }catch{} }
});

function sha(p){ return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }

// Runs a snippet in a fresh process: server modules read KARTA_DATA_DIR once, at
// import time, so each data folder needs its own process.
function runChild(dataDir, script, { cwd = ROOT, env = {} } = {}){
  return spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, KARTA_DATA_DIR: dataDir, DATA_DIR: '', ...env },
  });
}

const DB_MODULE = JSON.stringify('file://' + path.join(ROOT, 'server', 'db.js'));

// A database in the layout shipped before settlement groups: no
// settlement_group_id / batch_id, a type CHECK that does not allow
// driver_karta_payment, and no company_name / company_phone on receipts.
// It is built from the real schema and then rolled back to the older shape, so
// every other table and column is exactly what an older install would have.
function createOldLayoutDb(dir, { dropAmount = false } = {}){
  const made = runChild(dir, `
    const { getDB, closeDB } = await import(${DB_MODULE});
    getDB();
    closeDB();
    console.log('ok');
  `);
  assert.equal(made.status, 0, made.stderr || made.stdout);

  const dbPath = path.join(dir, 'karta.db');
  const db = new DatabaseSync(dbPath);
  try{
    db.exec('PRAGMA foreign_keys=OFF;');
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vehicle_ledger'").get();
    let oldDdl = String(row.sql)
      .replace(/,\s*\n\s*settlement_group_id TEXT/, '')
      .replace(/,\s*\n\s*batch_id TEXT/, '')
      .replace(/,'driver_karta_payment'/, '');
    if (dropAmount) oldDdl = oldDdl.replace(/,\s*\n\s*amount INTEGER NOT NULL/, '');
    assert.ok(!oldDdl.includes('driver_karta_payment'), 'fixture must not allow driver_karta_payment');
    assert.ok(!oldDdl.includes('settlement_group_id'), 'fixture must not have settlement_group_id');
    const newDdl = oldDdl.replace(/CREATE TABLE (IF NOT EXISTS )?["'`]?vehicle_ledger["'`]?/i, 'CREATE TABLE vehicle_ledger__old');
    db.exec(newDdl);
    const oldCols = db.prepare('PRAGMA table_info(vehicle_ledger__old)').all().map(c=>c.name);
    const colList = oldCols.map(c=>'"' + c + '"').join(', ');
    db.exec(`INSERT INTO vehicle_ledger__old (${colList}) SELECT ${colList} FROM vehicle_ledger;`);
    db.exec('DROP TABLE vehicle_ledger;');
    db.exec('ALTER TABLE vehicle_ledger__old RENAME TO vehicle_ledger;');
    db.exec('ALTER TABLE receipts DROP COLUMN company_name;');
    db.exec('ALTER TABLE receipts DROP COLUMN company_phone;');
    const amountCol = dropAmount ? '' : ', amount';
    const amountVal = dropAmount ? '' : ', 500000';
    db.exec(`INSERT INTO vehicle_ledger (owner_name, type, effect, reference_type, reference_id, date${amountCol})
             VALUES ('صاحب أول','deposit','credit','manual','m1','2026-12-01'${amountVal});`);
    db.exec(`INSERT INTO vehicle_ledger (owner_name, type, effect, reference_type, reference_id, date${amountCol})
             VALUES ('صاحب أول','withdraw','debit','manual','m2','2026-12-02'${amountVal});`);
    db.exec(`INSERT INTO receipts (id, client_id, client_type, client_name, receipt_date, total) VALUES ('r1','c1','owner','صاحب أول','2026-12-01',100000);`);
    db.exec('PRAGMA foreign_keys=ON;');
  } finally {
    try{ db.close(); }catch{}
  }
  return dbPath;
}

// The files a destructive startup used to remove along with the database.
function writeRecoveryFiles(dir){
  const rollback = path.join(dir, 'karta.db.rollback');
  const marker = path.join(dir, 'karta.db.restore-in-progress.json');
  fs.writeFileSync(rollback, 'ROLLBACK-COPY-DO-NOT-DELETE');
  fs.writeFileSync(marker, JSON.stringify({ state:'pending', preRestore:{ counts:{ receipts:1 } } }));
  return { rollback, marker };
}

describe('Karta database safety — never destructive', () => {

  it('probe: tells a Karta database from a foreign one, a junk file and a missing file', () => {
    const dir = tmpDir();
    assert.equal(probeKartaDatabase(path.join(dir, 'nope.db')).kind, 'missing');

    const junk = path.join(dir, 'junk.db');
    fs.writeFileSync(junk, 'this is not a database');
    assert.equal(probeKartaDatabase(junk).kind, 'not-sqlite');

    const foreign = path.join(dir, 'foreign.db');
    const f = new DatabaseSync(foreign);
    f.exec('CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT);');
    f.close();
    assert.equal(probeKartaDatabase(foreign).kind, 'foreign');

    const empty = path.join(dir, 'empty.db');
    const e = new DatabaseSync(empty);
    e.close();
    assert.equal(probeKartaDatabase(empty).kind, 'empty');

    const karta = createOldLayoutDb(dir);
    assert.equal(probeKartaDatabase(karta).kind, 'karta');
  });

  it('an older layout is upgraded in place: rows kept, columns added, settlement type allowed', () => {
    const dir = tmpDir();
    const dbPath = createOldLayoutDb(dir);
    const { rollback, marker } = writeRecoveryFiles(dir);
    const rollbackHash = sha(rollback);
    const markerHash = sha(marker);

    const out = runChild(dir, `
      const { getDB, closeDB } = await import(${DB_MODULE});
      const db = getDB();
      const cols = db.prepare("PRAGMA table_info(vehicle_ledger)").all().map(r=>r.name);
      const ledgerRows = db.prepare("SELECT count(*) AS n FROM vehicle_ledger").get().n;
      const receiptRows = db.prepare("SELECT count(*) AS n FROM receipts").get().n;
      db.exec("INSERT INTO vehicle_ledger (owner_name, type, effect, amount) VALUES ('صاحب أول','driver_karta_payment','credit',1000)");
      const afterInsert = db.prepare("SELECT count(*) AS n FROM vehicle_ledger").get().n;
      closeDB();
      console.log(JSON.stringify({ cols, ledgerRows, receiptRows, afterInsert }));
    `);

    assert.equal(out.status, 0, out.stderr || out.stdout);
    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.ok(res.cols.includes('settlement_group_id'), 'settlement_group_id must be added');
    assert.ok(res.cols.includes('batch_id'), 'batch_id must be added');
    assert.ok(res.cols.includes('amount'), 'existing columns must be kept');
    assert.equal(res.ledgerRows, 2, 'existing ledger rows must survive the upgrade');
    assert.equal(res.receiptRows, 1, 'rows in other tables must survive the upgrade');
    assert.equal(res.afterInsert, 3, 'the widened CHECK must accept driver_karta_payment');

    assert.ok(fs.existsSync(dbPath), 'the database file must still exist');
    assert.equal(sha(rollback), rollbackHash, 'the rollback copy must not be touched');
    assert.equal(sha(marker), markerHash, 'the restore marker must not be touched');
  });

  it('a karta.db belonging to another program is refused, not opened, not deleted', () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'karta.db');
    const foreign = new DatabaseSync(dbPath);
    foreign.exec('CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT);');
    foreign.exec("INSERT INTO customers (id, name) VALUES ('c1','عميل');");
    foreign.close();
    const before = sha(dbPath);
    const { rollback, marker } = writeRecoveryFiles(dir);
    const rollbackHash = sha(rollback);
    const markerHash = sha(marker);

    const out = runChild(dir, `
      const { getDB } = await import(${DB_MODULE});
      try{ getDB(); console.log(JSON.stringify({ ok:true })); }
      catch(e){ console.log(JSON.stringify({ ok:false, code:e.code, message:e.message })); }
    `);

    assert.equal(out.status, 0, out.stderr);
    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.equal(res.ok, false, 'getDB must refuse a foreign database');
    assert.equal(res.code, 'KARTA_DB_REFUSED');
    assert.match(res.message, /مش قاعدة بيانات نظام السائقين/);
    assert.match(res.message, /ما فتحش القاعدة/, 'the message must say the file was not opened');
    assert.equal(sha(dbPath), before, 'the foreign database file must be byte-for-byte unchanged');
    assert.equal(sha(rollback), rollbackHash);
    assert.equal(sha(marker), markerHash);

    // The foreign table is still readable, untouched.
    const check = new DatabaseSync(dbPath, { readOnly: true });
    const n = check.prepare('SELECT count(*) AS n FROM customers').get().n;
    check.close();
    assert.equal(n, 1);
  });

  it('a file named karta.db that is not a database is refused and left alone', () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'karta.db');
    fs.writeFileSync(dbPath, 'not a sqlite file at all');
    const before = sha(dbPath);

    const out = runChild(dir, `
      const { getDB } = await import(${DB_MODULE});
      try{ getDB(); console.log(JSON.stringify({ ok:true })); }
      catch(e){ console.log(JSON.stringify({ ok:false, code:e.code, message:e.message })); }
    `);
    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'KARTA_DB_REFUSED');
    assert.match(res.message, /مش ملف قاعدة بيانات SQLite صالح/);
    assert.equal(sha(dbPath), before);
  });

  it('an older layout that cannot be upgraded automatically is refused with a clear Arabic message, data intact', () => {
    const dir = tmpDir();
    const dbPath = createOldLayoutDb(dir, { dropAmount:true });
    const before = sha(dbPath);
    const { rollback, marker } = writeRecoveryFiles(dir);
    const rollbackHash = sha(rollback);
    const markerHash = sha(marker);

    const out = runChild(dir, `
      const { getDB } = await import(${DB_MODULE});
      try{ getDB(); console.log(JSON.stringify({ ok:true })); }
      catch(e){ console.log(JSON.stringify({ ok:false, code:e.code, message:e.message })); }
    `);

    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'KARTA_DB_REFUSED');
    assert.match(res.message, /بترتيب جداول أقدم من الإصدار الحالي ومحتاجة ترقية/);
    assert.match(res.message, /مافيش أي بيانات اتمسحت/);
    assert.equal(sha(dbPath), before, 'a refused database must be byte-for-byte unchanged');
    assert.equal(sha(rollback), rollbackHash);
    assert.equal(sha(marker), markerHash);

    const check = new DatabaseSync(dbPath, { readOnly:true });
    assert.equal(check.prepare('SELECT count(*) AS n FROM vehicle_ledger').get().n, 2);
    assert.equal(check.prepare('SELECT count(*) AS n FROM receipts').get().n, 1);
    check.close();
  });

  it('a healthy database opens normally and keeps its data across restarts', () => {
    const dir = tmpDir();
    const first = runChild(dir, `
      const { getDB, closeDB } = await import(${DB_MODULE});
      const db = getDB();
      db.prepare("INSERT INTO vehicleOwners (id, vehicle_number, name) VALUES ('o1','55','صاحب أول')").run();
      closeDB();
      console.log(JSON.stringify({ ok:true }));
    `);
    assert.equal(first.status, 0, first.stderr || first.stdout);

    const second = runChild(dir, `
      const { getDB, closeDB } = await import(${DB_MODULE});
      const db = getDB();
      const row = db.prepare("SELECT name FROM vehicleOwners WHERE id='o1'").get();
      closeDB();
      console.log(JSON.stringify({ ok:true, name: row && row.name }));
    `);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const res = JSON.parse(second.stdout.trim().split('\n').pop());
    assert.equal(res.name, 'صاحب أول');
  });

  it('the server exits with the Arabic reason instead of starting on a foreign database', () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'karta.db');
    const foreign = new DatabaseSync(dbPath);
    foreign.exec('CREATE TABLE customers (id TEXT PRIMARY KEY);');
    foreign.close();
    const before = sha(dbPath);

    const out = spawnSync(process.execPath, ['--no-warnings', 'server/index.js'], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, KARTA_DATA_DIR: dir, PORT: '0' },
    });

    assert.equal(out.status, 3, `server must exit 3 on a foreign database; stderr=${out.stderr}`);
    assert.match(out.stderr, /مش قاعدة بيانات نظام السائقين/);
    assert.match(out.stderr, /left unchanged; no file was deleted/);
    assert.equal(sha(dbPath), before);
  });

  it('no code path in server/db.js deletes the database, its side files or the recovery copies', () => {
    const src = fs.readFileSync(path.join(ROOT, 'server', 'db.js'), 'utf8');
    for (const forbidden of ['unlinkSync', 'unlink(', 'rmSync', 'rm(', 'deleteExistingDBFiles', 'ROLLBACK_DB_PATH', 'RESTORE_MARKER_PATH', 'TMP_DB_PATH']) {
      assert.ok(!src.includes(forbidden), `server/db.js must not reference ${forbidden}`);
    }
    // The recovery paths still exist for the backup/restore flow.
    const cfg = fs.readFileSync(path.join(ROOT, 'server', 'config.js'), 'utf8');
    assert.ok(cfg.includes('ROLLBACK_DB_PATH'));
    assert.ok(cfg.includes('RESTORE_MARKER_PATH'));
  });
});

describe('Karta data folder — the app\'s own folder, not a shared D:\\Karta', () => {

  it('Windows default is the app\'s own folder D:\\KartaData', () => {
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\ahmed\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => true,
    });
    assert.equal(got, 'D:\\KartaData');
    assert.equal(DEFAULT_WIN_DATA_DIR, 'D:\\KartaData');
  });

  it('when D: is missing or not writable the app falls back to %LOCALAPPDATA%\\Karta and logs it', () => {
    const logged = [];
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\ahmed\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => false,
      log: (m) => logged.push(m),
    });
    assert.equal(got, 'C:\\Users\\ahmed\\AppData\\Local\\Karta');
    assert.equal(logged.length, 1, 'the fallback is written to the log once');
    assert.ok(logged[0].includes('D:\\KartaData'), 'the log names the folder it could not use');
    assert.ok(logged[0].includes('C:\\Users\\ahmed\\AppData\\Local\\Karta'), 'the log names the fallback');
    assert.ok(logged[0].includes('not available'));
  });

  it('isUsableDataDir reports a missing drive as unusable and a real folder as usable', () => {
    const dir = tmpDir();
    assert.equal(isUsableDataDir(dir), true);
    assert.equal(isUsableDataDir('Z:\\KartaData'), false, 'a drive that does not exist is not usable');
  });

  it('the fallback uses %USERPROFILE%\\AppData\\Local when LOCALAPPDATA is not set', () => {
    const got = resolveDataDir({
      env: {},
      platform: 'win32',
      homeDir: 'C:\\Users\\ahmed',
      probe: () => ({ kind: 'missing', tables: [] }),
      dirWritable: () => false,
    });
    assert.equal(got, 'C:\\Users\\ahmed\\AppData\\Local\\Karta');
  });

  it('an existing Karta database in the old D:\\Karta folder is adopted as-is', () => {
    const probes = [];
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\ahmed\\AppData\\Local' },
      platform: 'win32',
      probe: (p) => { probes.push(p); return { kind: 'karta', tables: ['vehicle_ledger'] }; },
    });
    assert.equal(got, 'D:\\Karta', 'an existing installation keeps using its data');
    assert.deepEqual(probes, ['D:\\Karta\\karta.db'], 'only the old default folder is probed');
  });

  it('a foreign karta.db in the old D:\\Karta folder is ignored: the app uses D:\\KartaData', () => {
    const got = resolveDataDir({
      env: { LOCALAPPDATA: 'C:\\Users\\ahmed\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'foreign', tables: ['customers'] }),
      dirWritable: () => true,
    });
    assert.equal(got, 'D:\\KartaData');
  });

  it('KARTA_DATA_DIR still wins over the default and over adoption', () => {
    const got = resolveDataDir({
      env: { KARTA_DATA_DIR: 'E:\\KartaData', LOCALAPPDATA: 'C:\\Users\\ahmed\\AppData\\Local' },
      platform: 'win32',
      probe: () => ({ kind: 'karta', tables: ['vehicle_ledger'] }),
    });
    assert.equal(got, 'E:\\KartaData');
  });

  it('a real Karta database in the old D:\\Karta folder is used as-is, and no other folder is created', { skip: process.platform === 'win32' ? 'needs a POSIX host: the old folder is created as a literal "D:\\Karta" path name' : false }, () => {
    const cwd = tmpDir();
    const localAppData = path.join(cwd, 'localappdata');
    // The old default folder, as the Windows path the code probes for it.
    const legacyFile = path.join(cwd, 'D:\\Karta\\karta.db');

    // A genuine Karta database (written by the app itself), then placed where the
    // old version would have left it.
    const seed = tmpDir();
    const made = runChild(seed, `
      const { getDB, closeDB } = await import(${DB_MODULE});
      const db = getDB();
      db.prepare("INSERT INTO vehicleOwners (id, vehicle_number, name) VALUES ('o1','77','صاحب قديم')").run();
      closeDB();
      console.log('ok');
    `);
    assert.equal(made.status, 0, made.stderr || made.stdout);
    fs.copyFileSync(path.join(seed, 'karta.db'), legacyFile);
    const before = sha(legacyFile);

    // What the app resolves on Windows with that folder present.
    const out = runChild('', `
      const cfg = await import(${JSON.stringify('file://' + path.join(ROOT, 'server', 'config.js'))});
      const fs = await import('node:fs');
      const got = cfg.resolveDataDir({ platform:'win32', env:{ LOCALAPPDATA: ${JSON.stringify(localAppData)} } });
      console.log(JSON.stringify({ got, localAppDataExists: fs.existsSync(${JSON.stringify(localAppData)}) }));
    `, { cwd });

    assert.equal(out.status, 0, out.stderr || out.stdout);
    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.equal(res.got, 'D:\\Karta', 'the app must keep using the database that is already there');
    assert.equal(res.localAppDataExists, false, 'no other data folder may be created');
    assert.equal(sha(legacyFile), before, 'the existing database must not be moved, copied or changed');
  });

  it('an older database in the adopted D:\\Karta folder is upgraded in place and keeps every row', { skip: process.platform === 'win32' ? 'needs a POSIX host: the old folder is created as a literal "D:\\Karta" path name' : false }, () => {
    const cwd = tmpDir();
    const legacyDir = path.join(cwd, 'D:\\Karta');
    fs.mkdirSync(legacyDir, { recursive: true });
    const seed = tmpDir();
    createOldLayoutDb(seed);
    fs.copyFileSync(path.join(seed, 'karta.db'), path.join(legacyDir, 'karta.db'));

    const out = runChild('D:\\Karta', `
      const { getDB, closeDB } = await import(${DB_MODULE});
      const db = getDB();
      const cols = db.prepare("PRAGMA table_info(vehicle_ledger)").all().map(r=>r.name);
      const ledgerRows = db.prepare("SELECT count(*) AS n FROM vehicle_ledger").get().n;
      const receiptRows = db.prepare("SELECT count(*) AS n FROM receipts").get().n;
      const owners = db.prepare("SELECT count(*) AS n FROM vehicle_ledger WHERE owner_name = 'صاحب أول'").get().n;
      db.exec("INSERT INTO vehicle_ledger (owner_name, type, effect, amount) VALUES ('صاحب أول','driver_karta_payment','credit',1000)");
      const afterInsert = db.prepare("SELECT count(*) AS n FROM vehicle_ledger").get().n;
      closeDB();
      console.log(JSON.stringify({ cols, ledgerRows, receiptRows, owners, afterInsert }));
    `, { cwd });

    assert.equal(out.status, 0, out.stderr || out.stdout);
    const res = JSON.parse(out.stdout.trim().split('\n').pop());
    assert.ok(res.cols.includes('settlement_group_id') && res.cols.includes('batch_id'), 'the upgrade runs in the adopted folder');
    assert.equal(res.ledgerRows, 2, 'every ledger row survives');
    assert.equal(res.receiptRows, 1, 'every receipt survives');
    assert.equal(res.owners, 2, 'the rows keep their values');
    assert.equal(res.afterInsert, 3, 'the widened CHECK accepts driver_karta_payment');
    assert.ok(!fs.existsSync(path.join(cwd, 'localappdata')), 'nothing is written to another folder');
    const upgraded = new DatabaseSync(path.join(legacyDir, 'karta.db'), { readOnly: true });
    const cols = upgraded.prepare('PRAGMA table_info(vehicle_ledger)').all().map(c=>c.name);
    upgraded.close();
    assert.ok(cols.includes('settlement_group_id'), 'the same file in the old folder is the upgraded one');
  });

  it('adoption helper only ever returns a folder that holds a Karta database', () => {
    assert.deepEqual(LEGACY_DEFAULT_DATA_DIRS.win32, ['D:\\Karta']);
    assert.equal(findAdoptableLegacyDataDir({ platform:'win32', probe:()=>({ kind:'empty' }) }), null);
    assert.equal(findAdoptableLegacyDataDir({ platform:'win32', probe:()=>({ kind:'karta' }) }), 'D:\\Karta');
  });
});
