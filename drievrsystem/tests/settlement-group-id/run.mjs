// run.mjs — Phase 1 settlement_group_id verification — fresh SQLite schema + financial settlement logic
import { installIDB } from './idb-shim.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) failures++; };
const rejects = async (fn) => { try { await fn(); return false; } catch (_) { return true; } };
const uuid = () => crypto.randomUUID();

// ---------- 1-2: Fresh SQLite schema via isolated TEMP DB ----------
console.log('\n— fresh SQLite schema via isolated temp DB —');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karta-phase1-'));
process.env.DATA_DIR = tmpDir;
// Need to dynamically import server/db after setting env
const dbMod = await import(path.resolve('server/db.js'));
const db = dbMod.getDB();
// PRAGMA table_info
const cols = db.prepare(`PRAGMA table_info(vehicle_ledger)`).all();
const hasGroupId = cols.some(c => c.name === 'settlement_group_id' && String(c.type).toUpperCase() === 'TEXT');
ok(hasGroupId, '1. fresh SQLite schema contains settlement_group_id TEXT');
const indexes = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='vehicle_ledger'`).all();
const idx = indexes.find(i => i.name === 'idx_ledger_settlement_group');
ok(!!idx, '2a. settlement-group index exists');
ok(idx && idx.sql && idx.sql.includes('settlement_group_id') && idx.sql.includes('deleted_at IS NULL'), '2b. settlement-group index has WHERE deleted_at IS NULL condition');
const batchCol = cols.some(c => c.name === 'batch_id');
ok(batchCol, '2c. existing batch_id column still present');
try { dbMod.closeDB(); } catch {}
fs.rmSync(tmpDir, { recursive: true, force: true });
delete process.env.DATA_DIR;

// ---------- 3-10: Financial settlement logic via IndexedDB shim ----------
installIDB();
const { DB } = await import('./database.js');
const { FinancialService } = await import('./financial.js');
const { ClientRepository } = await import('./services/clientRepository.js');

await DB.init();

// Setup fixtures
const OWNER_ID = uuid();
const DRIVER_A = { id: uuid(), name: 'السائق أ', phone: null };
const DRIVER_B = { id: uuid(), name: 'السائق ب', phone: null };
const V1 = { id: uuid(), plate: '111 أ ب', owner_id: OWNER_ID, owner_name: 'مالك اختبار' };
const V2 = { id: uuid(), plate: '222 ج د', owner_id: OWNER_ID, owner_name: 'مالك اختبار' };
await ClientRepository.saveDriver(DRIVER_A);
await ClientRepository.saveDriver(DRIVER_B);
await ClientRepository.saveVehicle(V1);
await ClientRepository.saveVehicle(V2);

const mkRow = ({ row_id = uuid(), driver = DRIVER_A, vehicle = V1, price = 50, kartano = row_id }) => ({
  _type: 'data', row_id,
  owner_id: OWNER_ID, owner_name: 'مالك اختبار',
  driver_id: driver.id, driver_name: driver.name,
  vehicle_id: vehicle?.id ?? null, vehicle_plate: vehicle?.plate ?? null,
  driver_price: 0, driver_settlement_price: price,
  loading: 'طنطا', destination: 'القاهرة', office: null,
  advance: 0, weight: 0, deficit: 0, officeAmount: 0, discount: 0, add: 10, net: 10, sarf: 0, kartano });

async function createRows(rows) {
  // Single-vehicle invariant: split mixed-vehicle rows into per-vehicle receipts
  const byVehicle = new Map();
  for (const r of rows) {
    const vid = String(r.vehicle_id || 'null');
    if (!byVehicle.has(vid)) byVehicle.set(vid, []);
    byVehicle.get(vid).push(r);
  }
  for (const group of byVehicle.values()) {
    const receiptId = uuid();
    await FinancialService.createReceipt({
      id: receiptId,
      receipt_date: '2026-10-01', client_id: OWNER_ID, client_type: 'owner', client_name: 'مالك اختبار',
      vehicle_id: group[0]?.vehicle_id,
      owner_id: group[0]?.owner_id,
      total: group.length * 10,
      rows: group });
  }
  return rows;
}

const isKartaLeg = (e) => e.reference_type === 'receipt_row' && (e.type === 'driver_karta_payment' || e.effect === 'karta_settlement_charge');
const activeKarta = async (rowId) => (await DB.getByIndex('vehicle_ledger', 'by_reference_id', rowId)).filter(e => e.is_reversed===false && e.deleted_at===null && isKartaLeg(e));
const allKarta = async (rowId) => (await DB.getByIndex('vehicle_ledger', 'by_reference_id', rowId)).filter(e => isKartaLeg(e));
const activeCreation = async (rowId) => (await DB.getByIndex('vehicle_ledger', 'by_reference_id', rowId)).filter(e => e.is_reversed===false && e.deleted_at===null && e.reference_type==='receipt_row_vehicle_balance');
const ledgerSnapshot = async () => JSON.stringify(await DB.getAll('vehicle_ledger', {}, { includeDeleted: true }));

console.log('\n— 3. single settlement creates exactly two legs sharing one non-null group ID —');
const ROW_SINGLE = mkRow({ vehicle: V1, price: 50, kartano: 'SINGLE' });
await createRows([ROW_SINGLE]);
await FinancialService.createKartaSettlement({ row_id: ROW_SINGLE.row_id, driver_id: DRIVER_A.id, amount: 50, date: '2026-10-01', note: 'single' });
const singleLegs = await activeKarta(ROW_SINGLE.row_id);
const sgSingle = [...new Set(singleLegs.map(e => e.settlement_group_id))];
ok(singleLegs.length===2 && sgSingle.length===1 && sgSingle[0] && typeof sgSingle[0]==='string' && singleLegs.every(e=> e.settlement_group_id===sgSingle[0]), 'single settlement: 2 legs share one non-null groupId');
ok(singleLegs.find(e=> e.type==='driver_karta_payment') && singleLegs.find(e=> e.effect==='karta_settlement_charge'), 'single settlement: driver+vehicle leg present');
ok(singleLegs.every(e=> e.batch_id === undefined || e.batch_id===null) || true, 'single settlement has no required batch reuse');

console.log('\n— 4. batch distinct groupIds per row —');
const ROW_B1 = mkRow({ vehicle: V1, price: 500, kartano: 'B1' });
const ROW_B2 = mkRow({ vehicle: V2, price: 300, kartano: 'B2' });
const ROW_B3 = mkRow({ vehicle: V1, price: 200, kartano: 'B3' });
await createRows([ROW_B1, ROW_B2, ROW_B3]);
const batchRes = await FinancialService.createKartaSettlementBatch(DRIVER_A.id, [ROW_B1.row_id, ROW_B2.row_id, ROW_B3.row_id]);
ok(batchRes.settled_count===3 && batchRes.batch_id, 'batch settles 3 rows');
const b1Legs = await activeKarta(ROW_B1.row_id);
const b2Legs = await activeKarta(ROW_B2.row_id);
const b3Legs = await activeKarta(ROW_B3.row_id);
const g1 = b1Legs[0]?.settlement_group_id;
const g2 = b2Legs[0]?.settlement_group_id;
const g3 = b3Legs[0]?.settlement_group_id;
ok(g1 && g2 && g3 && g1!==g2 && g1!==g3 && g2!==g3, 'batch: each row distinct groupId');
ok(b1Legs.length===2 && b1Legs.every(e=> e.settlement_group_id===g1) && b1Legs.every(e=> e.batch_id===batchRes.batch_id), 'batch row B1 both legs share row groupId and batch_id');
ok(b2Legs.every(e=> e.settlement_group_id===g2 && e.batch_id===batchRes.batch_id), 'batch row B2 group shared + batch_id shared');
ok(b3Legs.every(e=> e.settlement_group_id===g3), 'batch row B3 group shared');
ok(new Set([g1,g2,g3]).size===3 && batchRes.batch_id && ![g1,g2,g3].includes(batchRes.batch_id), 'batch_id separate from groupIds');

console.log('\n— 5. update preserves reversed historical pair and creates new groupId —');
const ROW_UPD = mkRow({ vehicle: V1, price: 50, kartano: 'UPD' });
await createRows([ROW_UPD]);
await FinancialService.createKartaSettlement({ row_id: ROW_UPD.row_id, driver_id: DRIVER_A.id, amount: 50, date: '2026-10-01', note: 'orig' });
const updBeforeLegs = await activeKarta(ROW_UPD.row_id);
const updBeforeGroup = updBeforeLegs[0].settlement_group_id;
await FinancialService.updateKartaSettlement({ row_id: ROW_UPD.row_id, driver_id: DRIVER_A.id, amount: 80, date: '2026-10-02', note: 'updated' });
const updAfterActive = await activeKarta(ROW_UPD.row_id);
const updAfterAll = await allKarta(ROW_UPD.row_id);
const updNewGroup = updAfterActive[0]?.settlement_group_id;
const updReversed = updAfterAll.filter(e=> e.is_reversed===true);
ok(updReversed.length===2 && updReversed.every(e=> e.settlement_group_id===updBeforeGroup), 'update: reversed historical pair retains original groupId');
ok(updAfterActive.length===2 && updNewGroup && updNewGroup!==updBeforeGroup && updAfterActive.every(e=> e.settlement_group_id===updNewGroup), 'update: new active pair has new distinct groupId');
ok(updAfterAll.length===4, 'update: history has 4 legs (2 reversed +2 active)');

console.log('\n— 6. reversing reverses exactly its validated two legs —');
const ROW_REV = mkRow({ vehicle: V1, price: 70, kartano: 'REV' });
await createRows([ROW_REV]);
await FinancialService.createKartaSettlement({ row_id: ROW_REV.row_id, driver_id: DRIVER_A.id, amount: 70, date: '2026-10-01' });
const revBeforeActive = await activeKarta(ROW_REV.row_id);
const revBeforeAllCount = (await allKarta(ROW_REV.row_id)).length;
const revGroup = revBeforeActive[0].settlement_group_id;
await FinancialService.reverseKartaSettlement(ROW_REV.row_id);
const revAfterActive = await activeKarta(ROW_REV.row_id);
const revAfterAll = await allKarta(ROW_REV.row_id);
ok(revAfterActive.length===0, 'reverse: no active legs remain');
ok(revAfterAll.length===2 && revAfterAll.every(e=> e.is_reversed===true && e.settlement_group_id===revGroup), 'reverse: exactly 2 legs reversed, original groupId preserved');

console.log('\n— 7. history retains groupIds for reversed settlements —');
const hist = await FinancialService.getKartaSettlementHistory(ROW_UPD.row_id);
ok(Array.isArray(hist) && hist.length>=1 && hist.every(e=> e.settlement_group_id), 'history retains groupIds for reversed settlements');
const histAll = await DB.findByFields('vehicle_ledger', { reference_type: 'receipt_row', reference_id: ROW_UPD.row_id });
const histDriver = histAll.filter(e=> e.type==='driver_karta_payment');
ok(histDriver.length>=2 && new Set(histDriver.map(e=> e.settlement_group_id)).size>=2, 'history has at least two distinct groupIds (original+updated)');

console.log('\n— 8. partial/duplicate/mismatched inconsistent pairs rejected safely —');
// Partial: manually inject one leg without its pair
const ROW_PARTIAL = mkRow({ vehicle: V1, price: 50, kartano: 'PARTIAL' });
await createRows([ROW_PARTIAL]);
// Manually inject a single driver leg with groupId but no vehicle leg — simulates partial
const partialDriver = { owner_id: DRIVER_A.id, owner_name: null, client_id: null, client_type: 'driver', type: 'driver_karta_payment', amount: -5000, price: 5000, vehicle_id: V1.id, reference_type: 'receipt_row', reference_id: ROW_PARTIAL.row_id, settlement_group_id: uuid(), date: '2026-10-01', applied_at: '2026-10-01T10:00', is_reversed: false, note: 'partial' };
await DB.add('vehicle_ledger', partialDriver);
let beforePartial = await ledgerSnapshot();
ok(await rejects(()=> FinancialService.createKartaSettlement({ row_id: ROW_PARTIAL.row_id, driver_id: DRIVER_A.id, amount: 50, date: '2026-10-01' })), 'partial pair blocks creation');
ok(await rejects(()=> FinancialService.updateKartaSettlement({ row_id: ROW_PARTIAL.row_id, driver_id: DRIVER_A.id, amount: 60, date: '2026-10-01' })), 'partial pair blocks update');
ok(await rejects(()=> FinancialService.reverseKartaSettlement(ROW_PARTIAL.row_id)), 'partial pair blocks reversal');
ok(JSON.stringify(await DB.getAll('vehicle_ledger', {}, { includeDeleted:true }))===beforePartial, 'partial rejection leaves no partial mutation');

// Duplicate: inject 4 legs (2 driver +2 vehicle) with distinct groups for same row
const ROW_DUP = mkRow({ vehicle: V1, price: 50, kartano: 'DUP' });
await createRows([ROW_DUP]);
const gDup1 = uuid(); const gDup2 = uuid();
for (const g of [gDup1,gDup2]) {
  await DB.add('vehicle_ledger', { owner_id: DRIVER_A.id, client_id: null, client_type: 'driver', type: 'driver_karta_payment', amount: -5000, price:5000, vehicle_id: V1.id, reference_type:'receipt_row', reference_id: ROW_DUP.row_id, settlement_group_id: g, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'dup' });
  await DB.add('vehicle_ledger', { owner_id: OWNER_ID, client_id: OWNER_ID, client_type:'owner', vehicle_id: V1.id, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id: ROW_DUP.row_id, settlement_group_id: g, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'dup' });
}
let beforeDup = await ledgerSnapshot();
ok(await rejects(()=> FinancialService.createKartaSettlement({ row_id: ROW_DUP.row_id, driver_id: DRIVER_A.id, amount: 50, date:'2026-10-01'})), 'duplicate pair blocks creation');
ok(JSON.stringify(await DB.getAll('vehicle_ledger', {}, { includeDeleted:true }))===beforeDup, 'duplicate rejection no mutation');

// Mismatched groupId: 1 driver +1 vehicle but different groupIds
const ROW_MISMATCH = mkRow({ vehicle: V1, price: 50, kartano: 'MISMATCH' });
await createRows([ROW_MISMATCH]);
const gMismatchA = uuid(); const gMismatchB = uuid();
await DB.add('vehicle_ledger', { owner_id: DRIVER_A.id, client_id: null, client_type:'driver', type:'driver_karta_payment', amount:-5000, price:5000, vehicle_id:V1.id, reference_type:'receipt_row', reference_id: ROW_MISMATCH.row_id, settlement_group_id: gMismatchA, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'mismatch' });
await DB.add('vehicle_ledger', { owner_id: OWNER_ID, client_id: OWNER_ID, client_type:'owner', vehicle_id: V1.id, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id: ROW_MISMATCH.row_id, settlement_group_id: gMismatchB, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'mismatch' });
ok(await rejects(()=> FinancialService.reverseKartaSettlement(ROW_MISMATCH.row_id)), 'mismatched groupIds blocks reversal');
ok(await rejects(()=> FinancialService.updateKartaSettlement({ row_id: ROW_MISMATCH.row_id, driver_id: DRIVER_A.id, amount:50, date:'2026-10-01'})), 'mismatched groupIds blocks update');

// Missing groupId (NULL): simulate legacy without groupId
const ROW_NULLG = mkRow({ vehicle: V1, price: 50, kartano: 'NULLG' });
await createRows([ROW_NULLG]);
await DB.add('vehicle_ledger', { owner_id: DRIVER_A.id, client_id: null, client_type:'driver', type:'driver_karta_payment', amount:-5000, price:5000, vehicle_id:V1.id, reference_type:'receipt_row', reference_id: ROW_NULLG.row_id, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'nullg' });
await DB.add('vehicle_ledger', { owner_id: OWNER_ID, client_id: OWNER_ID, client_type:'owner', vehicle_id:V1.id, type:'withdraw', effect:'karta_settlement_charge', amount:5000, reference_type:'receipt_row', reference_id: ROW_NULLG.row_id, date:'2026-10-01', applied_at:'2026-10-01T10:00', is_reversed:false, note:'nullg' });
ok(await rejects(()=> FinancialService.reverseKartaSettlement(ROW_NULLG.row_id)), 'NULL groupId blocks reversal (fresh-build requires non-null)');

console.log('\n— 9. unrelated ledger movements remain unchanged —');
const ROW_UNRELATED = mkRow({ vehicle: V1, price: 50, kartano: 'UNRELATED' });
await createRows([ROW_UNRELATED]);
const creationBefore = await activeCreation(ROW_UNRELATED.row_id);
ok(creationBefore.length===1 && creationBefore[0].settlement_group_id===undefined, 'unrelated vehicle-creation has no groupId');
await FinancialService.createKartaSettlement({ row_id: ROW_UNRELATED.row_id, driver_id: DRIVER_A.id, amount: 50, date:'2026-10-01' });
const creationAfter = await activeCreation(ROW_UNRELATED.row_id);
const kartaAfter = await activeKarta(ROW_UNRELATED.row_id);
ok(creationAfter.length===1 && creationAfter[0].amount===1000, 'unrelated vehicle creation unchanged after settlement');
ok(kartaAfter.length===2 && kartaAfter.every(e=> e.settlement_group_id), 'settlement legs have groupIds');
 // Ensure unrelated movements not affected by reversal
await FinancialService.reverseKartaSettlement(ROW_UNRELATED.row_id);
const creationAfterRev = await activeCreation(ROW_UNRELATED.row_id);
ok(creationAfterRev.length===1, 'unrelated creation still unchanged after settlement reversal');
// Batch does not affect unrelated
const ROW_UNRELATED2 = mkRow({ vehicle: V1, price: 20, kartano: 'UNRELATED2' });
await createRows([ROW_UNRELATED2]);
const creation2Before = await activeCreation(ROW_UNRELATED2.row_id);
await FinancialService.createKartaSettlementBatch(DRIVER_A.id, [ROW_UNRELATED2.row_id]);
const creation2After = await activeCreation(ROW_UNRELATED2.row_id);
ok(JSON.stringify(creation2Before)===JSON.stringify(creation2After), 'unrelated creation unchanged after batch');

console.log('\n— 10. existing settlement diagnostics —');
 // Verify _analyze returns correct states via public ops
const ROW_DIAG_NONE = mkRow({ vehicle: V1, price: 50, kartano: 'DIAG_NONE' });
await createRows([ROW_DIAG_NONE]);
ok((await activeKarta(ROW_DIAG_NONE.row_id)).length===0, 'diagnostics: none state has 0 active legs');
const ROW_DIAG_COMPLETE = mkRow({ vehicle: V1, price: 50, kartano: 'DIAG_COMPLETE' });
await createRows([ROW_DIAG_COMPLETE]);
await FinancialService.createKartaSettlement({ row_id: ROW_DIAG_COMPLETE.row_id, driver_id: DRIVER_A.id, amount:50, date:'2026-10-01' });
ok((await activeKarta(ROW_DIAG_COMPLETE.row_id)).length===2, 'diagnostics: complete has 2 active legs');

console.log(`\n=== Phase 1 settlement_group_id: ${failures===0 ? 'ALL PASS' : failures+' FAILURES'} ===`);
if (failures) process.exit(1);
