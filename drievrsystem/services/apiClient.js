/**
 * apiClient.js — HTTP client for SQLite server routes
 * Reuses actual server middleware conventions: cookie auth (credentials:include),
 * Origin header, X-CSRF-Token, JSON body.
 * SQLite is the sole authoritative store via the Node.js HTTP API.
 */

let _cachedCsrf = null;
let _csrfExpiresAt = 0;

export async function getCsrfToken({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && _cachedCsrf && now < _csrfExpiresAt) return _cachedCsrf;
  // Use actual server endpoint conventions: GET /api/auth/status returns {authenticated, csrfToken}
  const res = await fetch('/api/auth/status', { credentials: 'include' });
  if (!res.ok) {
    const t = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status} /api/auth/status: ${t}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!data || !data.authenticated || !data.csrfToken) {
    throw new Error('غير مصرح: يجب تسجيل الدخول أولاً');
  }
  _cachedCsrf = String(data.csrfToken);
  _csrfExpiresAt = now + 5 * 60 * 1000; // 5 min cache
  return _cachedCsrf;
}

export function clearCsrfCache() {
  _cachedCsrf = null;
  _csrfExpiresAt = 0;
}

function buildHeaders(csrfToken) {
  const headers = {
    'Content-Type': 'application/json',
    'X-CSRF-Token': csrfToken,
  };
  // Origin is expected by server/middleware/origin.js as location.origin
  // Browser will set Origin automatically for same-origin POST/DELETE;
  // setting it explicitly is allowed in Node tests and harmless in browser (forbidden header ignored).
  try {
    if (typeof location !== 'undefined' && location.origin) {
      headers['Origin'] = location.origin;
    }
  } catch {}
  return headers;
}

export async function apiDeleteReceipt(id, body = {}) {
  const csrfToken = await getCsrfToken();
  const headers = buildHeaders(csrfToken);
  const url = `/api/receipts/${encodeURIComponent(String(id))}`;
  const res = await fetch(url, {
    method: 'DELETE',
    credentials: 'include',
    headers,
    body: JSON.stringify(body || {}),
  });
  let parsed = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    parsed = await res.json().catch(() => null);
  } else {
    const txt = await res.text().catch(() => '');
    try { parsed = txt ? JSON.parse(txt) : null; } catch { parsed = txt ? { message: txt } : null; }
  }
  return { status: res.status, ok: res.ok, body: parsed, headers: res.headers };
}

// Generic helpers for SQLite mode
async function apiFetch(path, opts={}){
  const csrfToken = await getCsrfToken();
  const headers = buildHeaders(csrfToken);
  // merge opts.headers
  if(opts.headers) Object.assign(headers, opts.headers);
  const res = await fetch(path, {
    credentials: 'include',
    headers,
    ...opts,
  });
  let parsed=null;
  const ct=res.headers.get('content-type')||'';
  if(ct.includes('application/json')) parsed=await res.json().catch(()=>null);
  else {
    const txt=await res.text().catch(()=> '');
    try{ parsed= txt? JSON.parse(txt): null; }catch{ parsed= txt? {message: txt}: null; }
  }
  return { status: res.status, ok: res.ok, body: parsed, headers: res.headers };
}

// Owners (vehicleOwners)
export async function apiGetOwners(){ const r=await apiFetch('/api/owners', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateOwner(payload){ const r=await apiFetch('/api/owners', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateOwner(id, patch){ const r=await apiFetch(`/api/owners/${encodeURIComponent(id)}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteOwner(id){ const r=await apiFetch(`/api/owners/${encodeURIComponent(id)}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Vehicles
export async function apiGetVehicles(params={}){ const q=new URLSearchParams(params).toString(); const r=await apiFetch(`/api/vehicles${q?`?${q}`:''}`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateVehicle(payload){ const r=await apiFetch('/api/vehicles', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateVehicle(id, patch){ const r=await apiFetch(`/api/vehicles/${encodeURIComponent(id)}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteVehicle(id){ const r=await apiFetch(`/api/vehicles/${encodeURIComponent(id)}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Drivers
export async function apiGetDrivers(){ const r=await apiFetch('/api/drivers', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateDriver(payload){ const r=await apiFetch('/api/drivers', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateDriverUnique(name){ const r=await apiFetch('/api/drivers/unique', {method:'POST', body: JSON.stringify({name})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateDriver(id, patch){ const r=await apiFetch(`/api/drivers/${encodeURIComponent(id)}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteDriver(id){ const r=await apiFetch(`/api/drivers/${encodeURIComponent(id)}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Offices
export async function apiGetOffices(){ const r=await apiFetch('/api/offices', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateOffices(rows){ const r=await apiFetch('/api/offices', {method:'POST', body: JSON.stringify({rows})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateOffice(id, patch){ const r=await apiFetch(`/api/offices/${encodeURIComponent(String(id))}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteOffice(id){ const r=await apiFetch(`/api/offices/${encodeURIComponent(String(id))}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiAddHamolaRow(officeId, row){ const r=await apiFetch(`/api/offices/${encodeURIComponent(String(officeId))}/hamola`, {method:'POST', body: JSON.stringify(row)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateHamolaRow(officeId, rowId, patch){ const r=await apiFetch(`/api/offices/${encodeURIComponent(String(officeId))}/hamola/${encodeURIComponent(String(rowId))}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteHamolaRow(officeId, rowId){ const r=await apiFetch(`/api/offices/${encodeURIComponent(String(officeId))}/hamola/${encodeURIComponent(String(rowId))}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Receipts (wired)
export async function apiGetReceipts(){ const r=await apiFetch('/api/receipts', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetReceipt(id){ const r=await apiFetch(`/api/receipts/${encodeURIComponent(id)}`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateReceipt(payload){ const r=await apiFetch('/api/receipts', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateReceipt(id, patch){ const r=await apiFetch(`/api/receipts/${encodeURIComponent(id)}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// LoadPrices
export async function apiGetLoadPrices(){ const r=await apiFetch('/api/loadPrices', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateLoadPrice(payload){ const r=await apiFetch('/api/loadPrices', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateLoadPrice(id, patch){ const r=await apiFetch(`/api/loadPrices/${encodeURIComponent(id)}`, {method:'PUT', body: JSON.stringify(patch)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteLoadPrice(id){ const r=await apiFetch(`/api/loadPrices/${encodeURIComponent(id)}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Treasury
export async function apiGetTreasury(){ const r=await apiFetch('/api/treasury', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateTreasury(payload){ const r=await apiFetch('/api/treasury', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteTreasury(id){ const r=await apiFetch(`/api/treasury/${encodeURIComponent(id)}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// Karta read/history (SQLite coverage) — Phase 3.5b-4
// Returns same structures as FinancialService.getDriverKartas / getDriverKartasSummary / getKartaSettlementHistory
export async function apiGetDriverKartas(driverId){
  const id = String(driverId || '').trim();
  if(!id) throw new Error('driverId is required');
  const r = await apiFetch(`/api/karta/drivers/${encodeURIComponent(id)}/kartas`, {method:'GET'});
  if(!r.ok) throw new Error(r.body?.message || `HTTP ${r.status}`);
  // Server returns array directly; normalize to array
  if(Array.isArray(r.body)) return r.body;
  if(r.body && Array.isArray(r.body.kartas)) return r.body.kartas;
  return r.body;
}
export async function apiGetDriverKartasSummary(driverId){
  const id = String(driverId || '').trim();
  if(!id) throw new Error('driverId is required');
  const r = await apiFetch(`/api/karta/drivers/${encodeURIComponent(id)}/kartas/summary`, {method:'GET'});
  if(!r.ok) throw new Error(r.body?.message || `HTTP ${r.status}`);
  return r.body;
}
export async function apiGetKartaSettlementHistory(rowId){
  const id = String(rowId || '').trim();
  if(!id) throw new Error('rowId is required');
  const r = await apiFetch(`/api/karta/settlements/${encodeURIComponent(id)}/history`, {method:'GET'});
  if(!r.ok) throw new Error(r.body?.message || `HTTP ${r.status}`);
  return r.body;
}

// ── Financial Ledger & Balances (full migration) ───────────────────────────
export async function apiGetDriverBalance(driverId){ const r=await apiFetch(`/api/financial/drivers/${encodeURIComponent(String(driverId))}/balance`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetDriverLedger(driverId){ const r=await apiFetch(`/api/financial/drivers/${encodeURIComponent(String(driverId))}/ledger`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetVehicleBalance(vehicleId){ const r=await apiFetch(`/api/financial/vehicles/${encodeURIComponent(String(vehicleId))}/balance`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetVehicleLedger(vehicleId){ const r=await apiFetch(`/api/financial/vehicles/${encodeURIComponent(String(vehicleId))}/ledger`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetVehicleMonthlyReport(vehicleId, monthKey){ const r=await apiFetch(`/api/financial/vehicles/${encodeURIComponent(String(vehicleId))}/monthly-report/${encodeURIComponent(String(monthKey))}`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetOfficeBalance(officeId){ const r=await apiFetch(`/api/financial/offices/${encodeURIComponent(String(officeId))}/balance`, {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateManualVehicleBalanceEntry(payload){ const r=await apiFetch('/api/financial/manual-vehicle', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateVehicleMaintenanceEntry(referenceId, payload){ const r=await apiFetch(`/api/financial/manual-vehicle/${encodeURIComponent(String(referenceId))}`, {method:'PUT', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteManualVehicleBalanceEntry(referenceId){ const r=await apiFetch(`/api/financial/manual-vehicle/${encodeURIComponent(String(referenceId))}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateManualOfficeBalanceEntry(payload){ const r=await apiFetch('/api/financial/manual-office', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteManualOfficeBalanceEntry(referenceId){ const r=await apiFetch(`/api/financial/manual-office/${encodeURIComponent(String(referenceId))}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiCreateManualDriverBalanceEntry(payload){ const r=await apiFetch('/api/financial/manual-driver', {method:'POST', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateManualDriverBalanceEntry(referenceId, payload){ const r=await apiFetch(`/api/financial/manual-driver/${encodeURIComponent(String(referenceId))}`, {method:'PUT', body: JSON.stringify(payload)}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiDeleteManualDriverBalanceEntry(referenceId){ const r=await apiFetch(`/api/financial/manual-driver/${encodeURIComponent(String(referenceId))}`, {method:'DELETE', body: JSON.stringify({})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiSetReceiptRowPaymentStatus(rowId, targetStatus){ const r=await apiFetch(`/api/financial/receipt-rows/${encodeURIComponent(String(rowId))}/payment-status`, {method:'POST', body: JSON.stringify({target_status: targetStatus})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiUpdateDriverKartaSettlementPrice(rowId, value){ const r=await apiFetch(`/api/financial/receipt-rows/${encodeURIComponent(String(rowId))}/settlement-price`, {method:'PUT', body: JSON.stringify({value})}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }
export async function apiGetLedgerIntegrity(){ const r=await apiFetch('/api/financial/diagnostics/ledger-integrity', {method:'GET'}); if(!r.ok) throw new Error(r.body?.message||`HTTP ${r.status}`); return r.body; }

// For testing: allow injection of fetch mock via globalThis
export const _testOnly = {
  buildHeaders,
};
