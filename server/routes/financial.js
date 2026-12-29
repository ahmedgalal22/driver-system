import express from 'express';
import crypto from 'crypto';
import { getDB } from '../db.js';
import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';
import { originRequired } from '../middleware/origin.js';
import { quoteId, quoteTable, validateColumn } from '../utils/sql.js';
import { sanitizeError } from '../utils/errors.js';
import { Money } from '../utils/money.js';
import { DateUtils } from '../utils/dateUtils.js';

const router = express.Router();
router.use(authRequired);

const AR = {
  driverIdRequired: 'معرّف السائق مطلوب',
  vehicleIdRequired: 'معرّف المركبة مطلوب',
  officeIdRequired: 'معرّف المكتب مطلوب',
  officeNotFound: 'المكتب غير موجود',
  vehicleNotFound: 'المركبة غير موجودة أو غير نشطة',
  driverNotFound: 'السائق غير موجود أو غير نشط',
  amountRequired: 'المبلغ مطلوب',
  amountInvalid: 'المبلغ يجب أن يكون رقمًا صالحًا أكبر من صفر',
  dateInvalid: 'التاريخ غير صالح',
  noteRequired: 'الملاحظة مطلوبة',
  rowIdRequired: 'معرّف سطر الكارتة مطلوب',
  referenceIdRequired: 'معرّف الحركة مطلوب',
  entryTypeInvalid: 'نوع الحركة يجب أن يكون deposit أو withdraw',
  internal: 'حدث خطأ داخلي',
  notFound: 'السجل غير موجود',
  alreadyReversed: 'الحركة غير موجودة أو تم عكسها مسبقًا',
  maintenanceRequired: 'نوع الصيانة مطلوب',
  maintenanceQuantityInvalid: 'العدد يجب أن يكون أكبر من صفر',
  priceInvalid: 'سعر التسوية يجب أن يكون صالحًا',
  paymentStatusInvalid: 'حالة الدفع غير صالحة',
};

// Helpers identical to financial.js but SQLite-adapted
function _normalizeAmountCents(value, label){
  const decimal = Number(value);
  const cents = Money.toCents(decimal);
  if(!Number.isFinite(decimal) || !Number.isFinite(cents) || !Number.isInteger(cents) || cents <=0){
    throw new Error(`[${label}] amount must be finite >0`);
  }
  return cents;
}
function _readSettlementPriceCents(value){
  if(value===null || value===undefined) return null;
  if(typeof value!=='number') throw new Error('persisted driver_settlement_price must be numeric integer cents.');
  if(!Number.isFinite(value) || !Number.isInteger(value)) throw new Error('persisted driver_settlement_price must be finite integer cents.');
  if(value<0) throw new Error('persisted driver_settlement_price must not be negative.');
  return value;
}
function _isActive(entry){
  return entry.is_reversed===0 && entry.deleted_at===null;
}

// ── DRIVER BALANCE / LEDGER ────────────────────────────────────────────────
router.get('/drivers/:driverId/balance', (req,res)=>{
  const driverId = String(req.params.driverId||'').trim();
  if(!driverId) return res.status(400).json({code:'validation', message: AR.driverIdRequired});
  const db=getDB();
  const driver = db.prepare(`SELECT * FROM ${quoteTable('drivers')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(driverId);
  if(!driver) return res.status(404).json({code:'not_found', message: AR.driverNotFound});
  // Owner ruling: a karta settlement is charged to the vehicle only. It must
  // never touch the driver's balance or his statement, so both endpoints read
  // exactly the driver's own deposit/withdraw entries.
  const entries = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('owner_id')}=? AND ${quoteId('type')} IN ('deposit','withdraw') AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).all(driverId);
  // driver balance derived from owner_id = driverId, is_reversed false, same as financial.js _fetchLedgerEntries
  // Original _fetchLedgerEntries filters owner_id and is_reversed false, then sorts desc by date, but balance sums all
  let deposit_total=0, withdraw_total=0;
  for(const e of entries){
    const cents = Number(e.amount)||0;
    if(e.type==='deposit') deposit_total+=Math.abs(cents);
    else if(e.type==='withdraw') withdraw_total+=Math.abs(cents);
  }
  const balance = deposit_total - withdraw_total;
  // last_transaction_date: most recent by date
  entries.sort((a,b)=> new Date(b.date||b.applied_at||b.created_at||0) - new Date(a.date||a.applied_at||a.created_at||0));
  res.json({
    driver_id: driverId,
    balance: Money.toDecimal(balance),
    deposit_total: Money.toDecimal(deposit_total),
    withdraw_total: Money.toDecimal(withdraw_total),
    entry_count: entries.length,
    last_transaction_date: entries[0]?.date || entries[0]?.applied_at || entries[0]?.created_at || null,
  });
});

router.get('/drivers/:driverId/ledger', (req,res)=>{
  const driverId = String(req.params.driverId||'').trim();
  if(!driverId) return res.status(400).json({code:'validation', message: AR.driverIdRequired});
  const db=getDB();
  const driver = db.prepare(`SELECT * FROM ${quoteTable('drivers')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(driverId);
  if(!driver) return res.status(404).json({code:'not_found', message: AR.driverNotFound});
  // Owner ruling: a karta settlement is charged to the vehicle only. It must
  // never touch the driver's balance or his statement, so both endpoints read
  // exactly the driver's own deposit/withdraw entries.
  const entries = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('owner_id')}=? AND ${quoteId('type')} IN ('deposit','withdraw') AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).all(driverId);
  // Sort asc for running balance, then reverse
  entries.sort((a,b)=> new Date(a.date||a.applied_at||a.created_at||0) - new Date(b.date||b.applied_at||b.created_at||0));
  let runningCents=0;
  const withRunning = entries.map(e=>{
    // Amount stored as integer cents (see server/db.js vehicle_ledger.amount INTEGER, _normalizeAmountCents, receipts.js _receiptCompanyAmount)
    // Convert exactly once at API boundary via Money.toDecimal in decimalizeRecord; running_balance derived from same cents.
    const amtCents = Number(e.amount)||0;
    if(!Number.isFinite(amtCents) || !Number.isInteger(amtCents)) throw new Error('persisted amount must be integer cents');
    const delta = e.type==='deposit' ? Math.abs(amtCents) : -Math.abs(amtCents);
    runningCents+=delta;
    return {...Money.decimalizeRecord(e), running_balance: Money.toDecimal(runningCents)};
  });
  res.json(withRunning.reverse());
});

// ── VEHICLE BALANCE / LEDGER ─────────────────────────────────────────────
router.get('/vehicles/:vehicleId/balance', (req,res)=>{
  const vehicleId = String(req.params.vehicleId||'').trim();
  if(!vehicleId) return res.status(400).json({code:'validation', message: AR.vehicleIdRequired});
  const db=getDB();
  const vehicle = db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(vehicleId);
  if(!vehicle) return res.status(404).json({code:'not_found', message: AR.vehicleNotFound});
  const entries = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('vehicle_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(vehicleId);
  const active = entries.filter(_isActive);
  let deposit_total=0, withdraw_total=0;
  for(const e of active){
    if(e.type==='deposit') deposit_total+=Number(e.amount)||0;
    if(e.type==='withdraw') withdraw_total+=Number(e.amount)||0;
  }
  const balance = deposit_total - withdraw_total;
  res.json({
    vehicle_id: vehicleId,
    balance: Money.toDecimal(balance),
    deposit_total: Money.toDecimal(deposit_total),
    withdraw_total: Money.toDecimal(withdraw_total),
    entry_count: active.length,
  });
});
router.get('/vehicles/:vehicleId/ledger', (req,res)=>{
  const vehicleId = String(req.params.vehicleId||'').trim();
  if(!vehicleId) return res.status(400).json({code:'validation', message: AR.vehicleIdRequired});
  const db=getDB();
  const vehicle = db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(vehicleId);
  if(!vehicle) return res.status(404).json({code:'not_found', message: AR.vehicleNotFound});
  const entries = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('vehicle_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(vehicleId);
  const active = entries.filter(e=> _isActive(e) && (e.type==='deposit' || e.type==='withdraw'))
    .sort((a,b)=> new Date(b.date||b.applied_at||b.created_at||0) - new Date(a.date||a.applied_at||a.created_at||0))
    .map(Money.decimalizeRecord);
  res.json(active);
});

// ── VEHICLE MONTHLY REPORT ───────────────────────────────────────────────
const _monthlyReportCategory = (entry)=>{
  const type=entry.type, effect=entry.effect||null, ref=entry.reference_type||null, hasMaint=String(entry.maintenance_type||'').trim().length>0;
  if(type==='deposit'){
    if(effect==='receipt_row_vehicle_balance' && ref==='receipt_row_vehicle_balance') return 'receipt_row_creation_balance';
    if(effect==='manual_vehicle_balance' && !hasMaint) return 'manual_vehicle_deposit';
    return 'other';
  }
  if(type==='withdraw'){
    if(effect==='karta_settlement_charge' && ref==='receipt_row') return 'karta_settlement';
    if(effect==='manual_vehicle_balance' && hasMaint) return 'maintenance';
    if(effect==='manual_vehicle_balance' && !hasMaint) return 'manual_vehicle_withdrawal';
    return 'other';
  }
  return 'other';
};
router.get('/vehicles/:vehicleId/monthly-report/:monthKey', (req,res)=>{
  const vehicleId = String(req.params.vehicleId||'').trim();
  const monthKey = String(req.params.monthKey||'').trim();
  if(!vehicleId) return res.status(400).json({code:'validation', message: AR.vehicleIdRequired});
  if(!/^\d{4}-\d{2}$/.test(monthKey)) return res.status(400).json({code:'validation', message:'monthKey must be YYYY-MM'});
  const year=Number(monthKey.slice(0,4)), month=Number(monthKey.slice(5,7));
  if(year<1||year>9999||month<1||month>12) return res.status(400).json({code:'validation', message:'invalid month'});
  if(year===9999&&month===12) return res.status(400).json({code:'validation', message:'out of range'});
  const monthStart=`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-01`;
  const nextYear=month===12?year+1:year, nextMonth=month===12?1:month+1;
  const nextMonthStart=`${String(nextYear).padStart(4,'0')}-${String(nextMonth).padStart(2,'0')}-01`;
  const today=DateUtils.todayLocal();
  const db=getDB();
  const vehicle = db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(vehicleId);
  if(!vehicle) return res.status(404).json({code:'not_found', message: AR.vehicleNotFound});
  const indexedRows = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('vehicle_id')}=? AND ${quoteId('deleted_at')} IS NULL`).all(vehicleId);
  const activeVehicleRows = indexedRows.filter(e=> String(e.vehicle_id||'')===vehicleId && e.is_reversed===0 && e.deleted_at===null);
  const reportRows = activeVehicleRows.filter(e=> e.type==='deposit' || e.type==='withdraw');
  const classify = (v)=>{
    if(v==null||v==='') return {classification:'missing_date', future:false};
    if(typeof v!=='string') return {classification:'invalid_type', future:false};
    if(!/^\d{4}-\d{2}-\d{2}$/.test(v)) return {classification:'invalid_format', future:false};
    const y=Number(v.slice(0,4)), m=Number(v.slice(5,7)), d=Number(v.slice(8,10));
    const isLeap=y%4===0&&(y%100!==0||y%400===0), dim=[31,isLeap?29:28,31,30,31,30,31,31,30,31,30,31];
    if(y<1||m<1||m>12||d<1||d>dim[m-1]) return {classification:'invalid_calendar_date', future:false};
    return {classification:'valid_date', future: v>today};
  };
  const dateRows = reportRows.map(e=>({entry:e, dateInfo:classify(e.date)}));
  const validRows = dateRows.filter(x=> x.dateInfo.classification==='valid_date');
  const invalidRows = dateRows.filter(x=> x.dateInfo.classification!=='valid_date');
  let openingBalanceCents=0, monthlyInflowsCents=0, monthlyOutflowsCents=0, cumulativeClosingBalanceCents=0, inflowCount=0, outflowCount=0;
  const monthlyEntries=[], breakdown={inflows:{receiptRowCreationBalance:{amountCents:0,count:0}, manualVehicleDeposit:{amountCents:0,count:0}, other:{amountCents:0,count:0}}, outflows:{kartaSettlement:{amountCents:0,count:0}, maintenance:{amountCents:0,count:0}, manualVehicleWithdrawal:{amountCents:0,count:0}, other:{amountCents:0,count:0}}};
  const addBreakdown=(entry, amountCents)=>{
    const cat=_monthlyReportCategory(entry);
    const target=entry.type==='deposit'? breakdown.inflows: breakdown.outflows;
    const key=entry.type==='deposit'
      ? ({receipt_row_creation_balance:'receiptRowCreationBalance', manual_vehicle_deposit:'manualVehicleDeposit'}[cat]||'other')
      : ({karta_settlement:'kartaSettlement', maintenance:'maintenance', manual_vehicle_withdrawal:'manualVehicleWithdrawal'}[cat]||'other');
    target[key].amountCents+=amountCents; target[key].count+=1;
  };
  for(const {entry} of validRows){
    const amountCents=Number(entry.amount)||0;
    const signed=entry.type==='deposit'?amountCents:-amountCents;
    if(entry.date < monthStart) openingBalanceCents+=signed;
    if(entry.date < nextMonthStart) cumulativeClosingBalanceCents+=signed;
    if(entry.date>=monthStart && entry.date < nextMonthStart){
      if(entry.type==='deposit'){ monthlyInflowsCents+=amountCents; inflowCount++; } else { monthlyOutflowsCents+=amountCents; outflowCount++; }
      monthlyEntries.push({entry, amountCents, category:_monthlyReportCategory(entry)});
      addBreakdown(entry, amountCents);
    }
  }
  const closingBalanceCents = openingBalanceCents + monthlyInflowsCents - monthlyOutflowsCents;
  // sort movements: date, applied_at, created_at, id
  monthlyEntries.sort((a,b)=>{
    const dc=String(a.entry.date).localeCompare(String(b.entry.date));
    if(dc!==0) return dc;
    const ac=String(a.entry.applied_at||'').localeCompare(String(b.entry.applied_at||''));
    if(ac!==0) return ac;
    const cc=(Number(a.entry.created_at)||0)-(Number(b.entry.created_at)||0);
    if(cc!==0) return cc;
    const aId=Number(a.entry.id), bId=Number(b.entry.id);
    if(Number.isFinite(aId)&&Number.isFinite(bId)&&aId!==bId) return aId-bId;
    return String(a.entry.id||'').localeCompare(String(b.entry.id||''));
  });
  let running=openingBalanceCents;
  const movements=monthlyEntries.map(({entry, amountCents, category})=>{
    running+= entry.type==='deposit'? amountCents : -amountCents;
    return {id:entry.id, date:entry.date, type:entry.type, amountCents, category, effect:entry.effect||null, referenceType:entry.reference_type||null, referenceId:entry.reference_id||null, batchId:entry.batch_id||null, note:entry.note||null, maintenanceType:entry.maintenance_type||null, maintenanceQuantity:entry.maintenance_quantity??null, appliedAt:entry.applied_at||null, createdAt:entry.created_at??null, runningBalanceCents:running};
  });
  const amountOf=rows=> rows.reduce((s,x)=> s+ (Number(x.entry.amount)||0),0);
  const invalidDepositRows=invalidRows.filter(x=>x.entry.type==='deposit'), invalidWithdrawRows=invalidRows.filter(x=>x.entry.type==='withdraw');
  const futureRows=validRows.filter(x=>x.dateInfo.future), futureDeposits=futureRows.filter(x=>x.entry.type==='deposit'), futureWithdrawals=futureRows.filter(x=>x.entry.type==='withdraw');
  res.json({
    vehicleId, monthKey, monthStart, nextMonthStart,
    openingBalanceCents, monthlyInflowsCents, monthlyOutflowsCents, closingBalanceCents,
    movementCount: movements.length, inflowTransactionCount:inflowCount, outflowTransactionCount:outflowCount,
    breakdown, movements,
    integrity:{
      hasInvalidDates: invalidRows.length>0, isFinanciallyComplete: invalidRows.length===0,
      invalidDateCount: invalidRows.length, invalidDepositCount: invalidDepositRows.length, invalidWithdrawCount: invalidWithdrawRows.length,
      invalidDepositAmountCents: amountOf(invalidDepositRows), invalidWithdrawAmountCents: amountOf(invalidWithdrawRows), invalidNetEffectCents: amountOf(invalidDepositRows)-amountOf(invalidWithdrawRows),
      invalidRows: invalidRows.map(({entry,dateInfo})=>({id:entry.id, vehicleId:entry.vehicle_id||null, type:entry.type, amountCents:Number(entry.amount)||0, date: Object.hasOwn(entry,'date')?entry.date:null, effect:entry.effect||null, referenceType:entry.reference_type||null, referenceId:entry.reference_id||null, classification:dateInfo.classification}))
    },
    future:{ count:futureRows.length, depositCount:futureDeposits.length, withdrawCount:futureWithdrawals.length, depositAmountCents:amountOf(futureDeposits), withdrawAmountCents:amountOf(futureWithdrawals), netEffectCents: amountOf(futureDeposits)-amountOf(futureWithdrawals), rows: futureRows.map(({entry})=>({id:entry.id, vehicleId:entry.vehicle_id||null, type:entry.type, amountCents:Number(entry.amount)||0, date:entry.date, effect:entry.effect||null, referenceType:entry.reference_type||null, referenceId:entry.reference_id||null}))},
    reconciliation:{ cumulativeClosingBalanceCents, isReconciled: cumulativeClosingBalanceCents===closingBalanceCents, finalRunningBalanceCents: running },
    excludedActiveVehicleCustomTypeCount: activeVehicleRows.length - reportRows.length,
  });
});

// ── MANUAL VEHICLE ─────────────────────────────────────────────────────────
const MANUAL_VEHICLE_REF='manual_vehicle_balance', MANUAL_VEHICLE_EFFECT='manual_vehicle_balance';
router.post('/manual-vehicle', originRequired, csrfRequired, (req,res)=>{
  const data=req.body||{};
  const vehicle_id=String(data.vehicle_id||'').trim();
  const entry_type=data.entry_type==='withdraw'?'withdraw': data.entry_type==='deposit'?'deposit':'';
  const amount = (()=>{ try{ return _normalizeAmountCents(data.amount,'createManualVehicleBalanceEntry'); }catch(e){ return null; } })();
  const date=data.date || DateUtils.todayLocal();
  const note=typeof data.note==='string'? data.note.trim() : '';
  const maintenance_type=typeof data.maintenance_type==='string'? data.maintenance_type.trim() : '';
  const hasMaintenance=maintenance_type.length>0;
  const rawQty=data.maintenance_quantity;
  const hasQty=rawQty!==null&&rawQty!==undefined&&String(rawQty).trim()!=='';
  const maintenance_quantity= hasMaintenance && hasQty ? Number(rawQty) : null;
  if(!vehicle_id) return res.status(400).json({code:'validation', message: AR.vehicleIdRequired});
  if(!entry_type) return res.status(400).json({code:'validation', message: AR.entryTypeInvalid});
  if(!amount || amount<=0) return res.status(400).json({code:'validation', message: AR.amountInvalid});
  if(!hasMaintenance && !note) return res.status(400).json({code:'validation', message: AR.noteRequired});
  if(!date || isNaN(Date.parse(date))) return res.status(400).json({code:'validation', message: AR.dateInvalid});
  if(hasMaintenance){
    if(entry_type!=='withdraw') return res.status(400).json({code:'validation', message:'maintenance entries must be withdrawals.'});
    if(hasQty && (!Number.isFinite(maintenance_quantity) || maintenance_quantity<=0)) return res.status(400).json({code:'validation', message: AR.maintenanceQuantityInvalid});
  }
  const db=getDB();
  const vehicle=db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(vehicle_id);
  if(!vehicle) return res.status(404).json({code:'not_found', message: AR.vehicleNotFound});
  const now=DateUtils.nowLocal();
  const payload={
    owner_id: String(vehicle.owner_id||''), owner_name: vehicle.owner_name||null,
    client_id: String(vehicle.id), client_type:'vehicle', client_name: vehicle.plate||null,
    vehicle_id: vehicle.id, vehicle_plate: vehicle.plate||null,
    type: entry_type, effect: MANUAL_VEHICLE_EFFECT, amount,
    reference_type: MANUAL_VEHICLE_REF, reference_id: crypto.randomUUID(),
    date, applied_at: now, is_reversed:0, reversed_at:null, note: note||null,
    maintenance_type: hasMaintenance? maintenance_type : null,
    maintenance_quantity: hasMaintenance? maintenance_quantity : null,
    batch_id:null, settlement_group_id:null,
    created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
  };
  try{
    const cols=Object.keys(payload);
    for(const c of cols) validateColumn('vehicle_ledger', c);
    const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    const inserted=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE /* keep order */ ${quoteId('reference_id')}=?`).get(payload.reference_id);
    res.status(201).json(Money.decimalizeRecord(inserted));
  }catch(e){ res.status(500).json({code:'internal', message: AR.internal}); }
});

router.put('/manual-vehicle/:referenceId', originRequired, csrfRequired, (req,res)=>{
  const reference_id=String(req.params.referenceId||'').trim();
  if(!reference_id) return res.status(400).json({code:'validation', message: AR.referenceIdRequired});
  const db=getDB();
  const active=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(reference_id);
  const filtered=active.filter(e=> e.reference_type===MANUAL_VEHICLE_REF && e.effect===MANUAL_VEHICLE_EFFECT);
  const previous=filtered.find(e=> e.type==='withdraw' && String(e.maintenance_type||'').trim());
  if(!previous) return res.status(404).json({code:'not_found', message: AR.notFound});
  // reuse create validation then reverse + add
  const data=req.body||{};
  // Ensure maintenance_type present
  if(!data.maintenance_type || !String(data.maintenance_type).trim()) return res.status(400).json({code:'validation', message: AR.maintenanceRequired});
  // Build new payload via same logic as POST but validate vehicle
  const vehicle_id=String(data.vehicle_id||previous.vehicle_id||'').trim();
  const entry_type='withdraw';
  let amount;
  try{ amount=_normalizeAmountCents(data.amount,'updateVehicleMaintenanceEntry'); }catch{ return res.status(400).json({code:'validation', message: AR.amountInvalid}); }
  const date=data.date || DateUtils.todayLocal();
  const note=typeof data.note==='string'? data.note.trim() : '';
  const maintenance_type=String(data.maintenance_type||'').trim();
  const rawQty=data.maintenance_quantity;
  const hasQty=rawQty!==null&&rawQty!==undefined&&String(rawQty).trim()!=='';
  const maintenance_quantity= hasQty? Number(rawQty) : null;
  if(hasQty && (!Number.isFinite(maintenance_quantity) || maintenance_quantity<=0)) return res.status(400).json({code:'validation', message: AR.maintenanceQuantityInvalid});
  if(!date || isNaN(Date.parse(date))) return res.status(400).json({code:'validation', message: AR.dateInvalid});
  const vehicle=db.prepare(`SELECT * FROM ${quoteTable('vehicles')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(vehicle_id);
  if(!vehicle) return res.status(404).json({code:'not_found', message: AR.vehicleNotFound});
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=DateUtils.nowLocal();
    for(const e of filtered){
      db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
    }
    const payload={
      owner_id: String(vehicle.owner_id||''), owner_name: vehicle.owner_name||null,
      client_id: String(vehicle.id), client_type:'vehicle', client_name: vehicle.plate||null,
      vehicle_id: vehicle.id, vehicle_plate: vehicle.plate||null,
      type: entry_type, effect: MANUAL_VEHICLE_EFFECT, amount,
      reference_type: MANUAL_VEHICLE_REF, reference_id: crypto.randomUUID(),
      date, applied_at: now, is_reversed:0, reversed_at:null, note: note||null,
      maintenance_type, maintenance_quantity,
      batch_id:null, settlement_group_id:null,
      created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
    };
    const cols=Object.keys(payload);
    for(const c of cols) validateColumn('vehicle_ledger', c);
    const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    const inserted=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=?`).get(payload.reference_id);
    db.exec('COMMIT');
    res.json(Money.decimalizeRecord(inserted));
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} res.status(500).json({code:'internal', message: AR.internal}); }
});

router.delete('/manual-vehicle/:referenceId', originRequired, csrfRequired, (req,res)=>{
  const reference_id=String(req.params.referenceId||'').trim();
  if(!reference_id) return res.status(400).json({code:'validation', message: AR.referenceIdRequired});
  const db=getDB();
  const active=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(reference_id);
  const filtered=active.filter(e=> e.reference_type===MANUAL_VEHICLE_REF && e.effect===MANUAL_VEHICLE_EFFECT);
  if(filtered.length===0) return res.status(404).json({code:'not_found', message: AR.notFound});
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=DateUtils.nowLocal();
    for(const e of filtered){
      db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
    }
    db.exec('COMMIT');
    res.json({deleted:true, reference_id});
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} res.status(500).json({code:'internal', message: AR.internal}); }
});

// ── MANUAL OFFICE ──────────────────────────────────────────────────────────
const MANUAL_OFFICE_REF='manual_office_balance', MANUAL_OFFICE_EFFECT='manual_office_balance';
router.post('/manual-office', originRequired, csrfRequired, (req,res)=>{
  const data=req.body||{};
  const office_id=String(data.office_id||'').trim();
  const entry_type=data.entry_type==='withdraw'?'withdraw': data.entry_type==='deposit'?'deposit':'';
  let amount; try{ amount=_normalizeAmountCents(data.amount,'createManualOfficeBalanceEntry'); }catch{ return res.status(400).json({code:'validation', message: AR.amountInvalid}); }
  const date=data.date || DateUtils.todayLocal();
  const note=typeof data.note==='string'? data.note.trim() : '';
  if(!office_id) return res.status(400).json({code:'validation', message: AR.officeIdRequired});
  if(!entry_type) return res.status(400).json({code:'validation', message: AR.entryTypeInvalid});
  if(!note) return res.status(400).json({code:'validation', message: AR.noteRequired});
  if(!date || isNaN(Date.parse(date))) return res.status(400).json({code:'validation', message: AR.dateInvalid});
  const db=getDB();
  const office=db.prepare(`SELECT * FROM ${quoteTable('offices')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(office_id);
  if(!office) return res.status(404).json({code:'not_found', message: AR.officeNotFound});
  const reference_id=crypto.randomUUID(), now=DateUtils.nowLocal();
  const payload={
    owner_id: String(office.id), owner_name: office.name||null,
    client_id: String(office.id), client_type:'office', client_name: office.name||null,
    vehicle_id:null, vehicle_plate:null,
    type: entry_type, effect: MANUAL_OFFICE_EFFECT, amount,
    reference_type: MANUAL_OFFICE_REF, reference_id,
    date, applied_at: now, is_reversed:0, reversed_at:null, note,
    maintenance_type:null, maintenance_quantity:null, batch_id:null, settlement_group_id:null,
    created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
  };
  try{
    const cols=Object.keys(payload);
    for(const c of cols) validateColumn('vehicle_ledger', c);
    const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    const inserted=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=?`).get(reference_id);
    res.status(201).json(Money.decimalizeRecord(inserted));
  }catch(e){ res.status(500).json({code:'internal', message: AR.internal}); }
});
router.delete('/manual-office/:referenceId', originRequired, csrfRequired, (req,res)=>{
  const reference_id=String(req.params.referenceId||'').trim();
  if(!reference_id) return res.status(400).json({code:'validation', message: AR.referenceIdRequired});
  const db=getDB();
  const active=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(reference_id);
  const filtered=active.filter(e=> e.reference_type===MANUAL_OFFICE_REF && e.effect===MANUAL_OFFICE_EFFECT);
  if(filtered.length===0) return res.status(404).json({code:'not_found', message: AR.notFound});
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=DateUtils.nowLocal();
    for(const e of filtered) db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
    db.exec('COMMIT');
    res.json({deleted:true, reference_id});
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} res.status(500).json({code:'internal', message: AR.internal}); }
});

// ── MANUAL DRIVER ──────────────────────────────────────────────────────────
const MANUAL_DRIVER_REF='manual_driver_balance', MANUAL_DRIVER_EFFECT='manual_driver_balance';
router.post('/manual-driver', originRequired, csrfRequired, (req,res)=>{
  const data=req.body||{};
  const driver_id=String(data.driver_id||'').trim();
  const entry_type=data.entry_type==='deposit'?'deposit': data.entry_type==='withdraw'?'withdraw':'';
  let amount; try{ amount=_normalizeAmountCents(data.amount,'createManualDriverBalanceEntry'); }catch{ return res.status(400).json({code:'validation', message: AR.amountInvalid}); }
  const date=data.date || DateUtils.todayLocal();
  const note=typeof data.note==='string'? data.note.trim() : '';
  if(!driver_id) return res.status(400).json({code:'validation', message: AR.driverIdRequired});
  if(!entry_type) return res.status(400).json({code:'validation', message: AR.entryTypeInvalid});
  if(!date || isNaN(Date.parse(date))) return res.status(400).json({code:'validation', message: AR.dateInvalid});
  const db=getDB();
  const driver=db.prepare(`SELECT * FROM ${quoteTable('drivers')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(driver_id);
  if(!driver) return res.status(404).json({code:'not_found', message: AR.driverNotFound});
  const reference_id=crypto.randomUUID(), now=DateUtils.nowLocal();
  const payload={
    owner_id: String(driver.id), owner_name: driver.name||null,
    client_id: String(driver.id), client_type:'driver', client_name: driver.name||null,
    vehicle_id:null, vehicle_plate:null,
    type: entry_type, effect: MANUAL_DRIVER_EFFECT, amount,
    reference_type: MANUAL_DRIVER_REF, reference_id,
    date, applied_at: now, is_reversed:0, reversed_at:null, note: note||null,
    maintenance_type:null, maintenance_quantity:null, batch_id:null, settlement_group_id:null,
    created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
  };
  try{
    const cols=Object.keys(payload);
    for(const c of cols) validateColumn('vehicle_ledger', c);
    const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    const inserted=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=?`).get(reference_id);
    res.status(201).json(Money.decimalizeRecord(inserted));
  }catch(e){ res.status(500).json({code:'internal', message: AR.internal}); }
});
router.put('/manual-driver/:referenceId', originRequired, csrfRequired, (req,res)=>{
  const reference_id=String(req.params.referenceId||'').trim();
  if(!reference_id) return res.status(400).json({code:'validation', message: AR.referenceIdRequired});
  const db=getDB();
  const active=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(reference_id);
  const filtered=active.filter(e=> e.reference_type===MANUAL_DRIVER_REF && e.effect===MANUAL_DRIVER_EFFECT);
  if(filtered.length===0) return res.status(404).json({code:'not_found', message: AR.notFound});
  const previous=filtered[0];
  const data=req.body||{};
  const driver_id=String(data.driver_id||previous.owner_id||'').trim();
  const entry_type=data.entry_type? (data.entry_type==='deposit'?'deposit': data.entry_type==='withdraw'?'withdraw':'') : previous.type;
  if(!entry_type) return res.status(400).json({code:'validation', message: AR.entryTypeInvalid});
  let amount; try{ amount=_normalizeAmountCents(data.amount,'updateManualDriverBalanceEntry'); }catch{ return res.status(400).json({code:'validation', message: AR.amountInvalid}); }
  const date=data.date || DateUtils.todayLocal();
  const note=typeof data.note==='string'? data.note.trim() : (previous.note||'');
  if(!driver_id) return res.status(400).json({code:'validation', message: AR.driverIdRequired});
  if(!date || isNaN(Date.parse(date))) return res.status(400).json({code:'validation', message: AR.dateInvalid});
  const driver=db.prepare(`SELECT * FROM ${quoteTable('drivers')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(driver_id);
  if(!driver) return res.status(404).json({code:'not_found', message: AR.driverNotFound});
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=DateUtils.nowLocal();
    for(const e of filtered) db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
    const newRef=crypto.randomUUID();
    const payload={
      owner_id: String(driver.id), owner_name: driver.name||null,
      client_id: String(driver.id), client_type:'driver', client_name: driver.name||null,
      vehicle_id:null, vehicle_plate:null,
      type: entry_type, effect: MANUAL_DRIVER_EFFECT, amount,
      reference_type: MANUAL_DRIVER_REF, reference_id: newRef,
      date, applied_at: now, is_reversed:0, reversed_at:null, note: note||null,
      maintenance_type:null, maintenance_quantity:null, batch_id:null, settlement_group_id:null,
      created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
    };
    const cols=Object.keys(payload);
    for(const c of cols) validateColumn('vehicle_ledger', c);
    const ph=cols.map(()=>'?').join(',');
    db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
    const inserted=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=?`).get(newRef);
    db.exec('COMMIT');
    res.json(Money.decimalizeRecord(inserted));
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} res.status(500).json({code:'internal', message: AR.internal}); }
});
router.delete('/manual-driver/:referenceId', originRequired, csrfRequired, (req,res)=>{
  const reference_id=String(req.params.referenceId||'').trim();
  if(!reference_id) return res.status(400).json({code:'validation', message: AR.referenceIdRequired});
  const db=getDB();
  const active=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(reference_id);
  const filtered=active.filter(e=> e.reference_type===MANUAL_DRIVER_REF && e.effect===MANUAL_DRIVER_EFFECT);
  if(filtered.length===0) return res.status(404).json({code:'not_found', message: AR.notFound});
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=DateUtils.nowLocal();
    for(const e of filtered) db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
    db.exec('COMMIT');
    res.json({deleted:true, reference_id});
  }catch(e){ try{ db.exec('ROLLBACK'); }catch{} res.status(500).json({code:'internal', message: AR.internal}); }
});

// ── RECEIPT ROW PAYMENT STATUS ────────────────────────────────────────────
router.post('/receipt-rows/:rowId/payment-status', originRequired, csrfRequired, (req,res)=>{
  const rowId=String(req.params.rowId||'').trim();
  const targetStatus = req.body?.target_status==='paid'?'paid':'unpaid';
  // Also accept targetStatus alias
  const t = String(req.body?.targetStatus||req.body?.target_status||req.body?.status||'').trim();
  const target = t==='paid'?'paid': t==='unpaid'?'unpaid': targetStatus;
  if(!rowId) return res.status(400).json({code:'validation', message: AR.rowIdRequired});
  const db=getDB();
  db.exec('BEGIN IMMEDIATE');
  try{
    const row=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(rowId);
    if(!row) { try{ db.exec('ROLLBACK'); }catch{} return res.status(404).json({code:'not_found', message: AR.notFound}); }
    const current=row.payment_status==='paid'?'paid':'unpaid';
    const vehicleCheck=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('reference_id')}=? AND ${quoteId('deleted_at')} IS NULL AND ${quoteId('is_reversed')}=0`).all(rowId);
    const companyLegs=vehicleCheck.filter(e=> e.reference_type==='receipt_row_payment_company' && e.effect==='receipt_row_payment_company');
    const vehicleCreation=vehicleCheck.filter(e=> e.reference_type==='receipt_row_vehicle_balance' && e.effect==='receipt_row_vehicle_balance' && e.is_reversed===0);
    if(vehicleCreation.length!==1){ try{ db.exec('ROLLBACK'); }catch{} return res.status(409).json({code:'conflict', message:'خطأ محاسبي: يجب أن تحتوي الكارتة على حركة واحدة نشطة'}); }
    if(current===target){
      if(target==='paid'){
        if(companyLegs.length!==1){ try{ db.exec('ROLLBACK'); }catch{} return res.status(409).json({code:'conflict', message:'حالة التسوية غير متسقة'}); }
      } else {
        if(companyLegs.length!==0){ try{ db.exec('ROLLBACK'); }catch{} return res.status(409).json({code:'conflict', message:'يوجد دفعة نشطة'}); }
      }
      try{ db.exec('ROLLBACK'); }catch{}
      return res.json({row_id:rowId, receipt_id: row.receipt_id, payment_status: current, changed:false, vehicle_id: row.vehicle_id, office_id: target==='paid'? companyLegs[0]?.client_id||null : null});
    }
    if(target==='paid'){
      if(companyLegs.length!==0){ try{ db.exec('ROLLBACK'); }catch{} return res.status(409).json({code:'conflict', message:'يوجد دفعة نشطة بالفعل'}); }
      // Resolve office
      const officeName=String(row.office||'').trim();
      if(!officeName){ try{ db.exec('ROLLBACK'); }catch{} return res.status(400).json({code:'validation', message:'row has no office'}); }
      const office=db.prepare(`SELECT * FROM ${quoteTable('offices')} WHERE ${quoteId('name')}=? AND ${quoteId('deleted_at')} IS NULL`).get(officeName);
      if(!office){ try{ db.exec('ROLLBACK'); }catch{} return res.status(404).json({code:'not_found', message: AR.officeNotFound}); }
      const amount = (()=>{
        const net=Number(row.net)||0, sarf=Number(row.sarf)||0;
        const a=net+sarf;
        if(!Number.isSafeInteger(net)||!Number.isSafeInteger(sarf)||!Number.isSafeInteger(a)) throw new Error('precision');
        return a;
      })();
      let paymentDate;
      try{ paymentDate=DateUtils.cairoTodayStrict(); }catch(e){
        console.error('[payment-status] cairoTodayStrict failed - refusing to record incorrect business date', e.message, e.cause?.message);
        try{ db.exec('ROLLBACK'); }catch{}
        return res.status(503).json({code:'timezone_unavailable', message:'خدمة تحديد تاريخ القاهرة غير متاحة مؤقتاً؛ الرجاء المحاولة لاحقاً - تحقق من بيانات المنطقة الزمنية'});
      }
      const now=DateUtils.nowLocal();
      const payload={
        owner_id: String(office.id), owner_name: office.name||null,
        client_id: String(office.id), client_type:'office', client_name: office.name||null,
        vehicle_id:null, vehicle_plate: row.vehicle_plate||null,
        type:'deposit', effect:'receipt_row_payment_company', amount,
        reference_type:'receipt_row_payment_company', reference_id: String(row.row_id),
        date: paymentDate, applied_at: now, is_reversed:0, reversed_at:null,
        note: `صرف كارتة — الصافي + الصرف (${office.name||''})`,
        maintenance_type:null, maintenance_quantity:null, batch_id:null, settlement_group_id:null,
        created_at: Date.now(), updated_at: Date.now(), deleted_at:null,
      };
      const cols=Object.keys(payload);
      for(const c of cols) validateColumn('vehicle_ledger', c);
      const ph=cols.map(()=>'?').join(',');
      db.prepare(`INSERT INTO ${quoteTable('vehicle_ledger')} (${cols.map(c=>quoteId(c)).join(',')}) VALUES (${ph})`).run(...cols.map(c=> payload[c]));
      db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('payment_status')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('row_id')}=?`).run('paid', Date.now(), rowId);
      db.exec('COMMIT');
      return res.json({row_id:rowId, receipt_id: row.receipt_id, payment_status:'paid', changed:true, vehicle_id: row.vehicle_id, office_id: String(office.id)});
    } else {
      // unpaid
      if(companyLegs.length!==1){ try{ db.exec('ROLLBACK'); }catch{} return res.status(409).json({code:'conflict', message:'لا يوجد دفعة نشطة'}); }
      const now=DateUtils.nowLocal();
      for(const e of companyLegs) db.prepare(`UPDATE ${quoteTable('vehicle_ledger')} SET ${quoteId('is_reversed')}=1, ${quoteId('reversed_at')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('id')}=?`).run(now, Date.now(), e.id);
      db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('payment_status')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('row_id')}=?`).run('unpaid', Date.now(), rowId);
      db.exec('COMMIT');
      return res.json({row_id:rowId, receipt_id: row.receipt_id, payment_status:'unpaid', changed:true, vehicle_id: row.vehicle_id, office_id: companyLegs[0].client_id});
    }
  }catch(e){
    try{ getDB().exec('ROLLBACK'); }catch{}
    console.error('[payment-status] error', e && e.message? e.message : e);
    res.status(500).json({code:'internal', message: AR.internal});
  }
});

// ── KARTA SETTLEMENT PRICE EDIT ───────────────────────────────────────────
router.put('/receipt-rows/:rowId/settlement-price', originRequired, csrfRequired, (req,res)=>{
  const rowId=String(req.params.rowId||'').trim();
  if(!rowId) return res.status(400).json({code:'validation', message: AR.rowIdRequired});
  const rawValue=req.body?.value ?? req.body?.driver_settlement_price ?? req.body?.price;
  // Normalize: null, empty string, number, string numeric
  let centsOrNull=null;
  if(rawValue===null || rawValue===undefined || (typeof rawValue==='string' && rawValue.trim()==='')){
    centsOrNull=null;
  } else {
    const decimal=Number(rawValue);
    const cents=Money.toCents(decimal);
    if(!Number.isFinite(decimal) || !Number.isFinite(cents) || !Number.isInteger(cents) || cents<0){
      return res.status(400).json({code:'validation', message: AR.priceInvalid});
    }
    centsOrNull=cents;
  }
  const db=getDB();
  const row=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(rowId);
  if(!row) return res.status(404).json({code:'not_found', message: AR.notFound});
  if(!row.driver_id) return res.status(400).json({code:'validation', message:'receipt row must belong to a driver.'});
  try{
    db.prepare(`UPDATE ${quoteTable('receipt_rows')} SET ${quoteId('driver_settlement_price')}=?, ${quoteId('updated_at')}=? WHERE ${quoteId('row_id')}=?`).run(centsOrNull, Date.now(), rowId);
    const updated=db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('row_id')}=?`).get(rowId);
    res.json({...Money.decimalizeRecord(updated), driver_settlement_price: centsOrNull===null? null : Money.toDecimal(centsOrNull)});
  }catch(e){ res.status(500).json({code:'internal', message: AR.internal}); }
});

// ── OFFICE BALANCE (single & multiple) ────────────────────────────────────
router.get('/offices/:officeId/balance', (req,res)=>{
  const officeId=String(req.params.officeId||'').trim();
  if(!officeId) return res.status(400).json({code:'validation', message: AR.officeIdRequired});
  const db=getDB();
  const office=db.prepare(`SELECT * FROM ${quoteTable('offices')} WHERE ${quoteId('id')}=? AND ${quoteId('deleted_at')} IS NULL`).get(officeId);
  if(!office) return res.status(404).json({code:'not_found', message: AR.officeNotFound});
  const entries=db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('client_type')}='office' AND ${quoteId('client_id')}=? AND ${quoteId('owner_id')}=? AND ${quoteId('is_reversed')}=0 AND ${quoteId('deleted_at')} IS NULL`).all(officeId, officeId);
  // filter company namespaces: receipt_row_payment_company + receipt_row_company_charge + manual_office_balance with vehicle_id null
  const active=entries.filter(e=> e.deleted_at===null && e.vehicle_id===null && (
    (e.reference_type==='receipt_row_payment_company' && e.effect==='receipt_row_payment_company')||
    (e.reference_type==='receipt_row_company_charge' && e.effect==='receipt_row_company_charge')||
    (e.reference_type==='manual_office_balance' && e.effect==='manual_office_balance')
  )).sort((a,b)=> new Date(a.date||a.applied_at||a.created_at||0)-new Date(b.date||b.applied_at||b.created_at||0));
  let deposit_total=0, withdraw_total=0;
  for(const e of active){ if(e.type==='deposit') deposit_total+=Number(e.amount)||0; else if(e.type==='withdraw') withdraw_total+=Number(e.amount)||0; }
  const balance=deposit_total-withdraw_total;
  res.json({office_id: officeId, balance:Money.toDecimal(balance), deposit_total:Money.toDecimal(deposit_total), withdraw_total:Money.toDecimal(withdraw_total), entry_count:active.length, entries: active.map(Money.decimalizeRecord)});
});

// ── LEDGER INTEGRITY DIAGNOSTICS ─────────────────────────────────────────
const _INTEGRITY_CHECKS = [
  'ledger_amount_integer_cents',
  'ledger_type_known',
  'ledger_reference_exists',
  'reversal_timestamp_present',
  'receipt_total_matches_rows',
  'receipt_row_vehicle_balance_leg',
  'settlement_group_balanced',
];

router.get('/diagnostics/ledger-integrity', (req,res)=>{
  // Real read-only integrity check over the stored ledger. Every finding is
  // derived from rows in the database, so a broken ledger cannot report valid.
  try{
    const db=getDB();
    const ledger = db.prepare(`SELECT * FROM ${quoteTable('vehicle_ledger')} WHERE ${quoteId('deleted_at')} IS NULL`).all();
    const receipts = db.prepare(`SELECT * FROM ${quoteTable('receipts')} WHERE ${quoteId('deleted_at')} IS NULL`).all();
    const rows = db.prepare(`SELECT * FROM ${quoteTable('receipt_rows')} WHERE ${quoteId('deleted_at')} IS NULL`).all();
    const rowIds = new Set(rows.map(r=> String(r.row_id)));
    const receiptIds = new Set(receipts.map(r=> String(r.id)));
    const diagnostics = [];
    const report = (severity, code, message, samples)=>{
      if(!samples.length) return;
      diagnostics.push({severity, code, message, count: samples.length, samples: samples.slice(0,10)});
    };
    const knownTypes = new Set(['deposit','withdraw','driver_karta_payment']);

    report('error','ledger_amount_integer_cents',
      'ledger amounts must be integer cents',
      ledger.filter(e=> !Number.isInteger(Number(e.amount))).map(e=> ({id:e.id, amount:e.amount})));

    report('error','ledger_type_known',
      'ledger rows must use a known type',
      ledger.filter(e=> !knownTypes.has(String(e.type))).map(e=> ({id:e.id, type:e.type})));

    report('error','reversal_timestamp_present',
      'a reversed ledger row must carry reversed_at',
      ledger.filter(e=> Number(e.is_reversed)===1 && (e.reversed_at===null||e.reversed_at===undefined||e.reversed_at==='')).map(e=> ({id:e.id})));

    report('error','ledger_reference_exists',
      'an active receipt-row ledger entry must reference a live receipt row',
      ledger.filter(e=>{
        if(Number(e.is_reversed)!==0) return false;
        const rt = String(e.reference_type||'');
        if(!rt.startsWith('receipt_row')) return false;
        return !rowIds.has(String(e.reference_id||''));
      }).map(e=> ({id:e.id, reference_type:e.reference_type, reference_id:e.reference_id})));

    // Receipt header total must equal the sum of its live rows' net amounts.
    const netByReceipt = new Map();
    for(const r of rows){
      const id = String(r.receipt_id);
      netByReceipt.set(id, (netByReceipt.get(id)||0) + (Number(r.net)||0));
    }
    report('error','receipt_total_matches_rows',
      'receipt total must equal the sum of its rows',
      receipts.filter(r=> netByReceipt.has(String(r.id)) && Number(r.total) !== netByReceipt.get(String(r.id)))
        .map(r=> ({id:r.id, total:r.total, rows_total:netByReceipt.get(String(r.id))})));

    // Each live row on an existing receipt needs exactly one active vehicle
    // balance leg for its net amount.
    const vehicleLegByRow = new Map();
    for(const e of ledger){
      if(Number(e.is_reversed)!==0) continue;
      if(String(e.reference_type)!=='receipt_row_vehicle_balance') continue;
      const k = String(e.reference_id);
      if(!vehicleLegByRow.has(k)) vehicleLegByRow.set(k, []);
      vehicleLegByRow.get(k).push(e);
    }
    const rowLegProblems = [];
    for(const r of rows){
      if(!receiptIds.has(String(r.receipt_id))) continue;
      const legs = vehicleLegByRow.get(String(r.row_id)) || [];
      if(legs.length!==1) { rowLegProblems.push({row_id:r.row_id, legs:legs.length, reason:'leg_count'}); continue; }
      if(Number(legs[0].amount) !== (Number(r.net)||0)) rowLegProblems.push({row_id:r.row_id, leg_amount:legs[0].amount, row_net:r.net, reason:'amount'});
    }
    report('error','receipt_row_vehicle_balance_leg',
      'each receipt row must have exactly one active vehicle balance leg matching its net',
      rowLegProblems);

    // A karta settlement moves money from the driver leg to the vehicle leg, so
    // every settlement group must net to zero across its two legs.
    const groups = new Map();
    for(const e of ledger){
      if(Number(e.is_reversed)!==0) continue;
      if(String(e.reference_type)!=='receipt_row') continue;
      const g = String(e.settlement_group_id||'');
      if(!g) continue;
      if(!groups.has(g)) groups.set(g, {sum:0, legs:0});
      const acc = groups.get(g);
      acc.sum += Number(e.amount)||0;
      acc.legs += 1;
    }
    report('error','settlement_group_balanced',
      'a settlement group must have two legs that net to zero',
      [...groups.entries()].filter(([,v])=> v.legs!==2 || v.sum!==0).map(([g,v])=> ({settlement_group_id:g, legs:v.legs, sum:v.sum})));

    const errors = diagnostics.filter(d=> d.severity==='error').length;
    res.json({
      isValid: errors===0,
      diagnostics,
      counts: {
        receipts: receipts.length,
        receipt_rows: rows.length,
        ledger_entries: ledger.length,
        checks_run: _INTEGRITY_CHECKS.length,
        errors,
        warnings: diagnostics.filter(d=> d.severity==='warning').length,
      },
    });
  }catch(e){
    res.status(500).json({code:'internal', message: AR.internal, isValid:false, diagnostics:[], counts:{}});
  }
});

export default router;
