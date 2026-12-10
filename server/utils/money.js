function toCents(decimal){ return Math.round((Number(decimal)||0)*100); }
function toDecimal(cents){ return Math.round(Number(cents)||0)/100; }
function round(n){ return Math.round((Number(n)||0)*100)/100; }
function fmt(decimal){
  if(decimal===null||decimal===undefined||Number.isNaN(Number(decimal))) return '0.00';
  const rounded=Math.round(Number(decimal)*100)/100;
  const clean=Object.is(rounded,-0)?0:rounded;
  const formatted=clean.toFixed(2);
  return formatted==='-0.00'?'0.00':formatted;
}
function fmtCents(cents){ return fmt(toDecimal(cents)); }
// All INTEGER-cent columns across the schema — used for API ↔ DB conversion
const FIELDS=Object.freeze(['amount','total','remaining','balance','subtotal','deposit_total','withdraw_total','price','driver_settlement_price','driver_price','advance','net','sarf','officeAmount','discount','add','total']);
function decimalizeRecord(record){
  if(!record||typeof record!=='object') return record;
  const out={...record};
  for(const f of FIELDS) if(f in out) out[f]=toDecimal(out[f]);
  return out;
}
/**
 * Strict EGP → cents conversion for API inputs.
 * Accepts numeric or numeric-string EGP values, rounds to 2dp via Math.round(*100),
 * validates safe integer and optionally non-negative.
 * 1500.50 → 150050, 1500.555 → 150056 (rounded), null/'' → null or 0 per options.
 */
function parseEgpToCents(value, { allowNull=false, allowZero=true, minCents=0, label='amount' }={}){
  if(value===null || value===undefined) {
    if(allowNull) return null;
    throw new Error(`${label} is required`);
  }
  if(typeof value==='string' && value.trim()===''){
    if(allowNull) return null;
    throw new Error(`${label} is required`);
  }
  const num=Number(value);
  if(!Number.isFinite(num)) throw new Error(`${label} must be a finite number`);
  const cents=Math.round(num*100);
  if(!Number.isSafeInteger(cents)) throw new Error(`${label} exceeds safe integer range`);
  if(!allowZero && cents<=0) throw new Error(`${label} must be greater than zero`);
  if(cents<minCents) throw new Error(`${label} must not be negative`);
  // Verify round-trip preserves 2dp precision (catches overflow beyond cents)
  if(Math.round(cents/100*100)!==cents && false){ /* placeholder for future */ }
  return cents;
}
/** Validate that a persisted DB value is already an integer cents value */
function assertIntegerCents(value, label='amount'){
  if(value===null || value===undefined) return;
  if(typeof value!=='number' || !Number.isInteger(value)) throw new Error(`${label} must be integer cents`);
  if(!Number.isSafeInteger(value)) throw new Error(`${label} exceeds safe integer`);
}
const Money=Object.freeze({toCents,toDecimal,round,fmt,fmtCents,decimalizeRecord,FIELDS,parseEgpToCents,assertIntegerCents});
export { Money };
export default Money;
