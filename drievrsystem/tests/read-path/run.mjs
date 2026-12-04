// run.mjs — End-to-end read-path verification (Phase 4 — Step 7).
//
// What this proves:
//   1. The REAL frozen read stack (database.js → DBProvider → ReadDataSource →
//      ReceiptReadRepository / ReceiptRepository) serves normalized rows on
//      data written through the REAL frozen write path (FinancialService).
//   2. The migrated consumption expressions from dashboard.js / offices.js are
//      re-executed as VERBATIM EXTRACTED functions (each source-cited, and each
//      bound to the real source by a verbatim marker-line assertion) against
//      those repositories + REAL money.js / financialCalculator.js.
//   3. The REAL modified UI sources are statically asserted to contain no
//      embedded receipt.rows access and the new repository wiring.
//
// dashboard.js / offices.js themselves are not imported (UI modules with
// browser-only dependencies) — they are read as text for the static assertions.
import { installIDB } from './idb-shim.mjs';
installIDB();

import { readFileSync } from 'node:fs';

const { DB } = await import('./database.js');
const { FinancialService } = await import('./financial.js');
const { ReceiptRepository } = await import('./services/receiptRepository.js');
const { ReceiptReadRepository } = await import('./services/receiptReadRepository.js');
const { Money } = await import('./money.js');
const { calculateWeightTotal } = await import('./services/financialCalculator.js');

let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) failures++; };
const uuid = () => crypto.randomUUID();

// ═══ SEED via the REAL frozen write path ═══════════════════════════════════
const officeA = await DB.add('offices', { name: 'شركة أ' });
const officeB = await DB.add('offices', { name: 'شركة ب' });

// Receipt creation resolves each row vehicle and posts its net deposit to
// that authoritative vehicle (receipt_row_vehicle_balance), so every
// fixture vehicle must be a registered vehicle record — identical seeding
// to the proven write-path harness (tests/write-path/run.mjs).
for (const [id, plate] of [['veh-1', '111 أ ب'], ['veh-2', '222 ج د'], ['veh-3', '333 هـ و'], ['veh-9', '999 ز ح']]) {
  await DB.add('vehicles', { id, plate, owner_id: 'owner-1', owner_name: 'مالك اختبار' });
}

const row1 = () => ({ row_id: uuid(), _type: 'data', owner_id: 'owner-1', owner_name: 'مالك اختبار',
  vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
  driver_price: 11, advance: 5, loading: 'طنطا', destination: 'القاهرة',
  office: 'شركة أ', weight: 50, deficit: 0, officeAmount: 0, discount: 0, add: 7, net: 550, sarf: 2 });
const row2 = () => ({ row_id: uuid(), _type: 'data', owner_id: 'owner-1', owner_name: 'مالك اختبار',
  vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
  driver_price: 12, advance: 0, loading: 'طنطا', destination: 'الإسكندرية',
  office: 'شركة ب', weight: 50, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 600, sarf: 0 });
const row3 = () => ({ row_id: uuid(), _type: 'data', owner_id: 'owner-1', owner_name: 'مالك اختبار',
  vehicle_id: 'veh-1', vehicle_plate: '111 أ ب', driver_id: null,
  driver_price: 10, advance: 0, loading: 'طنطا', destination: 'المنصورة',
  office: 'شركة أ', weight: 65, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 650, sarf: 0 });
const rowX = () => ({ row_id: uuid(), _type: 'data', owner_id: 'owner-1', owner_name: 'مالك اختبار',
  vehicle_id: 'veh-9', vehicle_plate: '999 ز ح', driver_id: null,
  driver_price: 20, advance: 0, loading: 'طنطا', destination: 'القاهرة',
  office: 'شركة أ', weight: 5, deficit: 0, officeAmount: 0, discount: 0, add: 0, net: 100, sarf: 0 });

const hdr = (over = {}) => ({
  receipt_date: '2026-07-27',
  client_id: 'owner-1', client_type: 'owner', client_name: 'مالك اختبار',
  vehicle_id: over.rows?.[0]?.vehicle_id || 'veh-1',
  owner_id: over.rows?.[0]?.owner_id || 'owner-1',
  total: 1150,
  ...over });

const R1 = (await FinancialService.createReceipt( hdr({ rows: [row1(), row2()] }))).receipt.id;
// update 2→3 rows (same arithmetic family as the proven write-path harness)
await FinancialService.updateReceipt( R1, hdr({
  total: 1800,
  rows: [row1(), row2(), row3()] }));
const R2 = (await FinancialService.createReceipt( hdr({
  total: 100, rows: [rowX()] }))).receipt.id;
await FinancialService.deleteReceipt( R2);

// ─── GROUP 1: repository semantics over real normalized data ───────────────
console.log('\n— GROUP 1: ReceiptReadRepository semantics (real modules, real data) —');
const liveRows = await ReceiptReadRepository.getReceiptRowsByReceipt(R1);
ok(liveRows.length === 3, `R1 live rows after 2→3 update = 3, NO soft-deleted leak (got ${liveRows.length})`);
ok(liveRows.every(r => typeof r.driver_price === 'number' && typeof r.advance === 'number'
    && typeof r.net === 'number' && typeof r.sarf === 'number' && typeof r.row_id === 'string'
    && r.receipt_id === R1), 'rows carry persisted contract (row_id, receipt_id FK, cents money)');
ok(liveRows.every(r => 'kartano' in r && 'date' in r && 'driver_name' in r && 'type' in r
    && 'weight' in r && 'weight2' in r && 'deficit' in r && 'weightTotal' in r
    && 'officeAmount' in r && 'discount' in r && 'add' in r && 'row_order' in r
    && !('office_amount' in r) && !('noloon' in r) && !('taktik' in r) && !('_type' in r)),
  'contract is structural: user-entered slots persisted (kartano/date/driver_name/type/weight/weight2/deficit/weightTotal/officeAmount/discount/add/row_order); UI-vocabulary aliases (office_amount/noloon/taktik/_type) still never persisted');
ok((await ReceiptReadRepository.getReceiptRowsByReceipt(R2)).length === 0,
  'deleted receipt R2 → 0 live rows (rows soft-deleted with header)');
// Authoritative creation contract behind the read data: every live row
// carries exactly one active vehicle-creation deposit equal to its net.
const creationPerLiveRow = await Promise.all(liveRows.map(async (r) =>
  (await DB.getByIndex('vehicle_ledger', 'by_reference_id', r.row_id))
    .filter(e => e.reference_type === 'receipt_row_vehicle_balance'
      && e.effect === 'receipt_row_vehicle_balance'
      && e.is_reversed === false && e.deleted_at === null
      && e.type === 'deposit' && e.amount === r.net && e.vehicle_id === r.vehicle_id)));
ok(creationPerLiveRow.every(entries => entries.length === 1),
  'creation contract: each live R1 row has exactly one active receipt_row_vehicle_balance deposit equal to its persisted net');

// ─── EXTRACTED VERBATIM: dashboard.js:89-106 (_loadReceiptRowsProjection) ──
async function _loadReceiptRowsProjection(receipts) {
  const projection = new Map();
  await Promise.all((receipts || []).map(async (rec) => {
    const key = String(rec?.id ?? '');
    if (!key) { projection.set(key, []); return; }
    try {
      const rows = await ReceiptReadRepository.getReceiptRowsByReceipt(rec.id);
      projection.set(key, rows || []);
    } catch (err) {
      console.warn('[dashboard] row projection failed for receipt', key, err);
      projection.set(key, []);
    }
  }));
  return projection;
}

// ─── GROUP 2: dashboard.js pipeline (extracted verbatim, real repositories) ─
console.log('\n— GROUP 2: dashboard.js pipeline —');
const allReceipts = await ReceiptRepository.getAll();
const activeReceipts = (allReceipts || []).filter(r => {
  if (!r || r.deleted_at !== null) return false;
  return true; // no date range in this scenario
});
ok(activeReceipts.length === 1 && activeReceipts[0].id === R1,
  `active headers = {R1} only; deleted R2 excluded at DB.getAll (got ${activeReceipts.length})`);
const receiptRowsProjection = await _loadReceiptRowsProjection(activeReceipts);
ok((receiptRowsProjection.get(String(R1)) || []).length === 3, 'projection: R1 → 3 rows');

// EXTRACTED VERBATIM Card 2 loop — dashboard.js (_refreshDashboard)
let totalOfficeCents = 0;
for (const r of activeReceipts) {
  if (r) {
    const rows = receiptRowsProjection.get(String(r.id)) || [];
    for (const row of rows) {
      if (!row) continue; // separators are UI-local — never persisted in receipt_rows
      // officeAmount is persisted in integer cents on each ReceiptRow.
      totalOfficeCents += Number(row.officeAmount) || 0;
    }
  }
}
ok(totalOfficeCents === 0, `Card 2 (إجمالي المكتب) = 0¢ — persisted officeAmount slot read (fixture rows carry officeAmount=0, got ${totalOfficeCents})`);

// ─── GROUP 3: offices.js pipeline (extracted verbatim, real repositories) ───
console.log('\n— GROUP 3: offices.js pipeline —');

// EXTRACTED VERBATIM — offices.js (_persistedRowToOfficeShape)
function _persistedRowToOfficeShape(row) {
  return {
    office : row.office || '',
    loading: row.loading || '',
    taktik : row.destination || '', // destination → الجهة
    // ── persisted user-entered columns (original form) ──
    weight: row.weight ?? '', deficit: row.deficit ?? '',
    type: row.type || '',
    // ── money: persisted cents → decimals ──
    officeAmount: Money.toDecimal(row.officeAmount ?? 0),
    discount: Money.toDecimal(row.discount ?? 0),
    add: Money.toDecimal(row.add ?? 0),
    noloon: Money.toDecimal(row.driver_price ?? 0), // driver_price → نولون
    ohda  : Money.toDecimal(row.advance ?? 0),      // advance     → عهدة
    sarf  : Money.toDecimal(row.sarf ?? 0),
    net   : Money.toDecimal(row.net ?? 0),          // persisted row net
  };
}

// EXTRACTED VERBATIM summary loop — offices.js (getOfficeFinancialSummary)
function _officeSummaryLoop(filteredReceipts, rowsProjection, nameMap, officeList) {
  const summary = new Map();
  for (const office of officeList) {
    summary.set(String(office.id), { office, net: 0, weight: 0 });
  }
  for (const receipt of filteredReceipts) {
    const rows = rowsProjection.get(String(receipt.id)) || [];
    for (const row of rows) {
      if (!row) continue; // separators are UI-local — never persisted in receipt_rows
      const shape = _persistedRowToOfficeShape(row);
      const officeName = shape.office.trim();
      if (!officeName) continue;
      const office = nameMap.get(officeName.toLowerCase());
      if (!office) {
        throw new Error(`[OfficesService] unknown office: ${officeName}`);
      }
      const item = summary.get(String(office.id));
      item.weight += calculateWeightTotal(shape); // _calcWeight alias → real financialCalculator
      item.net += shape.net;                      // persisted authoritative save-time row net
    }
  }
  return summary;
}

const offices = [officeA, officeB];
const nameMap = new Map(offices.map((o) => [String(o.name || '').trim().toLowerCase(), o]));
const sRow = _persistedRowToOfficeShape(liveRows.find(r => r.vehicle_plate === '111 أ ب'));
ok(sRow.office === 'شركة أ' && sRow.loading === 'طنطا' && sRow.taktik === 'القاهرة',
  'shape: office/loading mapped + destination → الجهة vocabulary bridge');
ok(sRow.noloon === 11 && sRow.ohda === 5 && sRow.sarf === 2 && sRow.net === 550,
  `shape money: cents→decimal via REAL Money (نولون=${sRow.noloon}, عهدة=${sRow.ohda}, sarf=${sRow.sarf}, net=${sRow.net})`);
ok(sRow.weight === 50 && sRow.deficit === 0
    && sRow.officeAmount === 0 && sRow.discount === 0 && sRow.add === 7 && sRow.type === '',
  'shape: quantities and adjustments restored from persisted row');
ok(calculateWeightTotal(sRow) === 50, 'calculateWeightTotal(shape) uses persisted quantities');

const summary = _officeSummaryLoop(activeReceipts, receiptRowsProjection, nameMap, offices);
const sumA = summary.get(String(officeA.id)), sumB = summary.get(String(officeB.id));
const expectedNetA = Money.toDecimal(liveRows.filter(r => r.office === 'شركة أ').reduce((s, r) => s + (r.net || 0), 0));
ok(sumA.net === 1200 && sumA.net === expectedNetA,
  `summary: شركة أ net REVIVED from persisted row nets (${sumA.net} = 550+650, cross-checked vs cents sum ${expectedNetA})`);
ok(sumB.net === 600, `summary: شركة ب net = 600 from persisted row net (got ${sumB.net})`);
ok(sumA.weight === 115 && sumB.weight === 50, 'summary: weights use persisted quantities');

// REMOVED-CONTRACT (كارتات Tab Removal — Office Details): the details-page
// «الكارتات» tab + its cards renderer (_getOfficeCards/_renderOfficeCards) are
// permanently deleted from offices.js. The office-cards cluster that used to
// verify them here is gone with the feature; the static census in GROUP 4
// pins the absence. The offices LIST summary (getOfficeFinancialSummary)
// above is a kept, separate surface (verified by the summary asserts).
const headerR1 = await ReceiptRepository.getById(R1); // kept for GROUP 5

// An unknown row company now fails before receipt creation so no company charge
// can be associated with an invented office.
const receiptCountBeforeUnknown = (await ReceiptRepository.getAll()).length;
let threw = null;
try {
  await FinancialService.createReceipt( hdr({ total: 100,
    rows: [{ ...rowX(), office: 'شركة وهمية' }] }));
} catch (e) { threw = e.message; }
ok(/unknown office/.test(threw || '')
  && (await ReceiptRepository.getAll()).length === receiptCountBeforeUnknown,
  `unknown-office receipt creation fails before persistence ("${threw}")`);

// ─── GROUP 4: static assertions on the REAL modified sources ───────────────
console.log('\n— GROUP 4: static source assertions (real dashboard.js / offices.js text) —');
const dashSrc = readFileSync('./dashboard.src.js', 'utf8');
const offSrc = readFileSync('./offices.src.js', 'utf8');
ok(dashSrc.includes("import { ReceiptReadRepository } from './services/receiptReadRepository.js';"),
  'dashboard.js imports ReceiptReadRepository');
ok(!/Array\.isArray\(\s*(receipt|r)\.rows/.test(dashSrc), 'dashboard.js: ZERO executable embedded receipt.rows accessors');
ok(dashSrc.includes('totalOfficeCents += Number(row.officeAmount) || 0;'),
  'extraction-bound: Card 2 marker present verbatim in dashboard.js (persisted officeAmount slot)');
ok(offSrc.includes("import { ReceiptRepository } from './services/receiptRepository.js';")
    && offSrc.includes("import { ReceiptReadRepository } from './services/receiptReadRepository.js';"),
  'offices.js imports ReceiptRepository + ReceiptReadRepository');
ok(!offSrc.includes('OfficeRepository.getReceipts(') && !offSrc.includes('OfficeRepository.getReceiptById('),
  'offices.js: OfficeRepository receipt-store reads eliminated (methods now unused — Step 8 cleanup candidates)');
ok(!/Array\.isArray\(\s*receipt\.rows/.test(offSrc), 'offices.js: ZERO executable embedded receipt.rows accessors');
ok(offSrc.includes('item.net += shape.net;')
    && offSrc.includes('noloon: Money.toDecimal(row.driver_price ?? 0),'),
  'extraction-bound: summary/shape markers present verbatim in offices.js');
ok(!offSrc.includes('_getOfficeCards') && !offSrc.includes('_renderOfficeCards')
   && !offSrc.includes('officeCardsSearch') && !offSrc.includes('data-tab="cards"')
   && !offSrc.includes('_officeCardsSearchQuery') && !offSrc.includes('_officeCardsCache'),
  'REMOVED-CONTRACT (كارتات Tab Removal): offices.js carries ZERO details «الكارتات» tab — button/renderer/search/state all deleted');
ok(!offSrc.includes('receipt_number') && !dashSrc.includes('receipt_number'),
  'census (Receipt Number phase): offices.js / dashboard.js carry ZERO receipt_number references');
ok(dashSrc.includes('الخزنة الرئيسية (رأس المال الخاص)')
    && dashSrc.includes('DashboardRepository')
    && dashSrc.includes("capital:changed"),
  'APPROVED-CONTRACT (Dashboard Capital Treasury): embedded capital section, isolated repository boundary, and capital refresh event are present');
ok(!dashSrc.includes('TreasuryRepository') && !dashSrc.includes('treasury:changed')
   && !dashSrc.includes('treasuryPage') && !offSrc.includes('treasury') && !offSrc.includes('الخزنة'),
  'EXCLUSION-CONTRACT: standalone Treasury page/repository/event remains absent; offices remain Treasury-free');
ok(!dashSrc.includes('dashboard-stat-rose') && !dashSrc.includes('المصروفات والمرتبات'),
  'EXCLUSION-CONTRACT: Dashboard expense/salary card remains removed while the Capital section is restored');
ok(dashSrc.includes('إجمالي المكتب') && dashSrc.includes('dashboard-stat-teal'),
  'KEEP-CONTRACT: dashboard Card 2 «إجمالي المكتب» (receipt officeAmount sum) intact');

// ─── GROUP 5: ledger-header reroute equivalence (offices.js:445 → ReceiptRepository.getById) ──
console.log('\n— GROUP 5: receipt header read-path (ReceiptRepository.getById) —');
ok(!!headerR1 && headerR1.id === R1, 'ReceiptRepository.getById returns live header (same DB.getById chain as before)');
ok(headerR1.receipt_number === undefined,
  'REMOVED-CONTRACT (Receipt Number phase): persisted header carries no receipt_number — internal UUID id is the only identifier');
ok((await ReceiptRepository.getById(R2)) === null, 'getById of soft-deleted receipt → null (semantics preserved)');

console.log(`\n${failures === 0 ? '✅ ALL READ-PATH ASSERTIONS PASSED' : '❌ FAILURES: ' + failures}`);
process.exit(failures === 0 ? 0 : 1);
