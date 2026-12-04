import { Money } from './money.js';
export function isSeparatorRow(row){
  if(!row) return false;
  if(row._type==='separator'||row.row_type==='separator') return true;
  if(row._type==='data'||row.row_type==='data') return false;
  return row.type==='separator';
}
export function calculateRowNet(row){
  if(!row) return 0;
  if(isSeparatorRow(row)) return 0;
  const noloon=Money.round(row.noloon);
  const ohda=Money.round(row.ohda);
  const officeAmount=Money.round(row.officeAmount);
  const discount=Money.round(row.discount);
  const add=Money.round(row.add);
  const sarf=Money.round(row.sarf);
  const base=calculateWeightTotal(row)*noloon - (ohda+officeAmount+discount);
  const net=add===sarf? base: base+add-sarf;
  return Money.round(net);
}
export function calculateWeightTotal(row){
  if(!row) return 0;
  if(isSeparatorRow(row)) return 0;
  const weight=Number(row.weight)||0;
  const deficit=Number(row.deficit)||0;
  return weight-deficit/1000;
}
export function calculateReceiptTotals(rows){
  const dataRows=(rows||[]).filter(r=> r && !isSeparatorRow(r));
  let totalCents=0;
  for(const r of dataRows) totalCents+=Money.toCents(calculateRowNet(r));
  const total=Money.toDecimal(totalCents);
  return {total};
}
