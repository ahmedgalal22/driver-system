import express from 'express';
import { getDB, dbGetAll, dbGetById } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { quoteId, quoteTable, validateColumn } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';
import { Money } from '../utils/money.js';
import { DateUtils } from '../utils/dateUtils.js';

const router = express.Router();
router.use(authRequired);

// --- Monetary helpers for consistent EGP ↔ cents contract ---
// API uses EGP decimal, DB uses INTEGER cents.
// Every monetary field listed here must go through Money.parseEgpToCents on write
// and Money.decimalizeRecord (toDecimal) on read. No manual *100 anywhere else.
const RECEIPT_ROW_MONEY_FIELDS = Object.freeze(['driver_price','advance','net','sarf','officeAmount','discount','add']);

function toCentsEgp(value, label){
  // Accepts EGP decimal (1500.50) or integer (100) — rounds to 2dp exactly via Math.round(*100)
  // Example: 1500.555 → 150056, 1500.50 → 150050
  return Money.parseEgpToCents(value, { label, minCents: 0 });
}
function toCentsEgpNullable(value, label){
  if(value===null || value===undefined || (typeof value==='string' && value.trim()==='')) return null;
  return Money.parseEgpToCents(value, { label, minCents: 0, allowNull:true });
}

router.get('/', (req,res)=>{
  const receipts = dbGetAll('receipts');
  let out = receipts.map(r=> Money.decimalizeRecord(r));
  if(req.query.client_id) {
    out = out.filter(r=> String(r.client_id)===String(req.query.client_id));
  }
  res.json(out);
});

router.get('/:id', (req,res)=>{
  const r=dbGetById('receipts', req.params.id);
  if(!r) return res.status(404).json({code:'not_found'});
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
  res.json({receipt: Money.decimalizeRecord(r), rows: rows.map(row=> Money.decimalizeRecord(row))});
});

router.get('/:id/rows', (req,res)=>{
  const db=getDB();
  const rows=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
  res.json(rows.map(row=> Money.decimalizeRecord(row)));
});

// ---- helpers for ledger atomicity (preserve financial.js semantics exactly) ----
function isSeparatorRow(row){
  if(!row) return false;
  if(row._type==='separator'||row.row_type==='separator') return true;
  if(row._type==='data'||row.row_type==='data') return false;
  return row.type==='separator';
}
function normalizeDriverFK(v){ return v==null? null : String(v).trim() || null; }
function _receiptCompanyAmount(row){
  // row.net and row.sarf are already INTEGER cents (converted before DB insert)
  // Do NOT re-convert via Money.toCents — that would double to 15005000.
  const net = row.net ?? 0;
  const sarf = row.sarf ?? 0;
  // row.net/sarf should already be integer cents; validate
  if(!Number.isInteger(net) || !Number.isInteger(sarf)) throw new Error('[receipt] company amount must be integer cents');
  const amount=net+sarf;
  if(!Number.isSafeInteger(net)||!Number.isSafeInteger(sarf)||!Number.isSafeInteger(amount) || Money.toCents(Money.toDecimal(amount))!==amount) throw new Error('[receipt] company amount exceeds safe precision');
  return amount;
}
function getOfficeByName(db, name){
  const t=String(name||'').trim();
  if(!t) return null;
  const rows=db.prepare(`SELECT * FROM ${quoteTable('offices')} WHERE ${quoteId('name')}=? AND ${quoteId('deleted_at')} IS NULL`).all(t);
  // original OfficeRepository.findByName does findByFields with exact name (case sensitive)
  return rows[0]||null;
}
function getVehicleById(db, id){
  if(!id) return null;
  return db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(String(id));
}
function _buildReceiptRowCompanyChargePayload(row, office, receiptDate){
  const amount=_receiptCompanyAmount(row);
  const now=DateUtils.nowLocal();
  return {
    owner_id: String(office.id),
    owner_name: office.name||null,
    client_id: String(office.id),
    client_type: 'office',
    client_name: office.name||null,
    vehicle_id: null,
    vehicle_plate: null,
    type: 'withdraw',
    effect: 'receipt_row_company_charge',
    amount,
    reference_type: 'receipt_row_company_charge',
    reference_id: String(row.row_id),
    date: receiptDate,
    applied_at: now,
    is_reversed: 0,
    reversed_at: null,
    note: `تحميل كارتة على الشركة — الصافي + الصرف (${office.name||''})`,
    maintenance_type: null,
    maintenance_quantity: null,
    batch_id: null,
    settlement_group_id: null,
    created_at: Date.now(),
    updated_at: Date.now(),
    deleted_at: null
  };
}
function _buildReceiptRowVehicleBalancePayload(row, vehicle, receiptDate){
  // row.net is already INTEGER cents
  const netCents = row.net ?? 0;
  if(!Number.isInteger(netCents)) throw new Error('[receipt] vehicle balance amount must be integer cents');
  const now=DateUtils.nowLocal();
  return {
    owner_id: String(vehicle.owner_id||''),
    owner_name: vehicle.owner_name||null,
    client_id: String(vehicle.id),
    client_type: 'vehicle',
    client_name: vehicle.plate||row.vehicle_plate||null,
    vehicle_id: vehicle.id,
    vehicle_plate: vehicle.plate||row.vehicle_plate||null,
    type: 'deposit',
    effect: 'receipt_row_vehicle_balance',
    amount: netCents,
    reference_type: 'receipt_row_vehicle_balance',
    reference_id: String(row.row_id),
    date: receiptDate,
    applied_at: now,
    is_reversed: 0,
    reversed_at: null,
    note: `إضافة كارتة للمركبة — الصافي (مركبة ${vehicle.plate||row.vehicle_plate||''})`,
    maintenance_type: null,
    maintenance_quantity: null,
    batch_id: null,
    settlement_group_id: null,
    created_at: Date.now(),
    updated_at: Date.now(),
    deleted_at: null
  };
}
function _getActiveReceiptRowCompanyCharges(db, rowId){
  const rows=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(String(rowId));
  return rows.filter(e=> e.reference_type==='receipt_row_company_charge' && e.effect==='receipt_row_company_charge');
}
function _getActiveReceiptRowVehicleBalances(db, rowId){
  const rows=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(String(rowId));
  return rows.filter(e=> e.reference_type==='receipt_row_vehicle_balance' && e.effect==='receipt_row_vehicle_balance');
}
function _getReceiptPaymentPair(db, rowId){
  const rows=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(String(rowId));
  const active=rows.filter(e=> String(e.reference_id)===String(rowId));
  const companyLegs=active.filter(e=> e.reference_type==='receipt_row_payment_company' && e.effect==='receipt_row_payment_company');
  const state=companyLegs.length===0? 'none' : companyLegs.length===1? 'complete' : 'duplicate';
  return {state, companyLegs, activePaymentLegs: companyLegs};
}
function _receiptCreationIdentity(row, receiptDate){
  return JSON.stringify({net:Number(row.net)||0, sarf:Number(row.sarf)||0, office:String(row.office||'').trim(), date:receiptDate});
}
function _receiptVehicleBalanceIdentity(row, receiptDate){
  return JSON.stringify({net:Number(row.net)||0, vehicle_id:String(row.vehicle_id||''), date:receiptDate});
}
function _receiptPaymentIdentity(row){
  return JSON.stringify({payment_status: row.payment_status==='paid'? 'paid':'unpaid', net:Number(row.net)||0, sarf:Number(row.sarf)||0, vehicle_id:String(row.vehicle_id||''), office:String(row.office||'').trim()});
}
function _sameLedgerIdSet(entries, expectedIds){
  const actual=(entries||[]).map(e=> String(e.id)).sort();
  const exp=[...expectedIds].sort();
  return actual.length===exp.length && actual.every((id,i)=> id===exp[i]);
}
// loadPrice helpers (minimal)
function displayRoutePlace(v){ return String(v??'').normalize('NFKC').replace(/\s+/g,' ').trim(); }
function canonicalizeRoutePlace(value){
  let place=displayRoutePlace(value);
  if(!place) return '';
  place=place.replace(/[\u0640\u064B-\u065F\u0670]/g,'').replace(/[\u0622\u0623\u0625\u0671]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
  if(place.startsWith('ال')&&place.length>2) place=place.slice(2);
  return place;
}
function canonicalRouteKey(loading,destination){
  const cl=canonicalizeRoutePlace(loading);
  const cd=canonicalizeRoutePlace(destination);
  if(!cl||!cd) return null;
  return `${cl}|${cd}`;
}

// ---- Hamola auto-sync (office master data) — atomic inside receipt transaction ----
function _hamolaKeyForReceiptRow(row){
  const l = String(row.loading || '').trim().toLowerCase();
  const d = String(row.destination || '').trim().toLowerCase();
  const t = String(row.type || '').trim().toLowerCase();
  if(!l || !d) return null;
  return [l,d,t].join('|');
}
function _syncHamolaFromRows(db, rows){
  // Group by office name (master data is per-office)
  const byOffice = new Map();
  for(const row of rows){
    const officeName = String(row.office || '').trim();
    if(!officeName) continue;
    const loading = String(row.loading || '').trim();
    const destination = String(row.destination || '').trim();
    if(!loading || !destination) continue;
    const key = _hamolaKeyForReceiptRow(row);
    if(!key) continue;
    const payload = { loading_place: loading, destination_place: destination, item_type: String(row.type || '').trim() || null };
    if(!byOffice.has(officeName)) byOffice.set(officeName, []);
    byOffice.get(officeName).push({ payload, key });
  }
  for(const [officeName, candidates] of byOffice.entries()){
    const office = getOfficeByName(db, officeName);
    if(!office) continue; // ledger step will error unknown office, but hamola skip if office missing
    let hamolaRows;
    if(office.hamolaRows == null || office.hamolaRows === '') hamolaRows = [];
    else if(Array.isArray(office.hamolaRows)) hamolaRows = office.hamolaRows;
    else if(typeof office.hamolaRows === 'string'){
      const t = office.hamolaRows.trim();
      if(t === '' || t === 'null') hamolaRows = [];
      else {
        try{ hamolaRows = JSON.parse(t); if(!Array.isArray(hamolaRows)) throw new Error('hamolaRows not array'); }catch(e){ throw new Error(`hamolaRows corrupt for office ${officeName}: ${e.message}`); }
      }
    } else hamolaRows = [];
    const existingKeys = new Set(hamolaRows.map(r => [String(r.loading_place||'').trim().toLowerCase(), String(r.destination_place||'').trim().toLowerCase(), String(r.item_type||'').trim().toLowerCase()].join('|')));
    const seenNew = new Set();
    const toAdd = [];
    for(const {payload, key} of candidates){
      if(existingKeys.has(key) || seenNew.has(key)) continue;
      seenNew.add(key);
      toAdd.push(payload);
    }
    if(toAdd.length===0) continue;
    let next = [...hamolaRows];
    for(const p of toAdd){
      next.push({ id: crypto.randomUUID(), loading_place: p.loading_place, destination_place: p.destination_place, item_type: p.item_type });
    }
    const now = Date.now();
    db.prepare(`UPDATE ${quoteTable('offices')} SET ${quoteId('hamolaRows')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(JSON.stringify(next), now, office.id);
  }
}

// ---- POST: atomic receipt + rows + loadPrices + ledger ----
router.post('/', originRequired, csrfRequired, (req,res)=>{
  const data=req.body;
  if(!data || !data.id) return res.status(400).json({code:'validation', message:'id required'});
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    // 1) Validate receipt header minimal
    const receiptDate=data.receipt_date || data.receiptDate;
    if(!receiptDate || isNaN(Date.parse(receiptDate))) throw new Error('receipt_date must be valid ISO date');
    const recPayload={};
    for(const c of ['id','client_id','client_type','client_name','receipt_date','notes','company_name','company_phone']) {
      if(c in data) recPayload[c]=data[c];
      // also support receipt_date alternative key already handled
    }
    // allow client sending receiptDate alias
    if(!recPayload.receipt_date && data.receipt_date) recPayload.receipt_date=data.receipt_date;
    if(!recPayload.receipt_date && data.receiptDate) recPayload.receipt_date=data.receiptDate;
    // company_name / company_phone arrive from the receipt form; store them as sent
    for(const c of ['company_name','company_phone']){
      if(!(c in recPayload)) continue;
      const v = recPayload[c];
      recPayload[c] = (v===null || v===undefined) ? null : (String(v).trim() || null);
    }
    recPayload.id = String(recPayload.id);
    if(recPayload.client_id) recPayload.client_id = String(recPayload.client_id);
    // Convert monetary field total: EGP → cents with 2dp rounding
    if('total' in data){
      recPayload.total = toCentsEgp(data.total, 'total');
    } else {
      // if client omitted total, we will compute from rows after conversion; leave absent for now
    }
    for(const c of Object.keys(recPayload)) validateColumn('receipts', c);
    const cols = Object.keys(recPayload);
    const ph = cols.map(()=>'?').join(',');
    const sql = `INSERT INTO ${quoteTable('receipts')} (${cols.map(c=> quoteId(c)).join(',')}, ${quoteId('created_at')}, ${quoteId('updated_at')}, ${quoteId('deleted_at')}) VALUES (${ph}, ?,?,NULL)`;
    db.prepare(sql).run(...cols.map(c=>recPayload[c]), Date.now(), Date.now());

    // 2) Normalize rows: bridge vocabularies
    const rawRows = data.rows || [];
    const normalizedRows = [];
    for(const raw of rawRows){
      if(isSeparatorRow(raw)) continue;
      let rr={...raw};
      // bridge: noloon->driver_price, ohda->advance, taktik/direction->destination, car->vehicle_plate
      if(rr.driver_price===undefined && rr.noloon!==undefined) rr.driver_price=rr.noloon;
      if(rr.advance===undefined && rr.ohda!==undefined) rr.advance=rr.ohda;
      if(rr.destination===undefined && rr.taktik!==undefined) rr.destination=rr.taktik;
      if(rr.destination===undefined && rr.direction!==undefined) rr.destination=rr.direction;
      if(rr.vehicle_plate===undefined && rr.car!==undefined) rr.vehicle_plate=rr.car;
      if(rr.office===undefined && rr.company!==undefined) rr.office=rr.company;
      // ensure row_id
      rr.receipt_id = String(data.id);
      rr.row_id = String(rr.row_id || rr._rowId || rr._rowId);
      if(!rr.row_id || rr.row_id==='undefined') throw new Error('row_id required');
      rr.driver_id = normalizeDriverFK(rr.driver_id);
      if(!rr.vehicle_id) throw new Error('vehicle_id required');
      rr.vehicle_id = String(rr.vehicle_id);
      rr.vehicle_plate = rr.vehicle_plate || null;
      // --- MONETARY CONVERSION: EGP → cents for every receipt_rows money field ---
      // API contract: client sends EGP decimal (e.g., 1500.50, 1500.555 → 1500.56 → 150056)
      // Server stores INTEGER cents. All conversions happen here exactly once.
      for(const field of RECEIPT_ROW_MONEY_FIELDS){
        if(rr[field]===undefined || rr[field]===null || (typeof rr[field]==='string' && String(rr[field]).trim()==='')){
          // allow missing → 0 cents (DEFAULT 0 in schema)
          rr[field]=0;
        } else {
          try{
            rr[field]=Money.parseEgpToCents(rr[field], { label: field, minCents: 0 });
          }catch(err){
            throw new Error(`${field} ${err.message}`);
          }
        }
      }
      // driver_settlement_price may be null — convert EGP → cents, preserve null semantics
      if(rr.driver_settlement_price!==undefined){
        if(rr.driver_settlement_price===null || (typeof rr.driver_settlement_price==='string' && String(rr.driver_settlement_price).trim()==='')){
          rr.driver_settlement_price=null;
        } else {
          const cents = toCentsEgpNullable(rr.driver_settlement_price, 'driver_settlement_price');
          if(cents!==null && cents < 0) throw new Error(`driver_settlement_price must not be negative`);
          rr.driver_settlement_price = cents;
        }
      } else {
        // if not provided, leave as null (DB default)
        if(rr.driver_settlement_price===undefined) rr.driver_settlement_price=null;
      }
      // preserve other string fields
      rr.loading = rr.loading || null;
      rr.destination = rr.destination || null;
      rr.office = rr.office || null;
      rr.kartano = rr.kartano || null;
      rr.date = rr.date || null;
      rr.driver_name = rr.driver_name || null;
      rr.type = rr.type || null;
      rr.weight = rr.weight ?? null;
      rr.weight2 = rr.weight2 ?? null;
      rr.deficit = rr.deficit ?? null;
      rr.weightTotal = rr.weightTotal ?? null;
      rr.row_order = rr.row_order ?? null;
      if(rr.payment_status==null) rr.payment_status='unpaid';
      rr.created_at=Date.now(); rr.updated_at=Date.now(); rr.deleted_at=null;
      // validate columns
      for(const c of Object.keys(rr)) {
        // allow only known receipt_rows columns; filter unknown to avoid validateColumn error for extra fields like owner_id, owner_name
        if(['owner_id','owner_name','client_id','company_name'].includes(c)) continue;
        try{ validateColumn('receipt_rows', c); }catch{ /* ignore unknown */ }
      }
      normalizedRows.push(rr);
    }
    if(normalizedRows.length===0) throw new Error('at least one data row required');
    // If total was not provided, compute from sum of net cents (authoritative)
    if(!('total' in recPayload)){
      let sumCents=0;
      for(const r of normalizedRows) sumCents+= Number(r.net)||0;
      // Update the already-inserted receipt with computed total
      db.prepare(`UPDATE ${quoteTable('receipts')} SET ${quoteId('total')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(sumCents, Date.now(), data.id);
      recPayload.total = sumCents;
    }
    // insert rows
    for(const rr of normalizedRows){
      const dbRow={};
      // only insert allowed columns
      for(const k of Object.keys(rr)){
        try{ validateColumn('receipt_rows', k); dbRow[k]=rr[k]; }catch{}
      }
      const rc=Object.keys(dbRow);
      const rp=rc.map(()=>'?').join(',');
      const rowSql=`INSERT INTO ${quoteTable('receipt_rows')} (${rc.map(c=> quoteId(c)).join(',')}) VALUES (${rp})`;
      db.prepare(rowSql).run(...rc.map(c=> dbRow[c]));
    }

    // 3) loadPrice discovery
    const candidates=new Map();
    for(const row of normalizedRows){
      const loading=displayRoutePlace(row.loading);
      const destination=displayRoutePlace(row.destination);
      const canonical_route=canonicalRouteKey(loading,destination);
      if(!canonical_route || candidates.has(canonical_route)) continue;
      candidates.set(canonical_route,{id: crypto.randomUUID(), loading, destination, canonical_loading: canonicalizeRoutePlace(loading), canonical_destination: canonicalizeRoutePlace(destination), canonical_route, price:0, created_at:Date.now(), updated_at:Date.now(), deleted_at:null});
    }
    for(const route of candidates.values()){
      const existing=db.prepare(`SELECT 1 FROM ${quoteTable('loadPrices')} WHERE ${quoteId('canonical_route')}=? AND ${quoteId('deleted_at')} IS NULL`).get(route.canonical_route);
      if(existing) continue;
      const cols=Object.keys(route);
      for(const c of cols) validateColumn('loadPrices', c);
      const ph=cols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('loadPrices')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> route[c]));
    }

    // 3b) hamola auto-sync (atomic with receipt) — learn new (loading+destination+type) per office
    _syncHamolaFromRows(db, normalizedRows);

    // 4) ledger creation: company_charge + vehicle_balance per row (authoritative re-read)
    const ledgerReceiptDate=recPayload.receipt_date || receiptDate;
    for(const row of normalizedRows){
      // company charge
      if(String(row.office||'').trim()){
        const office=getOfficeByName(db, row.office);
        if(!office) throw new Error(`unknown office: ${row.office}`);
        const payload=_buildReceiptRowCompanyChargePayload(row, office, ledgerReceiptDate);
        const cols=Object.keys(payload);
        for(const c of cols) validateColumn('vehicle_ledger', c);
        const ph=cols.map(()=>'?').join(',');
        db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
      }
      // vehicle balance
      const vehicle=getVehicleById(db, row.vehicle_id);
      if(!vehicle) throw new Error(`vehicle not found: ${row.vehicle_id}`);
      const vPayload=_buildReceiptRowVehicleBalancePayload(row, vehicle, ledgerReceiptDate);
      const vcols=Object.keys(vPayload);
      for(const c of vcols) validateColumn('vehicle_ledger', c);
      const vph=vcols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${vcols.map(c=> quoteId(c)).join(',')}) VALUES (${vph})`).run(...vcols.map(c=> vPayload[c]));
    }

    db.exec('COMMIT');
    const saved = dbGetById('receipts', data.id);
    const savedRows=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(data.id);
    // Return EGP decimals per contract — convert exactly once
    res.status(201).json({receipt: saved ? Money.decimalizeRecord(saved) : saved, rows: savedRows.map(r=> Money.decimalizeRecord(r))});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    // preserve original error code for validation vs create
    const msg=sanitizeError(e);
    if(/unknown office|vehicle not found/i.test(msg)) return res.status(400).json({code:'validation', message: msg});
    res.status(400).json({code:'create_receipt', message: msg});
  }
});

// ---- Receipt editing: preserve all settlement history ----
const KARTA_REF_TYPE = 'receipt_row';
const KARTA_DRIVER_TYPE = 'driver_karta_payment';
const KARTA_CHARGE_EFFECT = 'karta_settlement_charge';

function hasSettlementHistoryForRow(db, rowId) {
  const rows = db.prepare(
    `SELECT 1 FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_type')}=? AND ${quoteId('reference_id')}=? AND (${quoteId('type')}=? OR ${quoteId('effect')}=?) LIMIT 1`
  ).all(KARTA_REF_TYPE, String(rowId), KARTA_DRIVER_TYPE, KARTA_CHARGE_EFFECT);
  return rows.length > 0;
}

router.put('/:id', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  try{
    db.exec('BEGIN IMMEDIATE');
    const receipt = dbGetById('receipts', req.params.id);
    if(!receipt) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(404).json({code:'not_found'}); }

    const existingRows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
    const incoming = req.body || {};
    const rowsProvided = Array.isArray(incoming.rows);
    let incomingRowsRaw = rowsProvided ? incoming.rows : null;
    const incomingIds = rowsProvided ? new Set(incomingRowsRaw.filter(r=> r && r.row_id).map(r=> String(r.row_id).trim()).filter(Boolean)) : null;
    if (rowsProvided) {
      for (const exRow of existingRows) {
        const rowId = String(exRow.row_id || '').trim();
        if (!rowId) continue;
        if (hasSettlementHistoryForRow(db, rowId)) {
          if (!incomingIds.has(rowId)) {
            try{ db.exec('ROLLBACK'); }catch{};
            return res.status(400).json({code:'settlement_history_exists', message:`row ${rowId} has settlement history and cannot be removed or replaced`, row_id: rowId});
          }
        }
      }
    }

    // header patch (no ledger impact) — convert monetary field total EGP→cents
    const headerPatch = {};
    for (const k of ['client_id','client_type','client_name','receipt_date','notes','company_name','company_phone']) {
      if (k in incoming) headerPatch[k] = incoming[k];
    }
    for (const k of ['company_name','company_phone']) {
      if (!(k in headerPatch)) continue;
      const v = headerPatch[k];
      headerPatch[k] = (v===null || v===undefined) ? null : (String(v).trim() || null);
    }
    if('total' in incoming){
      try{
        headerPatch.total = toCentsEgp(incoming.total, 'total');
      }catch(err){
        try{ db.exec('ROLLBACK'); }catch{};
        return res.status(400).json({code:'validation', message: sanitizeError(err)});
      }
    }
    if (Object.keys(headerPatch).length) {
      for (const c of Object.keys(headerPatch)) validateColumn('receipts', c);
      const sets = Object.keys(headerPatch).map(c=> `${quoteId(c)}=?`).join(', ');
      if (sets) db.prepare(`UPDATE ${quoteTable('receipts')} SET ${sets}, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(...Object.values(headerPatch), Date.now(), req.params.id);
    }

    // If rows not provided, just header update and commit
    if (!rowsProvided) {
      db.exec('COMMIT');
      const updated = dbGetById('receipts', req.params.id);
      const updatedRows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
      return res.json({receipt: updated ? Money.decimalizeRecord(updated) : updated, rows: updatedRows.map(r=> Money.decimalizeRecord(r))});
    }

    // Normalize incoming rows similarly to POST (without ledger yet) — with monetary conversion
    const normalizedIncoming=[];
    for(const raw of incomingRowsRaw){
      if(!raw || !raw.row_id) continue;
      let rr={...raw};
      if(rr.driver_price===undefined && rr.noloon!==undefined) rr.driver_price=rr.noloon;
      if(rr.advance===undefined && rr.ohda!==undefined) rr.advance=rr.ohda;
      if(rr.destination===undefined && rr.taktik!==undefined) rr.destination=rr.taktik;
      rr.receipt_id=String(req.params.id);
      rr.row_id=String(rr.row_id).trim();
      rr.driver_id=normalizeDriverFK(rr.driver_id);
      if(rr.vehicle_id) rr.vehicle_id=String(rr.vehicle_id);
      rr.vehicle_plate=rr.vehicle_plate||rr.car||null;
      // Monetary fields: EGP → cents
      for(const field of RECEIPT_ROW_MONEY_FIELDS){
        if(rr[field]===undefined) continue; // leave undefined → not in allowed patch (keeps existing)
        if(rr[field]===null || (typeof rr[field]==='string' && String(rr[field]).trim()==='')){
          rr[field]=0;
        } else {
          try{ rr[field]=Money.parseEgpToCents(rr[field], { label: field, minCents: 0 }); }catch(err){ throw new Error(`${field} ${err.message}`); }
        }
      }
      // Convert driver_settlement_price decimal to cents (preserve financial semantics)
      if(rr.driver_settlement_price!==undefined){
        if(rr.driver_settlement_price===null || String(rr.driver_settlement_price).trim()==='') rr.driver_settlement_price=null;
        else {
          try{
            const cents = Money.parseEgpToCents(rr.driver_settlement_price, { label: 'driver_settlement_price', minCents: 0 });
            rr.driver_settlement_price = cents;
          }catch(err){ throw new Error(`driver_settlement_price ${err.message}`); }
        }
      }
      rr.updated_at=Date.now();
      normalizedIncoming.push(rr);
    }
    const existingIds=new Set(existingRows.map(r=> String(r.row_id)));
    const incomingMap=new Map(normalizedIncoming.map(r=> [String(r.row_id), r]));
    // Validation: single-vehicle invariant if header vehicle_id present? skip strict
    // Determine ledger-affected rows
    // We need authoritative receipt_date for identity: use incoming receipt_date if provided else existing receipt_date
    const newReceiptDate = headerPatch.receipt_date || receipt.receipt_date;
    const oldReceiptDate = receipt.receipt_date;

    // Collect expected ledger id sets for verification inside tx
    const expectedCreationIds=new Map();
    const expectedVehicleIds=new Map();
    const creationReverseOps=[];
    const vehicleReverseOps=[];
    const creationAddRows=[];
    const vehicleAddRows=[];
    const vehicleChangedPairs=[]; // {oldRow,nextRow}
    const vehicleNewRows=[];

    // For each old row, determine if company charge or vehicle balance needs change
    for(const oldRow of existingRows){
      const rowKey=String(oldRow.row_id);
      const nextRow=incomingMap.get(rowKey) || null;
      const creationChanged = !nextRow || _receiptCreationIdentity(oldRow, oldReceiptDate)!==_receiptCreationIdentity(nextRow||{}, newReceiptDate);
      const vehicleChanged = !nextRow || _receiptVehicleBalanceIdentity(oldRow, oldReceiptDate)!==_receiptVehicleBalanceIdentity(nextRow||{}, newReceiptDate);
      if(creationChanged){
        const active=_getActiveReceiptRowCompanyCharges(db, rowKey);
        expectedCreationIds.set(rowKey, active.map(e=> String(e.id)).sort());
        if(active.length>0){
          for(const e of active) creationReverseOps.push(e);
        }
        if(nextRow) creationAddRows.push(nextRow);
      }
      if(vehicleChanged){
        vehicleChangedPairs.push({oldRow,nextRow});
      }
    }
    for(const nr of normalizedIncoming){
      if(!existingIds.has(String(nr.row_id))){
        creationAddRows.push(nr);
        vehicleNewRows.push(nr);
        // also vehicle balance new
      }
    }
    // Also need to handle payment lifecycle? For 3.5a we handle payment status changes as well to preserve invariants
    // Payment handling: similar to financial.js updateReceipt payment branch
    const expectedPaymentIds=new Map();
    const paymentReverseOps=[];
    const paymentAddCandidates=[];
    for(const oldRow of existingRows){
      const rowKey=String(oldRow.row_id);
      const nextRow=incomingMap.get(rowKey)||null;
      const paymentChanged = !nextRow || _receiptPaymentIdentity(oldRow)!==_receiptPaymentIdentity(nextRow||{});
      if(paymentChanged){
        const pair=_getReceiptPaymentPair(db, rowKey);
        expectedPaymentIds.set(rowKey, pair.companyLegs.map(e=> String(e.id)).sort());
        const oldPaid=oldRow.payment_status==='paid';
        if(oldPaid){
          // must be complete
          if(pair.state!=='complete') throw new Error(`receipt row ${rowKey} has ${pair.state} active company payment effects; expected one`);
          for(const e of pair.companyLegs) paymentReverseOps.push(e);
        } else {
          if(pair.state!=='none') throw new Error(`receipt row ${rowKey} has ${pair.state} active company payment effects; expected none`);
        }
        if(nextRow && nextRow.payment_status==='paid'){
          paymentAddCandidates.push({row: nextRow, oldPaid});
        }
      }
    }

    // Pre-tx validation: assert no active karta settlement
    for(const row of existingRows){
      const rowId=String(row.row_id);
      const entries=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(rowId);
      const isKarta=entries.some(e=> (e.type==='driver_karta_payment' && e.reference_type==='receipt_row') || (e.effect==='karta_settlement_charge'));
      if(isKarta) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(400).json({code:'karta_active', message:`receipt row ${rowId} has active Karta settlement; reverse first`}); }
    }

    // Inside transaction re-read validation (already in BEGIN IMMEDIATE, so re-read same db but need to verify not changed externally? For now we already hold lock)
    // Verify expected ids still match (stale check)
    for(const [rowId, expIds] of expectedCreationIds){
      const active=_getActiveReceiptRowCompanyCharges(db, rowId);
      if(!_sameLedgerIdSet(active, expIds)){ try{ db.exec('ROLLBACK'); }catch{}; return res.status(409).json({code:'ledger_stale', message:'company creation effects changed before mutation'}); }
    }
    for(const [rowId, expIds] of expectedPaymentIds){
      const pair=_getReceiptPaymentPair(db, rowId);
      if(!_sameLedgerIdSet(pair.companyLegs, expIds)){ try{ db.exec('ROLLBACK'); }catch{}; return res.status(409).json({code:'ledger_stale', message:'payment effects changed before mutation'}); }
    }

    // Perform row inserts/updates/deletes
    const existingIdsSet=new Set(existingRows.map(r=> String(r.row_id)));
    for(const row of normalizedIncoming){
      const rowId=String(row.row_id);
      const toUpdate={...row};
      delete toUpdate._type; delete toUpdate._rowId;
      toUpdate.receipt_id=String(req.params.id);
      toUpdate.updated_at=Date.now();
      const allowed={};
      for(const k of Object.keys(toUpdate)){
        try{ validateColumn('receipt_rows', k); allowed[k]=toUpdate[k]; }catch{}
      }
      if(existingIdsSet.has(rowId)){
        const setStr=Object.keys(allowed).map(c=> `${quoteId(c)}=?`).join(', ');
        if(setStr) db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${setStr} WHERE ${quoteId('row_id')}=?`).run(...Object.values(allowed), rowId);
      } else {
        if(!allowed.receipt_id) allowed.receipt_id=String(req.params.id);
        if(allowed.payment_status==null) allowed.payment_status='unpaid';
        if(!allowed.created_at) allowed.created_at=Date.now();
        if(!allowed.updated_at) allowed.updated_at=Date.now();
        allowed.deleted_at=null;
        for(const c of Object.keys(allowed)) validateColumn('receipt_rows', c);
        const cols=Object.keys(allowed);
        const ph=cols.map(()=>'?').join(',');
        db.prepare(`INSERT INTO ${quoteTable('receipt_rows')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> allowed[c]));
      }
    }
    for(const exRow of existingRows){
      const rowId=String(exRow.row_id);
      if(!incomingMap.has(rowId)){
        if(hasSettlementHistoryForRow(db, rowId)){ try{ db.exec('ROLLBACK'); }catch{}; return res.status(400).json({code:'settlement_history_exists', row_id: rowId}); }
        db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('row_id')}=?`).run(Date.now(), Date.now(), rowId);
      }
    }

    // Ledger reversals
    const nowIso=new Date().toISOString();
    const nowMs=Date.now();
    for(const e of creationReverseOps){
      const resUpd=db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).run(nowIso, nowMs, e.id);
      if(resUpd.changes!==1) throw new Error('company charge reversal affected '+resUpd.changes);
    }
    for(const e of paymentReverseOps){
      const resUpd=db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).run(nowIso, nowMs, e.id);
      if(resUpd.changes!==1) throw new Error('payment reversal affected '+resUpd.changes);
    }
    // vehicle balance reversals: need exactly 1 active per oldRow
    for(const {oldRow} of vehicleChangedPairs){
      const active=_getActiveReceiptRowVehicleBalances(db, String(oldRow.row_id));
      if(active.length!==1) throw new Error(`receipt row ${oldRow.row_id} has ${active.length} active vehicle creation effects; reconcile legacy`);
      for(const e of active){
        const r=db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).run(nowIso, nowMs, e.id);
        if(r.changes!==1) throw new Error('vehicle balance reversal affected '+r.changes);
      }
    }

    // Ledger adds: company charges for creationAddRows
    for(const row of creationAddRows){
      // need to ensure row still exists after update? Use incomingMap row
      const fullRow=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(String(row.row_id));
      const srcRow=fullRow||row;
      // company charge: only if office present
      if(String(srcRow.office||'').trim()){
        const office=getOfficeByName(db, srcRow.office);
        if(!office) throw new Error(`unknown office: ${srcRow.office}`);
        const payload=_buildReceiptRowCompanyChargePayload(srcRow, office, newReceiptDate);
        const cols=Object.keys(payload);
        for(const c of cols) validateColumn('vehicle_ledger', c);
        const ph=cols.map(()=>'?').join(',');
        db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
      }
    }
    // vehicle balance adds
    const allVehicleAdds=[...vehicleChangedPairs.filter(p=> p.nextRow).map(p=> p.nextRow), ...vehicleNewRows];
    for(const row of allVehicleAdds){
      const fullRow=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(String(row.row_id));
      const srcRow=fullRow||row;
      const vehicle=getVehicleById(db, srcRow.vehicle_id);
      if(!vehicle) throw new Error(`vehicle not found: ${srcRow.vehicle_id}`);
      const payload=_buildReceiptRowVehicleBalancePayload(srcRow, vehicle, newReceiptDate);
      const cols=Object.keys(payload);
      for(const c of cols) validateColumn('vehicle_ledger', c);
      const ph=cols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    }
    // payment adds
    for(const {row, oldPaid} of paymentAddCandidates){
      const fullRow=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(String(row.row_id));
      const srcRow=fullRow||row;
      const office=getOfficeByName(db, srcRow.office);
      if(!office) throw new Error(`unknown office for payment: ${srcRow.office}`);
      let paymentDate;
      if(oldPaid){
        // preserve original date: query already reversed? Need to fetch from reversed entry's date prior to reversal - but we already reversed, so fetch from paymentReverseOps? Instead fetch before reversal: we had pair. Simplify: use existing payment leg date stored in paymentReverseOps[0].date
        const orig=paymentReverseOps.find(e=> String(e.reference_id)===String(row.row_id));
        if(orig && orig.date){ paymentDate=orig.date; }else{ try{ paymentDate=DateUtils.cairoTodayStrict(); }catch(e){ console.error('[receipt update] cairoTodayStrict failed', e.message); try{ db.exec('ROLLBACK'); }catch{} return res.status(503).json({code:'timezone_unavailable', message:'خدمة تحديد تاريخ القاهرة غير متاحة'}); } }
      } else {
        try{ paymentDate=DateUtils.cairoTodayStrict(); }catch(e){
          console.error('[receipt update] cairoTodayStrict failed', e.message);
          try{ db.exec('ROLLBACK'); }catch{};
          return res.status(503).json({code:'timezone_unavailable', message:'خدمة تحديد تاريخ القاهرة غير متاحة'});
        }
      }
      // build company payment leg (similar to receiptCompany but deposit, effect payment_company)
      const amount=_receiptCompanyAmount(srcRow);
      const now=DateUtils.nowLocal();
      const payload={
        owner_id: String(office.id),
        owner_name: office.name||null,
        client_id: String(office.id),
        client_type: 'office',
        client_name: office.name||null,
        vehicle_id: null,
        vehicle_plate: srcRow.vehicle_plate||null,
        type: 'deposit',
        effect: 'receipt_row_payment_company',
        amount,
        reference_type: 'receipt_row_payment_company',
        reference_id: String(srcRow.row_id),
        date: paymentDate,
        applied_at: now,
        is_reversed: 0,
        reversed_at: null,
        note: `صرف كارتة — الصافي + الصرف (${office.name||''})`,
        maintenance_type: null,
        maintenance_quantity: null,
        batch_id: null,
        settlement_group_id: null,
        created_at: Date.now(),
        updated_at: Date.now(),
        deleted_at: null
      };
      for(const c of Object.keys(payload)) validateColumn('vehicle_ledger', c);
      const cols=Object.keys(payload);
      const ph=cols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    }

    // loadPrice discovery for new rows
    const allRowsForLoadPrice=normalizedIncoming.length? normalizedIncoming : existingRows;
    const candidates=new Map();
    for(const r of allRowsForLoadPrice){
      const loading=displayRoutePlace(r.loading);
      const destination=displayRoutePlace(r.destination);
      const canonical_route=canonicalRouteKey(loading,destination);
      if(!canonical_route||candidates.has(canonical_route)) continue;
      candidates.set(canonical_route,{id: crypto.randomUUID(), loading, destination, canonical_loading: canonicalizeRoutePlace(loading), canonical_destination: canonicalizeRoutePlace(destination), canonical_route, price:0, created_at:Date.now(), updated_at:Date.now(), deleted_at:null});
    }
    for(const route of candidates.values()){
      const exists=db.prepare(`SELECT 1 FROM ${quoteTable('loadPrices')} WHERE ${quoteId('canonical_route')}=? AND ${quoteId('deleted_at')} IS NULL`).get(route.canonical_route);
      if(exists) continue;
      for(const c of Object.keys(route)) validateColumn('loadPrices', c);
      const cols=Object.keys(route);
      const ph=cols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('loadPrices')} (${cols.map(c=> quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> route[c]));
    }

    // hamola auto-sync for updated/new rows (atomic with receipt edit)
    if (normalizedIncoming.length) {
      _syncHamolaFromRows(db, normalizedIncoming);
    }

    db.exec('COMMIT');
    const updated = dbGetById('receipts', req.params.id);
    const updatedRows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
    res.json({receipt: updated ? Money.decimalizeRecord(updated) : updated, rows: updatedRows.map(r=> Money.decimalizeRecord(r))});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    res.status(400).json({code:'update_receipt', message: sanitizeError(e)});
  }
});

// ---- Receipt deletion: two-step warning + confirmation with settlement-only reversal ----
function buildAuthoritativeSnapshot(db, rowIds, activeRows = null) {
  if (!rowIds.length) return [];
  const placeholders = rowIds.map(()=>'?').join(',');
  const activeLegs = db.prepare(
    `SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_type')}=? AND ${quoteId('reference_id')} IN (${placeholders}) AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('settlement_group_id')} IS NOT NULL AND (${quoteId('type')}=? OR ${quoteId('effect')}=?)`
  ).all(KARTA_REF_TYPE, ...rowIds, KARTA_DRIVER_TYPE, KARTA_CHARGE_EFFECT);

  const byGroup = new Map();
  for (const leg of activeLegs) {
    const gid = String(leg.settlement_group_id || '').trim();
    if (!gid) continue;
    if (!byGroup.has(gid)) byGroup.set(gid, []);
    byGroup.get(gid).push(leg);
  }

  const rowById = new Map();
  if (activeRows) {
    for (const r of activeRows) rowById.set(String(r.row_id), r);
  }

  const snapshot = [];
  const allGroupIds = [...byGroup.keys()];
  for (const gid of allGroupIds) {
    const legs = byGroup.get(gid);
    const driverLegs = legs.filter(l=> l.type===KARTA_DRIVER_TYPE);
    const vehicleLegs = legs.filter(l=> l.effect===KARTA_CHARGE_EFFECT && l.type==='withdraw');
    if (driverLegs.length!==1 || vehicleLegs.length!==1 || legs.length!==2) {
      const err = new Error(`settlement_pair_inconsistent group ${gid} has ${legs.length} legs expected 2`);
      err.code='settlement_pair_inconsistent'; err.groupId=gid; err.details={driverLegs:driverLegs.length, vehicleLegs:vehicleLegs.length};
      throw err;
    }
    const d = driverLegs[0]; const v = vehicleLegs[0];
    if (String(d.reference_id)!==String(v.reference_id)) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} mismatched reference_id`); err.code='settlement_pair_inconsistent'; err.groupId=gid; throw err;
    }
    const rowId = String(d.reference_id);
    if (!rowIds.includes(rowId)) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} row not in receipt`); err.code='settlement_pair_inconsistent'; throw err;
    }
    if (String(d.settlement_group_id)!==gid || String(v.settlement_group_id)!==gid) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} groupId mismatch`); err.code='settlement_pair_inconsistent'; throw err;
    }
    if (d.reference_type!==KARTA_REF_TYPE || v.reference_type!==KARTA_REF_TYPE) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} wrong reference_type`); err.code='settlement_pair_inconsistent'; throw err;
    }
    if (d.type!==KARTA_DRIVER_TYPE || v.type!=='withdraw' || v.effect!==KARTA_CHARGE_EFFECT) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} wrong type/effect`); err.code='settlement_pair_inconsistent'; throw err;
    }
    const driverAmount = Number(d.amount); const vehicleAmount = Number(v.amount);
    if (!Number.isFinite(driverAmount) || !Number.isFinite(vehicleAmount) || driverAmount>=0 || vehicleAmount<=0 || Math.abs(driverAmount)!==vehicleAmount) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} amount mismatch`); err.code='settlement_pair_inconsistent'; throw err;
    }
    if (!d.vehicle_id || !v.vehicle_id || String(d.vehicle_id)!==String(v.vehicle_id)) {
      const err=new Error(`settlement_pair_inconsistent group ${gid} vehicle_id mismatch`); err.code='settlement_pair_inconsistent'; throw err;
    }
    if (rowById.size) {
      const row = rowById.get(rowId);
      if (!row) {
        const err=new Error(`settlement_pair_inconsistent group ${gid} row not found`); err.code='settlement_pair_inconsistent'; throw err;
      }
      const expectedDriver = String(row.driver_id || '').trim();
      const expectedVehicle = String(row.vehicle_id || '').trim();
      const legDriver = String(d.owner_id || d.client_id || '').trim();
      const legVehicle = String(v.vehicle_id || '').trim();
      if (expectedDriver && legDriver && expectedDriver !== legDriver) {
        const err=new Error(`settlement_pair_inconsistent group ${gid} driver_id mismatch expected ${expectedDriver} got ${legDriver}`); err.code='settlement_pair_inconsistent'; throw err;
      }
      if (expectedVehicle && legVehicle && expectedVehicle !== legVehicle) {
        const err=new Error(`settlement_pair_inconsistent group ${gid} vehicle_id expected ${expectedVehicle} got ${legVehicle}`); err.code='settlement_pair_inconsistent'; throw err;
      }
    }
    const legIds = [d.id, v.id].sort((a,b)=> a-b);
    snapshot.push({
      row_id: rowId,
      settlement_group_id: gid,
      vehicle_id: String(v.vehicle_id),
      legIds,
      amount: Math.abs(driverAmount),
      driver_id: String(d.owner_id || d.client_id || ''),
    });
  }

  const nullGroupLegs = db.prepare(
    `SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_type')}=? AND ${quoteId('reference_id')} IN (${placeholders}) AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('settlement_group_id')} IS NULL AND (${quoteId('type')}=? OR ${quoteId('effect')}=?)`
  ).all(KARTA_REF_TYPE, ...rowIds, KARTA_DRIVER_TYPE, KARTA_CHARGE_EFFECT);
  if (nullGroupLegs.length) {
    const err=new Error(`settlement_pair_inconsistent missing settlement_group_id`); err.code='settlement_pair_inconsistent'; err.details=nullGroupLegs.slice(0,2); throw err;
  }

  snapshot.sort((a,b)=> String(a.settlement_group_id).localeCompare(String(b.settlement_group_id)));
  const seen = new Set(snapshot.map(s=> s.settlement_group_id));
  if (seen.size !== snapshot.length) {
    const err=new Error('duplicate settlement_group_id in snapshot'); err.code='settlement_pair_inconsistent'; throw err;
  }
  return snapshot;
}

function snapshotsEqual(a,b) {
  if (a.length !== b.length) return false;
  for (let i=0;i<a.length;i++) {
    const x=a[i], y=b[i];
    if (String(x.row_id)!==String(y.row_id)) return false;
    if (String(x.settlement_group_id)!==String(y.settlement_group_id)) return false;
    if (String(x.vehicle_id)!==String(y.vehicle_id)) return false;
    if (Number(x.amount)!==Number(y.amount)) return false;
    if (String(x.driver_id)!==String(y.driver_id)) return false;
    const lx=[...x.legIds].sort((p,q)=>p-q); const ly=[...y.legIds].sort((p,q)=>p-q);
    if (lx.length!==ly.length) return false;
    for (let j=0;j<lx.length;j++) if (Number(lx[j])!==Number(ly[j])) return false;
  }
  return true;
}

router.delete('/:id', originRequired, csrfRequired, (req,res)=>{
  const db=getDB();
  const isConfirmed = req.body && req.body.confirmSettlementReversal === true && Array.isArray(req.body.confirmed_snapshot);
  try{
    db.exec('BEGIN IMMEDIATE');
    const receipt = dbGetById('receipts', req.params.id);
    if(!receipt) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(404).json({code:'not_found'}); }

    const activeRows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(req.params.id);
    const rowIds = activeRows.map(r=> String(r.row_id));

    for (const row of activeRows) {
      if (String(row.payment_status)==='paid') {
        const paymentLegs = db.prepare(`SELECT 1 FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_type')}=? AND ${quoteId('reference_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('effect')}=? LIMIT 1`).all('receipt_row_payment_company', String(row.row_id), 'receipt_row_payment_company');
        if (paymentLegs.length) {
          try{ db.exec('ROLLBACK'); }catch{};
          return res.status(400).json({code:'payment_active', message:'row has active company payment; change to unpaid first', row_id: String(row.row_id)});
        }
      }
    }

    let authoritativeSnapshot;
    try{
      authoritativeSnapshot = buildAuthoritativeSnapshot(db, rowIds, activeRows);
    }catch(e){
      if (e.code==='settlement_pair_inconsistent') {
        try{ db.exec('ROLLBACK'); }catch{};
        return res.status(409).json({code:'settlement_pair_inconsistent', message: sanitizeError(e), groupId: e.groupId, details: e.details});
      }
      throw e;
    }

    if (!isConfirmed) {
      if (authoritativeSnapshot.length>0) {
        try{ db.exec('ROLLBACK'); }catch{};
        return res.status(409).json({code:'settlement_active', message:'Receipt has active Karta settlements. Confirm reversal to delete.', receipt_id: String(req.params.id), affected: authoritativeSnapshot});
      }
    } else {
      const confirmed = req.body.confirmed_snapshot;
      const normalizedConfirmed = (confirmed || []).map(e=> ({
        row_id: String(e.row_id||'').trim(),
        settlement_group_id: String(e.settlement_group_id||'').trim(),
        vehicle_id: String(e.vehicle_id||'').trim(),
        legIds: Array.isArray(e.legIds) ? [...e.legIds].map(n=> Number(n)).sort((a,b)=>a-b) : [],
        amount: Number(e.amount),
        driver_id: String(e.driver_id||'').trim(),
      })).filter(e=> e.settlement_group_id && e.row_id).sort((a,b)=> String(a.settlement_group_id).localeCompare(String(b.settlement_group_id)));

      if (!snapshotsEqual(authoritativeSnapshot, normalizedConfirmed)) {
        try{ db.exec('ROLLBACK'); }catch{};
        return res.status(409).json({code:'settlement_state_changed', message:'Settlement state changed since warning. New warning issued.', current_affected: authoritativeSnapshot});
      }
    }

    // ---- Phase 3.5a corrective: exact ledger-count validation (authoritative office-presence) ----
    // Must run before any settlement/company/vehicle reversal so a mismatch rolls back everything.
    // Company-charge: 1 if row.office truthy trimmed else 0. Vehicle-balance: exactly 1 per row.
    // Uses same String(row.office||'').trim() semantics as POST/PUT creation.
    for (const row of activeRows) {
      const rowId = String(row.row_id);
      const expectedCompany = String(row.office || '').trim() ? 1 : 0;
      const cc = _getActiveReceiptRowCompanyCharges(db, rowId);
      if (cc.length !== expectedCompany) {
        try{ db.exec('ROLLBACK'); }catch{};
        const msg = `[FinancialService:deleteReceipt] خطأ محاسبي: الكارتة ${rowId} تحتوي على ${cc.length} من قيود إنشاء الشركة النشطة، بينما المتوقع ${expectedCompany}. لم يتم الحذف؛ راجع القيود المحاسبية أولاً.`;
        return res.status(409).json({code:'inconsistent_ledger', message: sanitizeError(new Error(msg)), row_id: rowId, expected: expectedCompany, actual: cc.length, ledger: 'company_charge'});
      }
      const vb = _getActiveReceiptRowVehicleBalances(db, rowId);
      if (vb.length !== 1) {
        try{ db.exec('ROLLBACK'); }catch{};
        const msg2 = `[FinancialService:deleteReceipt] خطأ محاسبي: يجب أن تحتوي الكارتة ${rowId} على حركة واحدة نشطة فقط لإضافة صافي الكارتة للمركبة، ولكن وُجد ${vb.length}. لم يتم إجراء أي تغيير؛ راجع القيود المحاسبية أولاً.`;
        return res.status(409).json({code:'inconsistent_ledger', message: sanitizeError(new Error(msg2)), row_id: rowId, expected: 1, actual: vb.length, ledger: 'vehicle_balance'});
      }
    }

    if (authoritativeSnapshot.length>0 && isConfirmed) {
      for (const group of authoritativeSnapshot) {
        const legs = db.prepare(
          `SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('settlement_group_id')}=? AND ${quoteId('reference_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`
        ).all(String(group.settlement_group_id), String(group.row_id));
        const driverLeg = legs.find(l=> l.type===KARTA_DRIVER_TYPE && l.reference_type===KARTA_REF_TYPE);
        const vehicleLeg = legs.find(l=> l.effect===KARTA_CHARGE_EFFECT && l.type==='withdraw' && l.reference_type===KARTA_REF_TYPE);
        if (!driverLeg || !vehicleLeg) {
          try{ db.exec('ROLLBACK'); }catch{};
          return res.status(409).json({code:'settlement_pair_inconsistent', message:'group legs missing during reversal'});
        }
        const expectedIds = [...group.legIds].sort((a,b)=>a-b);
        const actualIds = [driverLeg.id, vehicleLeg.id].sort((a,b)=>a-b);
        if (expectedIds[0]!==actualIds[0] || expectedIds[1]!==actualIds[1]) {
          try{ db.exec('ROLLBACK'); }catch{};
          return res.status(409).json({code:'settlement_state_changed', message:'legIds changed', current_affected: buildAuthoritativeSnapshot(db, rowIds, activeRows)});
        }
        const nowIso = new Date().toISOString(); const now = Date.now();
        const updDriver = db.prepare(
          `UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('settlement_group_id')}=? AND ${quoteId('type')}=? AND ${quoteId('reference_type')}=? AND ${quoteId('reference_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`
        ).run(nowIso, now, driverLeg.id, String(group.settlement_group_id), KARTA_DRIVER_TYPE, KARTA_REF_TYPE, String(group.row_id));
        if (updDriver.changes!==1) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(500).json({code:'settlement_reversal_failed', message:'driver leg reversal affected '+updDriver.changes}); }

        const updVehicle = db.prepare(
          `UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('settlement_group_id')}=? AND ${quoteId('type')}=? AND ${quoteId('effect')}=? AND ${quoteId('reference_type')}=? AND ${quoteId('reference_id')}=? AND ${quoteId('vehicle_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`
        ).run(nowIso, now, vehicleLeg.id, String(group.settlement_group_id), 'withdraw', KARTA_CHARGE_EFFECT, KARTA_REF_TYPE, String(group.row_id), String(group.vehicle_id));
        if (updVehicle.changes!==1) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(500).json({code:'settlement_reversal_failed', message:'vehicle leg reversal affected '+updVehicle.changes}); }

      }
    } else if (authoritativeSnapshot.length>0 && !isConfirmed) {
      try{ db.exec('ROLLBACK'); }catch{};
      return res.status(409).json({code:'settlement_active', affected: authoritativeSnapshot});
    }

    // Also reverse receipt-row ledger (company_charge + vehicle_balance) on delete (preserve creation reversal)
    for(const row of activeRows){
      const rowId=String(row.row_id);
      // company charge
      const cc=_getActiveReceiptRowCompanyCharges(db, rowId);
      for(const e of cc){
        const r=db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).run(new Date().toISOString(), Date.now(), e.id);
        if(r.changes!==1) throw new Error('company charge reversal failed');
      }
      // vehicle balance
      const vb=_getActiveReceiptRowVehicleBalances(db, rowId);
      for(const e of vb){
        const r=db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).run(new Date().toISOString(), Date.now(), e.id);
        if(r.changes!==1) throw new Error('vehicle balance reversal failed');
      }
    }

    const now = Date.now();
    const delRows = db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('receipt_id')}=? AND ${quoteId('deleted_at')} IS NULL`).run(now, now, req.params.id);
    if (delRows.changes !== activeRows.length) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(500).json({code:'delete_row_count_mismatch', expected: activeRows.length, actual: delRows.changes}); }

    const delReceipt = db.prepare(`UPDATE ${quoteTable('receipts')} SET ${quoteId('deleted_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).run(now, now, req.params.id);
    if (delReceipt.changes!==1) { try{ db.exec('ROLLBACK'); }catch{}; return res.status(500).json({code:'delete_receipt_count_mismatch'}); }

    db.exec('COMMIT');
    res.json({deleted:true, id: String(req.params.id), reversed_settlement_group_ids: authoritativeSnapshot.map(s=> s.settlement_group_id)});
  }catch(e){
    try{ db.exec('ROLLBACK'); }catch{}
    if (e && e.code==='settlement_pair_inconsistent') {
      return res.status(409).json({code:e.code, message: sanitizeError(e), groupId:e.groupId});
    }
    res.status(400).json({code:'delete', message: sanitizeError(e)});
  }
});

export default router;
