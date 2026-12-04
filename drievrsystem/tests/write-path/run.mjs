// run.mjs — End-to-end write-path verification through REAL production code:
// FinancialService → ReceiptRepository (PersistenceCommands) → WriteDataSource
// → DBProvider → database.js — on a faithful IndexedDB shim.
import { installIDB } from './idb-shim.mjs';
installIDB();

const { DB } = await import('./database.js');
const { FinancialService } = await import('./financial.js');
const { WriteDataSource } = await import('./services/writeDataSource.js');
const { ReceiptRepository } = await import('./services/receiptRepository.js');
const { PersistenceCommandType } = await import('./services/persistenceCommand.js');

const U = 'tester';
let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) failures++; };
const uuid = () => crypto.randomUUID();

// Receipt creation now resolves the row company before its atomic company-side
// charge is written, so all fixture companies must exist as active offices.
await DB.init();
for (const name of ['شركة أ', 'شركة ب', 'شركة ج']) {
  await DB.add('offices', { id: uuid(), name, phone: null });
}
for (const [id, plate] of [['veh-1', '111 أ ب'], ['veh-2', '222 ج د'], ['veh-3', '333 هـ و']]) {
  await DB.add('vehicles', { id, plate, owner_id: 'owner-1', owner_name: 'مالك اختبار' });
}

function makePayload(over = {}) {
  const client_id = over.client_id || 'owner-1';
  // Resolve rows early to derive header vehicle/owner (single-vehicle invariant)
  const _baseRows = [
      { row_id: uuid(), _type: 'data', owner_id: client_id, owner_name: 'مالك اختبار',
        vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
        driver_price: 11, advance: 0, loading: 'طنطا', destination: 'القاهرة',
        office: 'شركة أ', weight: 50, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 550, sarf: 0 },
      { row_id: uuid(), _type: 'data', owner_id: client_id, owner_name: 'مالك اختبار',
        vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
        driver_price: 12, advance: 0, loading: 'طنطا', destination: 'الإسكندرية',
        office: 'شركة ب', weight: 50, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 600, sarf: 0 },
    ];
  const _rows = over.rows || _baseRows;
  const _first = _rows[0] || {};
  return {
    receipt_date: '2026-07-27',
    client_id, client_type: 'owner', client_name: 'مالك اختبار',
    vehicle_id: over.vehicle_id || _first.vehicle_id,
    owner_id: over.owner_id || _first.owner_id,
    total: 1150,
    rows: _rows,
    ...over };
}

const rowsOf = async (id, includeDeleted = false) =>
  DB.findByFields('receipt_rows', { receipt_id: id }, { includeDeleted });
const ledgerOfRows = async rows => (await Promise.all(
  rows.map(row => DB.getByIndex('vehicle_ledger', 'by_reference_id', row.row_id))
)).flat();

// ─── STEP 1: createReceipt ───────────────────────────────────────────────────
console.log('\n— STEP 1: createReceipt (header + 2 rows + ledger) —');
const p1 = makePayload();
const createRes = await FinancialService.createReceipt( p1);
const rid = createRes.receipt.id;
const header1 = await DB.getById('receipts', rid);
const rows1 = await rowsOf(rid);
const ledger1 = await ledgerOfRows(rows1);
ok(!!header1 && !('username' in header1), 'receipt header has no username');
ok(header1.total === 115000 && header1.net_due === undefined && header1.previous_balance === undefined && header1.paid === undefined && header1.payout_status === undefined
  && header1.account_type === undefined && header1.shipping_number === undefined && header1.company_info === undefined
  && header1.receipt_number === undefined,
  `header money in cents; net_due/previous_balance/paid/payout_status/account_type/shipping_number/company_info/receipt_number NOT persisted (total=${header1.total})`);
ok(rows1.length === 2, `exactly 2 receipt_rows persisted (got ${rows1.length})`);
ok(rows1.every(r => r.receipt_id === rid && typeof r.driver_price === 'number'), 'rows carry receipt_id FK + cents money');
ok(ledger1.length === 4
  && ledger1.filter(entry => entry.reference_type === 'receipt_row_company_charge').length === 2
  && ledger1.filter(entry => entry.reference_type === 'receipt_row_vehicle_balance').length === 2,
  `createReceipt writes one company and one vehicle creation entry per row (got ${ledger1.length})`);

const lz = await FinancialService.createReceipt( makePayload({
  total: 100,
  rows: [ { ...makePayload().rows[0], weight: 10, driver_price: 10, net: 100 } ] })).then(r => r.receipt.id);
ok((await ledgerOfRows(await rowsOf(lz))).length === 2, 'second receipt emits its company and vehicle creation entries');
const before = (await DB.getAll('receipts')).length;
ok(before === 2, `2 receipts visible after two creates (got ${before})`);

// ─── STEP 2: updateReceipt ───────────────────────────────────────────────────
console.log('\n— STEP 2: updateReceipt (replace rows 2→3, reverse old ledger) —');
const oldRowIds = rows1.map(r => r.row_id);
const p1u = makePayload({
  id: rid, total: 1800,
  rows: [ ...makePayload().rows,
    { row_id: uuid(), _type: 'data', owner_id: 'owner-1', owner_name: 'مالك اختبار',
      vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
      driver_price: 10, advance: 0, loading: 'طنطا', destination: 'المنصورة',
      office: 'شركة ج', weight: 65, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 650, sarf: 0 } ] });
const updRes = await FinancialService.updateReceipt( rid, p1u);
const header2 = await DB.getById('receipts', rid);
const rows2 = await rowsOf(rid);
const rows2All = await rowsOf(rid, true);
const ledger2 = await ledgerOfRows(rows2);
ok(header2.total === 180000 && header2.net_due === undefined && header2.net_total === undefined && header2.previous_balance === undefined && header2.paid === undefined && header2.payout_status === undefined
  && header2.account_type === undefined && header2.shipping_number === undefined && header2.company_info === undefined
  && header2.receipt_number === undefined,
  `header updated in place; net_due/net_total/previous_balance/paid/payout_status/account_type/shipping_number/company_info/receipt_number never persisted (total=${header2.total})`);
ok(rows2.length === 3, `rows replaced: exactly 3 live rows (got ${rows2.length}) — NO duplication`);
ok(rows2.every(r => !oldRowIds.includes(r.row_id)), 'old row_ids gone from live set (fresh ids)');
ok(rows2All.length === 5, `audit trail: 2 old rows soft-deleted retained (got ${rows2All.length})`);
ok(ledger2.length === 6
  && ledger2.filter(entry => entry.reference_type === 'receipt_row_vehicle_balance').length === 3,
  `updated receipt rows retain one company and one vehicle creation entry each (got ${ledger2.length})`);
ok(!!updRes.receipt && updRes.receipt.total === 1800, 'updateReceipt returns decimalized updated receipt');

// ─── STEP 3: updateReceipt with minimal payload still succeeds ───────────────
// rows with FRESH row_ids (production-realistic: the form mints new ids on every save — reusing ids would collide with the soft-deleted audit rows by design)
const p1v = makePayload({ id: rid, total: 1800 });
await FinancialService.updateReceipt( rid, p1v);
const header3 = await DB.getById('receipts', rid);
ok(header3.payout_status === undefined && header3.paid === undefined, `REMOVED-CONTRACT (Paid phase): no payout/payment fields on updated header (payout_status=${header3.payout_status}, paid=${header3.paid})`);

// ─── STEP 4: deleteReceipt ───────────────────────────────────────────────────
console.log('\n— STEP 4: deleteReceipt (soft-delete rows + header) —');
const delRes = await FinancialService.deleteReceipt( rid);
ok(delRes.deleted === true && delRes.reversed === undefined, `REMOVED-CONTRACT (Paid phase): deleteReceipt reverses nothing — no payment legs exist (return keys: ${Object.keys(delRes).join(',')})`);
ok((await DB.getById('receipts', rid)) === null, 'deleted receipt no longer readable (getById → null)');
ok((await rowsOf(rid)).length === 0, 'all rows of deleted receipt excluded from live reads');
ok((await rowsOf(rid, true)).length === 7, `deleted rows retained as soft-deleted audit records (2+3+2 across create+2 edits, got ${(await rowsOf(rid, true)).length})`);
const deletedLedger = await ledgerOfRows(await rowsOf(rid, true));
ok(deletedLedger.length > 0 && deletedLedger.every(entry => entry.is_reversed === true),
  'deleted receipt retains only reversed creation-side ledger audit entries');
const remaining = await DB.getAll('receipts');
ok(remaining.length === 1 && remaining[0].id === lz, 'second receipt unaffected');

// ─── STEP 5: WriteDataSource guards ──────────────────────────────────────────
console.log('\n— STEP 5: WriteDataSource command-validation guards —');
let threw = null;
try { await WriteDataSource.execute([{ type: 'Add', aggregate: 'Nope', id: 'x', payload: {} }]); }
catch (e) { threw = e.message; }
ok(/Unknown aggregate/.test(threw || ''), `unknown aggregate rejected: "${threw}"`);
threw = null;
try { await WriteDataSource.execute([{ type: 'Explode', aggregate: 'Receipt', id: 'x' }]); }
catch (e) { threw = e.message; }
ok(/Unknown command type/.test(threw || ''), `unknown command type rejected: "${threw}"`);
ok(JSON.stringify(await WriteDataSource.execute([])) === '[]', 'empty command list → [] (no-op)');
ok((await DB.getAll('receipts')).length === 1, 'guards wrote nothing (store untouched)');

// ─── STEP 6: update on missing receipt fails atomically ──────────────────────
threw = null;
try { await FinancialService.updateReceipt( 'does-not-exist', makePayload({ rows: makePayload().rows })); }
catch (e) { threw = e.message; }
ok(!!threw, `update of missing receipt rejected atomically (${(threw || '').slice(0, 60)}…)`);

// ─── STEP 7: admin-only access — business records have no username ownership ───
console.log('\n— STEP 7: admin-only access — business records have no ownership metadata —');
const { ClientRepository } = await import('./services/clientRepository.js');
const { OfficeRepository } = await import('./services/officeRepository.js');
const { DashboardRepository } = await import('./services/dashboardRepository.js');
const admin = 'admin';
const driverRec = await ClientRepository.saveDriver({ id: uuid(), name: 'Shared driver' });
const officeRec = await DB.add('offices', { id: uuid(), name: 'Shared office', phone: null });
const treasuryRec = await DB.add('mainCapitalTreasury', { id: uuid(), type: 'deposit', amount: 100, date: '2026-01-01', note: null, is_reversed: false, reversed_at: null, deleted_at: null });
const sharedPayload = makePayload({ rows: [{ ...makePayload().rows[0], row_id: uuid() }] });
const sharedReceipt = (await FinancialService.createReceipt(sharedPayload)).receipt;
ok(!('username' in driverRec) && !('username' in officeRec) && !('username' in treasuryRec) && !('username' in sharedReceipt),
  'driver, office, receipt and treasury records have no username ownership');
ok((await ClientRepository.getDrivers()).some(d => d.id === driverRec.id)
  && (await OfficeRepository.getAll()).some(o => o.id === officeRec.id)
  && (await ReceiptRepository.getAll()).some(r => r.id === sharedReceipt.id)
  && (await DashboardRepository.getCapitalTransactions()).some(t => t.id === treasuryRec.id),
  'all records readable without username filter');
const unique = await ClientRepository.createDriverUnique('Shared driver');
ok(unique.id === driverRec.id, 'driver quick-add deduplicates correctly');
const oldDriver = await DB.getById('drivers', driverRec.id);
await ClientRepository.updateDriver(driverRec.id, { phone: '123' });
const updatedDriver = await DB.getById('drivers', driverRec.id);
ok(!('username' in updatedDriver) && updatedDriver.phone === '123',
  'standalone update has no username');
await DB.transaction(async tx => { await tx.update('offices', officeRec.id, { phone: '456' }); }, { stores: ['offices'] });
const updatedOffice = await DB.getById('offices', officeRec.id);
ok(!('username' in updatedOffice) && updatedOffice.phone === '456',
  'callback transaction update has no username');
await DB.transaction([{ op: 'update', store: 'mainCapitalTreasury', id: treasuryRec.id, patch: { note: 'edited' } }]);
const updatedTreasury = await DB.getById('mainCapitalTreasury', treasuryRec.id);
ok(!('username' in updatedTreasury),
  'batch transaction update has no username');
await FinancialService.updateReceipt(sharedReceipt.id, sharedPayload);
const updatedReceipt = await DB.getById('receipts', sharedReceipt.id);
ok(!('username' in updatedReceipt),
  'financial receipt edit has no username');
await DashboardRepository.deleteTransaction(treasuryRec.id);
ok(!(await DashboardRepository.getCapitalTransactions()).some(t => t.id === treasuryRec.id),
  'admin can delete a treasury transaction');

console.log(`\n${failures === 0 ? '✅ ALL WRITE-PATH ASSERTIONS PASSED' : '❌ FAILURES: ' + failures}`);
process.exit(failures === 0 ? 0 : 1);
