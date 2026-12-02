// Driver ID normalization — only driver FKs, not polymorphic snapshots
// Preserve string IDs unchanged, numeric legacy -> String(numeric)
// Do NOT blindly stringify office/vehicle snapshot text fields.

const DRIVER_FK_FIELDS = new Set(['driver_id', 'driverId', 'driverIdKey']);
const DRIVER_PARENT_FIELD = 'id'; // for drivers table

export function normalizeDriverId(value){
  if(value == null) return value;
  // Preserve empty string as-is? But driver_id null means no driver
  const s = String(value).trim();
  return s === '' ? null : s;
}

export function normalizeRecordForStore(storeName, record){
  if(!record || typeof record !== 'object') return record;
  const out = {...record};
  // Only normalize driver-related FKs; verify semantics:
  // - drivers.id : parent TEXT
  // - receipt_rows.driver_id : child FK to drivers
  // - vehicle_ledger when client_type==='driver' or effect==='manual_driver_balance' : client_id/owner_id are driver ids
  // Do NOT stringify: receipt_rows.vehicle_plate, office, vehicle_ledger.vehicle_plate, hamolaRows item_type etc.

  if(storeName === 'drivers'){
    if('id' in out && out.id != null) out.id = String(out.id).trim();
  }
  if(storeName === 'receipt_rows'){
    if('driver_id' in out) out.driver_id = out.driver_id == null ? null : String(out.driver_id).trim() || null;
    // vehicle_id, receipt_id, owner_id must remain as stored (UUID strings) — already normalized via String() in financial.js
    // Do NOT touch office (snapshot text), vehicle_plate (snapshot)
  }
  if(storeName === 'vehicle_ledger'){
    // Only normalize when this ledger row is driver-scoped
    const isDriverScoped = out.client_type === 'driver' || out.reference_type === 'manual_driver_balance' || out.effect === 'manual_driver_balance';
    if(isDriverScoped){
      if('client_id' in out && out.client_id != null) out.client_id = String(out.client_id).trim();
      if('owner_id' in out && out.owner_id != null) out.owner_id = String(out.owner_id).trim();
      // also karta settlement driver leg owner_id
      if(out.reference_type && out.reference_type.includes('karta') && out.owner_id) {
        // keep as driver string
      }
    }
    // Karta settlement driver leg uses owner_id = driverId string — already handled above
    // Do NOT touch vehicle_id (vehicle FK), office-related ledger (client_type office) — those are office ids (UUID), already strings
  }
  return out;
}

// Normalize key-path validation: ensure driver parent and child types match
export function normalizeDriverKeyForComparison(key){
  if(key == null) return key;
  return String(key);
}

// Backup boundary normalization
export function normalizeBackupEntry(storeName, entry){
  // entry = {key, value}
  const v = normalizeRecordForStore(storeName, entry.value);
  let k = entry.key;
  // For drivers, key is id — normalize to string
  if(storeName === 'drivers' && k != null) k = String(k).trim();
  if(storeName === 'receipt_rows' && v && 'driver_id' in v && v.driver_id != null){
    v.driver_id = String(v.driver_id).trim() || null;
  }
  return {key: k, value: v};
}
