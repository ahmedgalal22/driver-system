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
const FIELDS=Object.freeze(['amount','total','remaining','balance','subtotal','deposit_total','withdraw_total','price','driver_settlement_price']);
function decimalizeRecord(record){
  if(!record||typeof record!=='object') return record;
  const out={...record};
  for(const f of FIELDS) if(f in out) out[f]=toDecimal(out[f]);
  return out;
}
const Money=Object.freeze({toCents,toDecimal,round,fmt,fmtCents,decimalizeRecord,FIELDS});
export { Money };
export default Money;
