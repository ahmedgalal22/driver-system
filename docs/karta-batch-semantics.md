# Karta Batch Settlement — SQLite Semantics (preserves original business semantics)

Source: `drievrsystem/financial.js:2153-2248` `FinancialService.createKartaSettlementBatch(driverId, rowIds)` → `server/routes/karta.js:386 POST /api/karta/settlements/batch`
Callers: `drievrsystem/entities.js:1068` `_settleUnsettledKartasBatch` (Driver Details → تسوية عام)
Test oracle: `tests/karta-batch-settlement.test.js` (SQLite) — original harness was `drievrsystem/tests/karta-batch-settlement/run.mjs` (IndexedDB, archived)

## 1. Input selection & validation (pre-transaction)
- `driverId` trimmed non-empty string else throw `driver_id is required.`
- `rowIds` must be Array length>0 else throw `row_ids must contain at least one row.`
- Each `rowId` trimmed non-empty else throw `every row_id is required.`
- Duplicate detection: `new Set(normalizedRowIds).size !== length` → throw `duplicate row_id in batch input.` (400, before DB transaction, no partial write)

## 2. Duplicate handling
- Duplicate `row_id` in same batch **rejected** (400) — never written. Original test `DUPLICATE` proves rollback leaves no Karta legs, creation deposit intact.

## 3. Missing/null/zero settlement prices — skipped
- `_readDriverSettlementPriceCents(row.driver_settlement_price)`:
  - `null/undefined/blank` → `null` → **skipped** (pushed to `skippedRowIds`)
  - `0` → `0` → **skipped**
  - Negative → throw `must not be negative.` (rollback entire batch, see §6)
  - Non-finite/non-integer → throw
- Original batch: `if (priceCents===null || priceCents===0) skippedRowIds.push(rowId); continue;`
- Test: `B=0, BLANK=null` settles 0/2 → `settled_count 2/4, total 800` (500+300), `skipped` contains B/BLANK, no Karta legs for them.

## 4. Already-settled rows — skipped
- `activePayment = activeEntries.find(entry=>entry.type==='driver_karta_payment')` (any active driver leg)
- If found → **skipped** (idempotent, never duplicate)
- Test: `ALREADY` single-settled then batch `[ALREADY,FRESH]` → `settled_count 1, skipped includes ALREADY`, ALREADY leg count unchanged (2), FRESH gets 2.

## 5. Partial/orphaned/duplicate/inconsistent
- `activeCharge = find(entry=>entry.effect==='karta_settlement_charge')`
- If `activePayment` exists → **skip** (covers partial driver-only, duplicate, inconsistent with driver leg)
- If `activeCharge` without `activePayment` (orphan vehicle-only) → **throw** `has an active vehicle settlement charge without an active driver settlement.` → entire batch rolled back (all-or-nothing for orphan)
- Exact-pair validation in SQLite must handle `is_reversed` integer 0/1 (single already does `===0||===false`); batch reuses same filter.

## 6. Missing/inactive vehicles & driver mismatches — all-or-nothing reject
- `row.driver_id !== driverKey` → throw `does not belong to the selected driver.` (rollback entire batch)
- `row.vehicle_id` empty → throw `requires an active vehicle.`
- Vehicle not found via `vehiclesById` → throw `vehicle for Karta row ... not found or inactive.` (rollback)
- Driver not found via `drivers.find` → throw `driver not found.` (rollback)
- Negative persisted price → throw (rollback)
- Missing row → throw `Karta row ... not found.` (rollback)
- All validation inside single `BEGIN IMMEDIATE` SQLite transaction — reads via `SELECT` then `INSERT` of ledger legs.

## 7. All-or-nothing vs partial success
- **Partial success permitted** for skipped rows (null/0 price, already-settled) — batch commits eligible rows, returns `skipped_row_ids`.
- **All-or-nothing for validation/rejection** — any throw (duplicate input, missing row, driver mismatch, orphan charge, missing vehicle, negative price, ledger write failure) rolls back **entire batch**, no partial settlement.
- Simulated ledger write failure on 2nd `add` → `attemptedAdds>=2` → `DB.getAll` unchanged, no partial batch legs.

## 8. Returned result
```js
{
  success:true,
  batch_id: eligible.length ? uuid() : null, // per-batch unique, never reused
  settled_row_ids: eligible.map(rowId),      // order = input order filtered
  skipped_row_ids: [...],                    // null/0 or already-settled
  settled_count: eligible.length,
  total: Money.toDecimal(totalCents),        // sum of settled priceCents
  affected_vehicle_count: Set(eligible vehicle.id).size
}
```
- Empty eligible → `batch_id:null, settled_count:0, total:0, affected_vehicle_count:0` **accepted** (200/201, not rejected)
- Each settled row gets distinct `settlement_group_id` (uuid per row), all rows share same `batch_id` (uuid per batch), `batch_id` never shared across batches.

## 9. Empty eligible batch
- **Accepted**: `basic` with all zero/blank or all already-settled returns success with `batch_id:null`. Not an error.

## Ledger integrity per settled row (preserved)
- Driver leg: `type=driver_karta_payment, effect=null, reference_type=receipt_row, reference_id=rowId, amount=-priceCents, owner_id=row.driver_id, client_type=driver, vehicle_id=row.vehicle_id`
- Vehicle leg: `type=withdraw, effect=karta_settlement_charge, reference_type=receipt_row, reference_id=rowId, amount=+priceCents, owner_id=vehicle.owner_id, client_type=owner, vehicle_id=same`
- Both share per-row `settlement_group_id`, batch shares `batch_id`, `date=todayLocal, applied_at=nowLocal (Cairo)`, notes: driver leg `تسوية عامة للكارتات`, vehicle leg `_kartaVehicleSettlementNote(row)`, timestamps `created_at/updated_at`.

## Transaction boundaries
- Single `BEGIN IMMEDIATE` SQLite transaction for entire batch. Prevents concurrent duplicate: second batch blocks on `BEGIN IMMEDIATE`, sees first batch's committed legs and skips already-settled.

## Concurrency
- Batch+batch and single+batch overlapping rows cannot duplicate: first `BEGIN IMMEDIATE` commits, second sees active legs → skip (or 409 for single).

## No other movements
- No office/treasury/company/receipt-creation/payment-status changes; existing ledger rows untouched.

---
*Documented 2026-11-26 from `drievrsystem/financial.js` and `server/routes/karta.js` for SQLite. Original IndexedDB harness archived.*
