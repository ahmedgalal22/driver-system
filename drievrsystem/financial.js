/**
 * financial.js — SQLite HTTP backed financial operations
 * All operations delegate to server routes; no local store.
 */
import { Money } from './money.js';
import { DateUtils } from './dateUtils.js';
import { LedgerIntegrityDiagnosticService } from './services/ledgerIntegrityDiagnosticService.js';
import {
  apiGetDriverBalance, apiGetDriverLedger, apiGetVehicleBalance, apiGetVehicleLedger,
  apiGetVehicleMonthlyReport, apiGetOfficeBalance,
  apiCreateManualVehicleBalanceEntry, apiUpdateVehicleMaintenanceEntry, apiDeleteManualVehicleBalanceEntry,
  apiCreateManualOfficeBalanceEntry, apiDeleteManualOfficeBalanceEntry,
  apiCreateManualDriverBalanceEntry, apiUpdateManualDriverBalanceEntry, apiDeleteManualDriverBalanceEntry,
  apiSetReceiptRowPaymentStatus, apiUpdateDriverKartaSettlementPrice, apiGetLedgerIntegrity,
  apiGetDriverKartas, apiGetDriverKartasSummary, apiGetKartaSettlementHistory,
} from './services/apiClient.js';
import { getCsrfToken } from './services/apiClient.js';

async function apiFetch(path, opts={}){
  const token=await getCsrfToken();
  const headers={'Content-Type':'application/json','X-CSRF-Token':token, ...(opts.headers||{})};
  try{ if(typeof location!=='undefined' && location.origin) headers['Origin']=location.origin; }catch{}
  const res=await fetch(path, {credentials:'include', headers, ...opts});
  let body=null;
  const ct=res.headers.get('content-type')||'';
  if(ct.includes('application/json')) body=await res.json().catch(()=>null);
  else { const t=await res.text().catch(()=> ''); try{ body=JSON.parse(t);}catch{ body={message:t}; } }
  if(!res.ok) throw new Error(body?.message||`HTTP ${res.status}`);
  return body;
}

// Receipts via server
async function createReceipt(data){
  return apiFetch('/api/receipts', {method:'POST', body: JSON.stringify(data)});
}
async function updateReceipt(id, data){
  return apiFetch(`/api/receipts/${encodeURIComponent(String(id))}`, {method:'PUT', body: JSON.stringify(data)});
}
async function deleteReceipt(id){
  // Use receiptDeleteService logic via apiClient
  const { apiDeleteReceipt } = await import('./services/apiClient.js');
  const r=await apiDeleteReceipt(id);
  if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`);
  return r.body;
}
async function rebuildVehicleBalance(vehicle_id){
  if(!vehicle_id) throw new Error('[FinancialService:rebuildVehicleBalance] vehicle_id is required.');
  const j=await apiGetVehicleBalance(vehicle_id);
  // api returns {vehicle_id, balance, deposit_total, withdraw_total, entry_count} with decimal amounts
  return j;
}
async function getVehicleLedger(vehicle_id){
  if(!vehicle_id) throw new Error('[FinancialService:getVehicleLedger] vehicle_id is required.');
  return apiGetVehicleLedger(vehicle_id);
}
async function getVehicleLedgerDateIntegrityDiagnostic(){
  return LedgerIntegrityDiagnosticService.getVehicleLedgerDateIntegrityDiagnostic();
}
async function getLedgerIntegrityDiagnosticSnapshot(){
  return LedgerIntegrityDiagnosticService.getLedgerIntegrityDiagnosticSnapshot();
}
async function getVehicleMonthlyReport(vehicleId, monthKey){
  return apiGetVehicleMonthlyReport(vehicleId, monthKey);
}
async function getOfficeBalance(office_id){
  const officeKey=String(office_id??'').trim();
  if(!officeKey) throw new Error('[FinancialService:getOfficeBalance] office_id is required.');
  return apiGetOfficeBalance(officeKey);
}
async function getOfficeBalances(officeIds){
  const keys=[...new Set(officeIds.map(id=> String(id??'').trim()))];
  if(keys.some(k=>!k)) throw new Error('[FinancialService:getOfficeBalances] office_id is required.');
  if(!keys.length) return new Map();
  const entries=await Promise.all(keys.map(id=> apiGetOfficeBalance(id)));
  return new Map(keys.map((k,i)=> [k, entries[i]]));
}
async function createManualVehicleBalanceEntry(data){
  return apiCreateManualVehicleBalanceEntry(data);
}
async function updateVehicleMaintenanceEntry(reference_id, data){
  return apiUpdateVehicleMaintenanceEntry(reference_id, data);
}
async function deleteManualVehicleBalanceEntry(reference_id){
  return apiDeleteManualVehicleBalanceEntry(reference_id);
}
async function createManualOfficeBalanceEntry(data){
  return apiCreateManualOfficeBalanceEntry(data);
}
async function deleteManualOfficeBalanceEntry(reference_id){
  return apiDeleteManualOfficeBalanceEntry(reference_id);
}
async function createManualDriverBalanceEntry(data){
  return apiCreateManualDriverBalanceEntry(data);
}
async function updateManualDriverBalanceEntry(reference_id, data){
  return apiUpdateManualDriverBalanceEntry(reference_id, data);
}
async function deleteManualDriverBalanceEntry(reference_id){
  return apiDeleteManualDriverBalanceEntry(reference_id);
}
async function getDriverBalance(driver_id){
  return apiGetDriverBalance(driver_id);
}
async function getDriverLedger(driver_id){
  return apiGetDriverLedger(driver_id);
}
async function getDriverKartas(driverId){
  return apiGetDriverKartas(driverId);
}
async function getDriverKartasSummary(driverId){
  return apiGetDriverKartasSummary(driverId);
}
async function updateDriverKartaSettlementPrice(rowId, value){
  return apiUpdateDriverKartaSettlementPrice(rowId, value);
}
async function createKartaSettlementBatch(driverId, rowIds){
  // delegate to karta batch endpoint
  const path='/api/karta/settlements/batch';
  const j=await apiFetch(path, {method:'POST', body: JSON.stringify({driver_id: String(driverId), row_ids: rowIds})});
  return j;
}
async function getKartaSettlementHistory(rowId){
  return apiGetKartaSettlementHistory(rowId);
}
async function createKartaSettlement(data){
  const path='/api/karta/settlements';
  return apiFetch(path, {method:'POST', body: JSON.stringify(data)});
}
async function updateKartaSettlement(data){
  // update via PUT on settlements
  if(!data || !data.row_id) throw new Error('row_id required');
  return apiFetch(`/api/karta/settlements/${encodeURIComponent(String(data.row_id))}`, {method:'PUT', body: JSON.stringify(data)});
}
async function reverseKartaSettlement(settlementReferenceId){
  const rowId=String(settlementReferenceId||'').trim();
  if(!rowId) throw new Error('settlementReferenceId is required');
  const res=await apiFetch(`/api/karta/settlements/${encodeURIComponent(rowId)}/reverse`, {method:'POST', body: JSON.stringify({})});
  return res;
}
async function setReceiptRowPaymentStatus(rowId, targetStatus){
  return apiSetReceiptRowPaymentStatus(rowId, targetStatus);
}

export const FinancialService = Object.freeze({
  createReceipt, updateReceipt, deleteReceipt,
  rebuildVehicleBalance, getVehicleLedger, getVehicleLedgerDateIntegrityDiagnostic, getLedgerIntegrityDiagnosticSnapshot,
  getVehicleMonthlyReport, getOfficeBalance, getOfficeBalances,
  createManualVehicleBalanceEntry, updateVehicleMaintenanceEntry, deleteManualVehicleBalanceEntry,
  createManualOfficeBalanceEntry, deleteManualOfficeBalanceEntry,
  getDriverBalance, getDriverLedger,
  createManualDriverBalanceEntry, updateManualDriverBalanceEntry, deleteManualDriverBalanceEntry,
  getDriverKartas, getDriverKartasSummary, updateDriverKartaSettlementPrice,
  createKartaSettlementBatch, getKartaSettlementHistory,
  createKartaSettlement, updateKartaSettlement, reverseKartaSettlement,
  setReceiptRowPaymentStatus,
});
