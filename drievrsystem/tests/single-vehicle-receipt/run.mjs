import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installIDB } from './idb-shim.mjs';
installIDB();

const { DB } = await import('./database.js');
const { FinancialService } = await import('./financial.js');
const { ClientRepository } = await import('./services/clientRepository.js');
const { DBProvider } = await import('./services/dbProvider.js');
const { Money } = await import('./money.js');
const { calculateWeightTotal, calculateRowNet } = await import('./services/financialCalculator.js');

let failures = 0;
let total = 0;
function ok(cond, label) {
  total++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
}
function mustNot(src, pattern, label) {
  const found = typeof pattern === 'string' ? src.includes(pattern) : pattern.test(src);
  ok(!found, label);
}
function mustHave(src, pattern, label) {
  const found = typeof pattern === 'string' ? src.includes(pattern) : pattern.test(src);
  ok(found, label);
}

const RECEIPTS_SRC = readFileSync('./_src/receipts.js', 'utf8');
const ALL_SRC = readFileSync('./_src/allReceipts.js', 'utf8');
const EXCEL_SRC = readFileSync('./excelService.js', 'utf8');
const FINANCIAL_SRC = readFileSync('./financial.js', 'utf8');

console.log('— GROUP 1: main vehicle field remains present and required —');
mustHave(RECEIPTS_SRC, /<label[^>]*>رقم المركبة<\/label>\s*<div class="relative">\s*<input id="clientInput"/, 'main receipt vehicle field present (clientInput + رقم المركبة label)');
mustHave(RECEIPTS_SRC, 'async function _resolveMainReceiptVehicle()', 'authoritative resolver _resolveMainReceiptVehicle exists');
mustHave(RECEIPTS_SRC, "throw new Error('يجب اختيار العميل أولاً')", 'main resolver requires client selection');
mustHave(RECEIPTS_SRC, "throw new Error('رقم المركبة مطلوب')", 'main resolver requires plate');
mustHave(RECEIPTS_SRC, 'await VehiclesModule.resolveVehicle(headerPlate, headerClientOwner)', 'main resolver resolves plate → vehicle');
mustHave(RECEIPTS_SRC, 'async function collectRawData()', 'collectRawData exists');
mustHave(RECEIPTS_SRC, 'const main = await _resolveMainReceiptVehicle();', 'collectRawData resolves main vehicle directly');
mustHave(RECEIPTS_SRC, 'vehicle_id       : String(main.vehicle.id),', 'collectRawData sets receipt vehicle_id directly from main vehicle (not firstDataRow)');
mustNot(RECEIPTS_SRC, 'firstDataRow?.vehicle_id', 'REMOVED: collectRawData no longer derives vehicle_id from firstDataRow');
mustHave(RECEIPTS_SRC, 'function _assertCriticalSaveInputs', '_assertCriticalSaveInputs exists');
mustHave(RECEIPTS_SRC, "if (!rawData?.vehicle_id) throw new Error('vehicle_id missing", '_assertCriticalSaveInputs requires vehicle_id');

console.log('\n— GROUP 2: no per-row vehicle input or listener remains —');
mustNot(RECEIPTS_SRC, 'receipt-car', 'receipts.js carries ZERO receipt-car selectors (per-row vehicle removed)');
mustNot(RECEIPTS_SRC, 'separator-vehicle-name', 'receipts.js carries ZERO separator-vehicle-name (per-row vehicle grouping removed)');
mustNot(RECEIPTS_SRC, 'receiptClientCarsDL', 'receipts.js carries ZERO receiptClientCarsDL datalist (per-row vehicle suggestions removed)');
mustNot(RECEIPTS_SRC, 'lastCarValue', 'receipts.js carries ZERO lastCarValue (per-row carry-forward removed)');
mustNot(RECEIPTS_SRC, '_syncNextSeparatorVehicle', 'receipts.js carries ZERO _syncNextSeparatorVehicle (per-row sync removed)');
mustNot(RECEIPTS_SRC, '_vehicleAnalysisCache', 'receipts.js carries ZERO _vehicleAnalysisCache (per-row analysis cache removed)');
mustNot(RECEIPTS_SRC, 'refreshVehicleWarnings', 'receipts.js carries ZERO refreshVehicleWarnings (cross-owner warnings removed)');
mustNot(RECEIPTS_SRC, 'groupDataRowsStably', 'receipts.js carries ZERO groupDataRowsStably (vehicle grouping removed)');
mustNot(RECEIPTS_SRC, /if\s*\(false\)/, 'receipts.js carries ZERO if(false) disabled blocks');
mustNot(RECEIPTS_SRC, '_getVehicleAnalysis', 'receipts.js carries ZERO _getVehicleAnalysis');
mustNot(RECEIPTS_SRC, '_onVehicleCrossOwnerWarning', 'receipts.js carries ZERO _onVehicleCrossOwnerWarning');
mustHave(RECEIPTS_SRC, 'async function _resolveMainReceiptVehicle()', 'KEEP: main receipt vehicle resolver exists (authoritative single vehicle)');
mustHave(RECEIPTS_SRC, 'await VehiclesModule.resolveVehicle', 'KEEP: resolveVehicle still used (plate → vehicle → owner)');
mustHave(RECEIPTS_SRC, 'owner_id     : String(finalOwner.id),', 'KEEP: row owner comes from resolved vehicle record');

console.log('\n— GROUP 3: all driver rows use main receipt vehicle —');
await DB.init();
// Setup owners/vehicles/clients
const ownerA = await ClientRepository.saveOwner({ id: uuid(), vehicle_number: 'أ ب ج 1111', name: 'أ ب ج 1111' });
const ownerB = await ClientRepository.saveOwner({ id: uuid(), vehicle_number: 'د هـ و 2222', name: 'د هـ و 2222' });
// Create vehicles via direct save to ensure plate mapping
const { ClientRepository: CR2 } = await import('./services/clientRepository.js');
// Use resolveVehicle to create vehicles as receipts.js does
const { VehiclesModule } = await import('./receipts.js').catch(() => ({ VehiclesModule: null }));
// Instead test via direct financial flow: create receipt via FinancialService with same vehicle for both rows
const vehicle1 = await CR2.saveVehicle({ id: uuid(), plate: 'أ ب ج 1111', owner_id: ownerA.id, owner_name: ownerA.name });
const vehicle2 = await CR2.saveVehicle({ id: uuid(), plate: 'د هـ و 2222', owner_id: ownerB.id, owner_name: ownerB.name });

function uuid() { return crypto.randomUUID(); }
function rowPayload(vehicle, ownerId) {
  return {
    row_id: uuid(), driver_id: null, owner_id: String(ownerId), vehicle_id: String(vehicle.id), vehicle_plate: vehicle.plate,
    driver_price: 20, advance: 10, loading: 'طنطا', destination: 'القاهرة', office: 'Office', net: 100, sarf: 5,
    kartano: 'K-'+Math.random().toString(36).slice(2,6), date: '2026-08-10', driver_name: null, weight: 10, deficit: 0, type: 'قمح', officeAmount: 4, discount: 3, add: 5
  };
}

// Extract receipts.js collector functions for DOM double test
const src = RECEIPTS_SRC;
function fn(name) {
  let start = src.indexOf(`async function ${name}(`);
  if (start < 0) start = src.indexOf(`function ${name}(`);
  if (start < 0) throw Error('fn not found: '+name);
  const b = src.indexOf('{', start);
  let level=0;
  for (let i=b;i<src.length;i++) { if (src[i]==='{') level++; else if (src[i]==='}' && --level===0) return src.slice(start,i+1); }
  throw Error(name);
}
const columnsText = (()=>{ const s=src.indexOf('const COL_DEFS = ['), e=src.indexOf('\n// Snapshot data columns',s); return src.slice(s, src.indexOf(';',e)+1); })();
// Build DOM double harness
const fakeMoney = Money;
const editClient = { id: String(ownerA.id), type:'owner', name: ownerA.name, label: ownerA.name+' ' };
let collectedRows = null;
const tbodyMock = {
  _rows: [],
  get rows(){ return this._rows; },
  set innerHTML(v){ this._rows=[]; },
  appendChild(r){ this._rows.push(r); },
  querySelectorAll(sel){ return sel === '#receiptTableBody tr' ? this._rows : []; }
};
function makeInputs(){
  const map=new Map();
  return {
    setField(cls, val){ map.set(cls, { value: val, dataset:{}, classList:{contains:()=>false}}); },
    querySelector(sel){
      const key=sel.replace(/^\./,'');
      if (map.has(key)) return map.get(key);
      // separator subtotal/notes
      if (sel === '.separator-subtotal') return { textContent: '100' };
      if (sel === '.separator-notes') return { value: 'note' };
      return null;
    },
    querySelectorAll(){return []},
    get id(){return ''},
    set id(v){this._id=v},
    dataset:{},
    classList:{ contains(c){ return c==='vehicle-separator-row' ? this._isSep : false; }, _isSep:false },
    _map:map
  };
}
// Create two data rows with driver names, plus one separator
const row1 = makeInputs(); row1._map.set('receipt-kartano',{value:'K1', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-date',{value:'2026-08-10', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-data',{value:'السائق أحمد', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-weight',{value:'10', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-deficit',{value:'0', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-type',{value:'قمح', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-office',{value:'Office', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-loading',{value:'طنطا', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-taktik',{value:'القاهرة', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-noloon',{value:'20', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-ohda',{value:'10', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-office-amount',{value:'4', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-discount',{value:'3', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-sarf',{value:'5', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-add',{value:'5', dataset:{}, classList:{contains:()=>false}}); row1._map.set('receipt-net',{value:'100', dataset:{}, classList:{contains:()=>false}});
row1.dataset.rowId='row-1'; row1.dataset.paymentStatus='unpaid';

const row2 = makeInputs(); row2._map.set('receipt-kartano',{value:'K2', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-date',{value:'2026-08-10', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-data',{value:'السائق محمد', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-weight',{value:'12', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-deficit',{value:'0', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-type',{value:'قمح', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-office',{value:'Office', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-loading',{value:'طنطا', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-taktik',{value:'القاهرة', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-noloon',{value:'15', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-ohda',{value:'5', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-office-amount',{value:'2', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-discount',{value:'1', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-sarf',{value:'3', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-add',{value:'4', dataset:{}, classList:{contains:()=>false}}); row2._map.set('receipt-net',{value:'90', dataset:{}, classList:{contains:()=>false}});
row2.dataset.rowId='row-2';

const sepRow = { id:'', dataset:{}, classList:{ contains(c){ return c==='vehicle-separator-row'; } }, querySelector(sel){ if(sel==='.separator-subtotal') return {textContent:'100'}; if(sel==='.separator-notes') return {value:'ملاحظة فاصل'}; return null; } };

tbodyMock._rows = [row1, row2, sepRow];
const fakeDoc = {
  getElementById(id){ if(id==='receiptTableBody') return tbodyMock; if(id==='clientInput') return { value: editClient.label, trim(){return this.value;}}; return null; },
  querySelectorAll(sel){ if(sel==='#receiptTableBody tr') return tbodyMock._rows; return []; },
  querySelector(){return null;},
  createElement(){return { dataset:{}, classList:{contains:()=>false}, querySelector(){return null;}, innerHTML:'' };}
};

// Provide required modules for extracted functions
const fakeOwners = [ownerA];
const fakeVehiclesModule = {
  resolveVehicle: async (plate, owner) => {
    // Return vehicle1 for ownerA plate
    if (plate === 'أ ب ج 1111') return vehicle1;
    if (plate === 'د هـ و 2222') return vehicle2;
    return vehicle1;
  }
};
const fakeOwnersModule = {
  getAllOwners: async()=> fakeOwners,
  getOwnerById: async(id)=> fakeOwners.find(o=> String(o.id)===String(id)) || null
};
const fakeDBProvider = { update: async()=>{} };

// Build harness with extracted functions
const harnessSrc = `
  const ROW_TYPES = {DATA:'data', SEPARATOR:'separator'};
  const SEPARATOR_CLASS = 'vehicle-separator-row';
  const _clientsCache = [editClient];
  const normalizeOptionalString = (v)=> v==null ? '' : String(v).trim();
  const normalizeDriverName = (n)=> String(n||'').trim().toLowerCase();
  const _findDriverIndexHit = (idx, txt)=> null;
  const _promptCreateDriverForRow = async (row, txt)=> ({ id: 'driver-'+txt, name: txt });
  ${columnsText}
  ${fn('_selectedClient')}
  ${fn('_field')}
  ${fn('_num')}
  ${fn('_resolveMainReceiptVehicle')}
  ${fn('collectReceiptRows')}
`;
const harness = new Function('document','OwnersModule','VehiclesModule','DBProvider','ClientRepository','calculateWeightTotal','calculateRowNet','editClient','Money', harnessSrc + `\nreturn {collectReceiptRows, _resolveMainReceiptVehicle};`)(fakeDoc, fakeOwnersModule, fakeVehiclesModule, fakeDBProvider, { getDrivers: async()=>[] }, calculateWeightTotal, calculateRowNet, editClient, fakeMoney);

// Test 3: all driver rows use main vehicle
const rows = await harness.collectReceiptRows();
ok(rows.filter(r=>r._type==='data').length===2, 'all driver rows collected (2 data rows + 1 separator)');
ok(rows.filter(r=>r._type==='data').every(r=> String(r.vehicle_id)===String(vehicle1.id)), `all driver rows use main receipt vehicle ID (${vehicle1.id})`);
ok(rows.filter(r=>r._type==='data').every(r=> String(r.owner_id)===String(ownerA.id)), 'all driver rows use main receipt owner ID');
ok(rows.find(r=>r._type==='separator') && rows.find(r=>r._type==='separator').subtotal===100, 'manual separator preserved with subtotal (vehicleName absent)');
ok(rows.find(r=>r._type==='separator') && !('vehicleName' in rows.find(r=>r._type==='separator')), 'separator has NO vehicleName field');
ok(rows.find(r=>r._type==='separator') && rows.find(r=>r._type==='separator').notes==='ملاحظة فاصل', 'separator notes preserved');

console.log('\n— GROUP 4: receipt-level vehicle ID from main, not first row —');
const rawSrcCheck = RECEIPTS_SRC.includes('vehicle_id       : String(main.vehicle.id),') && RECEIPTS_SRC.includes('owner_id         : String(main.owner.id),');
ok(rawSrcCheck, 'collectRawData sets vehicle_id/owner_id directly from resolved main vehicle');
mustNot(RECEIPTS_SRC, 'firstDataRow', 'no firstDataRow dependency remains anywhere in receipts.js');

console.log('\n— GROUP 5: receipt with no driver rows retains vehicle identity —');
 // Simulate empty tbody (no rows) but main vehicle selected
const emptyTbody = { _rows: [], querySelectorAll(sel){ return sel === '#receiptTableBody tr' ? this._rows : []; } };
const emptyDoc = {
  getElementById(id){ if(id==='receiptTableBody') return emptyTbody; if(id==='clientInput') return { value: editClient.label }; if(id==='receiptDate') return {value:'2026-08-10'}; if(id==='companyName') return {value:''}; if(id==='companyPhone') return {value:''}; if(id==='totalAmount') return {textContent:'0'}; return null; },
  querySelectorAll(sel){ if(sel==='#receiptTableBody tr') return emptyTbody._rows; return []; }
};
const harness2Src = `
  const ROW_TYPES = {DATA:'data', SEPARATOR:'separator'};
  const SEPARATOR_CLASS = 'vehicle-separator-row';
  const _clientsCache = [editClient];
  const normalizeOptionalString = (v)=> v==null ? '' : String(v).trim();
  ${fn('_selectedClient')}
  ${fn('_field')}
  ${fn('_num')}
  ${fn('_resolveMainReceiptVehicle')}
  ${fn('collectReceiptRows')}
  ${fn('collectRawData')}
`;
const h2 = new Function('document','OwnersModule','VehiclesModule','DBProvider','ClientRepository','calculateWeightTotal','calculateRowNet','editClient','Money','ReceiptState', harness2Src + `\nreturn {collectRawData, collectReceiptRows};`)(emptyDoc, fakeOwnersModule, fakeVehiclesModule, fakeDBProvider, { getDrivers: async()=>[] }, calculateWeightTotal, calculateRowNet, editClient, Money, {editingReceiptId:null, isEditing:false});
const emptyRaw = await h2.collectRawData();
ok(String(emptyRaw.vehicle_id)===String(vehicle1.id), 'empty receipt (no driver rows) still retains main vehicle_id');
ok(emptyRaw.rows.length===0, 'empty receipt has zero rows');
// validateBeforeSave should reject due to zero rows, not due to missing vehicle
const fakeValidateDoc = emptyDoc;
// Use extracted validateBeforeSave? Instead test _assertCriticalSaveInputs
const assertSrc = RECEIPTS_SRC;
function fn2(name){
  let start = assertSrc.indexOf(`function ${name}(`);
  if (start < 0) start = assertSrc.indexOf(`async function ${name}(`);
  const b = assertSrc.indexOf('{', start);
  let level=0;
  for(let i=b;i<assertSrc.length;i++){ if(assertSrc[i]==='{') level++; else if(assertSrc[i]==='}' && --level===0) return assertSrc.slice(start,i+1); }
  throw Error(name);
}
const assertHarness = new Function('document', fn2('_assertCriticalSaveInputs') + `\nreturn _assertCriticalSaveInputs;`)(emptyDoc);
let assertFailed=false;
try { assertHarness(emptyRaw); } catch(e){ assertFailed = /rows missing/.test(e.message); }
ok(assertFailed, 'empty receipt rejected by _assertCriticalSaveInputs due to rows missing (vehicle_id retained, rows rule applies)');

console.log('\n— GROUP 6: cannot contain different vehicles —');
const mixedPayload = {
  vehicle_id: String(vehicle1.id),
  owner_id: String(ownerA.id),
  client_id: String(ownerA.id),
  rows: [
    { _type:'data', vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id), row_id: uuid() },
    { _type:'data', vehicle_id: String(vehicle2.id), owner_id: String(ownerB.id), row_id: uuid() }
  ]
};
let mixedRejected=false;
try { assertHarness(mixedPayload); } catch(e){ mixedRejected = /inconsistent vehicle_id/.test(e.message); }
ok(mixedRejected, 'mixed-vehicle receipt rejected (different vehicle_id across rows)');
const uniformPayload = {
  vehicle_id: String(vehicle1.id),
  owner_id: String(ownerA.id),
  client_id: String(ownerA.id),
  rows: [
    { _type:'data', vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id), row_id: uuid() },
    { _type:'data', vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id), row_id: uuid() }
  ]
};
let uniformOk=false;
try { assertHarness(uniformPayload); uniformOk=true; } catch(e){ uniformOk=false; }
ok(uniformOk, 'uniform-vehicle receipt accepted (all rows same vehicle_id)');

console.log('\n— GROUP 6b: FinancialService requires receipt-level vehicle_id/owner_id —');
async function rejectsAsync(fn, label) {
  let threw=false;
  try { await fn(); } catch(e){ threw=true; ok(/vehicle_id is required|owner_id is required|must be a non-empty UUID|does not match receipt|must share the same vehicle_id/.test(e.message), label + ` (threw: ${e.message.slice(0,120)})`); }
  if (!threw) ok(false, label + ' — expected rejection but succeeded');
}
// Ensure office exists for FinancialService company-charge lookup (or use null)
await DB.add('offices', { name: 'Office' }).catch(()=>{});
function rowPayloadNoOffice(vehicle, ownerId) {
  const r = rowPayload(vehicle, ownerId);
  r.office = null; // avoid unknown office failure for this financial test
  return r;
}
await rejectsAsync(() => FinancialService.createReceipt({
  receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
  // missing vehicle_id
  owner_id: String(ownerA.id),
  total: 100, rows: [rowPayloadNoOffice(vehicle1, ownerA.id)]
}), 'missing receipt-level vehicle_id rejected');
await rejectsAsync(() => FinancialService.createReceipt({
  receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
  vehicle_id: String(vehicle1.id),
  // missing owner_id
  total: 100, rows: [rowPayloadNoOffice(vehicle1, ownerA.id)]
}), 'missing receipt-level owner_id rejected');
await rejectsAsync(() => FinancialService.createReceipt({
  receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
  vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id),
  total: 100, rows: [{ ...rowPayloadNoOffice(vehicle1, ownerA.id), vehicle_id: '' }]
}), 'blank row vehicle_id rejected');
await rejectsAsync(() => FinancialService.createReceipt({
  receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
  vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id),
  total: 200, rows: [rowPayloadNoOffice(vehicle1, ownerA.id), { ...rowPayloadNoOffice(vehicle2, ownerB.id), vehicle_id: String(vehicle2.id), owner_id: String(ownerB.id) }]
}), 'mismatched vehicle_id across rows rejected (FinancialService)');
await rejectsAsync(() => FinancialService.createReceipt({
  receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
  vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id),
  total: 200, rows: [rowPayloadNoOffice(vehicle1, ownerA.id), { ...rowPayloadNoOffice(vehicle1, ownerA.id), owner_id: String(ownerB.id) }]
}), 'mismatched owner_id across rows rejected (FinancialService)');
let validOk=false;
let validErr='';
try {
  await FinancialService.createReceipt({
    receipt_date: '2026-08-10', client_id: String(ownerA.id), client_type: 'owner', client_name: ownerA.name,
    vehicle_id: String(vehicle1.id), owner_id: String(ownerA.id),
    total: 100, rows: [rowPayloadNoOffice(vehicle1, ownerA.id)]
  });
  validOk=true;
} catch(e){ validOk=false; validErr=e.message; }
ok(validOk, 'valid single-vehicle receipt accepted by FinancialService' + (validErr ? ` (err: ${validErr.slice(0,80)})` : ''));

console.log('\n— GROUP 7: manual separators still work without vehicle names —');
mustNot(RECEIPTS_SRC, 'vehicleName', 'receipts.js carries ZERO vehicleName grouping refs (separators are subtotal/notes only)');
mustHave(RECEIPTS_SRC, 'function _separatorRowInnerHTML(subtotal, notesValue', 'separator helper signature is (subtotal, notesValue) — no vehicleValue');
mustHave(RECEIPTS_SRC, 'function reconcileVehicleSeparators()', 'reconcileVehicleSeparators still exists for manual separator cleanup');
mustNot(RECEIPTS_SRC, 'colspan="7"', 'separator colspan 7 (old vehicle column) removed');
mustHave(RECEIPTS_SRC, 'colspan="16"', 'separator uses colspan 16 (full width, no vehicle column)');

console.log('\n— GROUP 8: Excel export/import and printing do not reintroduce per-row vehicle —');
mustNot(EXCEL_SRC, "{ key: 'car',          header: 'رقم المركبة'", 'excelService _RECEIPT_COLS has NO per-row car column');
mustHave(EXCEL_SRC, "{ header: 'رقم المركبة', getValue: (_row, rec)  => _str(rec.owner_name ?? rec.client_name ?? '') }", 'excelService _ALL_RECEIPTS_COLS vehicle comes from parent record (single vehicle)');
mustNot(EXCEL_SRC, "row.car ?? row.vehicle_plate", 'excelService _ALL_RECEIPTS_COLS has NO row.car duplicate vehicle entry');
const printCols = ALL_SRC.match(/const _RECEIPT_PRINT_COLS[\s\S]*?Object\.freeze\(\[([\s\S]*?)\]\)/);
ok(printCols && !printCols[1].includes("'car'") && !printCols[1].includes('"car"') && !printCols[1].includes("رقم المركبة") || !ALL_SRC.includes("{ key: 'car',          label: 'رقم المركبة'"), 'allReceipts _RECEIPT_PRINT_COLS has NO per-row car column');
mustNot(ALL_SRC, '🔄 رقم المركبة', 'allReceipts print no longer shows per-row vehicle badge (separators are subtotal only)');

console.log('\n— GROUP 9: existing lifecycle invariants preserved —');
mustHave(FINANCIAL_SRC, "row.vehicle_id must be a non-empty UUID", 'FinancialService still validates row.vehicle_id per-row (derived from single main vehicle)');
mustHave(RECEIPTS_SRC, "calculateRowNet", 'receipt total calculation preserved');
mustHave(RECEIPTS_SRC, "calculateTotals", 'calculateTotals preserved');
mustHave(RECEIPTS_SRC, "ReceiptsModule.create", 'receipt creation path preserved');
mustHave(RECEIPTS_SRC, "ReceiptsModule.update", 'receipt update path preserved');

console.log(`\n${failures===0 ? '✅ ALL SINGLE-VEHICLE RECEIPT ASSERTIONS PASSED' : `❌ ${failures} FAILED out of ${total}`}`);
process.exit(failures===0 ? 0 : 1);
