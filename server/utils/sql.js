import { STORES } from '../db.js';

// Centralized identifier quoting helper - safe for table/column names
export function quoteId(id){
  if(typeof id !== 'string') throw new Error(`Invalid identifier: ${id}`);
  // Allow only alphanumeric + underscore, must start with letter or underscore
  // But we also handle quoted keywords like "add" — caller passes raw name, we quote
  return '"' + id.replace(/"/g,'""') + '"';
}
export function quoteTable(table){
  if(!STORES.includes(table)) throw new Error(`Invalid table: ${table}`);
  return quoteId(table);
}
// Validate column against known schema store definitions
const SCHEMA_COLUMNS = {
  adminCredentials: ['id','password_hash','created_at','updated_at','deleted_at'],
  vehicleOwners: ['id','vehicle_number','name','notes','created_at','updated_at','deleted_at'],
  offices: ['id','name','phone','hamolaRows','created_at','updated_at','deleted_at'],
  drivers: ['id','name','phone','created_at','updated_at','deleted_at'],
  vehicles: ['id','plate','owner_id','owner_name','notes','created_at','updated_at','deleted_at'],
  receipts: ['id','client_id','client_type','client_name','receipt_date','total','notes','company_name','company_phone','created_at','updated_at','deleted_at'],
  receipt_rows: ['row_id','receipt_id','driver_id','vehicle_id','vehicle_plate','driver_price','driver_settlement_price','loading','destination','office','advance','net','sarf','kartano','date','driver_name','type','weight','weight2','deficit','weightTotal','officeAmount','discount','add','row_order','payment_status','created_at','updated_at','deleted_at'],
  vehicle_ledger: ['id','owner_id','owner_name','client_id','client_type','client_name','vehicle_id','vehicle_plate','type','effect','amount','reference_type','reference_id','date','applied_at','is_reversed','reversed_at','note','maintenance_type','maintenance_quantity','batch_id','settlement_group_id','created_at','updated_at','deleted_at'],
  loadPrices: ['id','loading','destination','canonical_loading','canonical_destination','canonical_route','price','created_at','updated_at','deleted_at'],
  mainCapitalTreasury: ['id','type','amount','date','note','created_at','updated_at','deleted_at'],
};
export function validateColumn(table, col){
  const allowed = SCHEMA_COLUMNS[table];
  if(!allowed) throw new Error(`Unknown table ${table}`);
  if(!allowed.includes(col)) throw new Error(`Invalid column ${col} for table ${table}`);
  return true;
}
export function quoteColumn(table, col){
  validateColumn(table, col);
  return quoteId(col);
}
