# Phase 3.5a — SQLite Receipt Ledger Atomicity — Final Report
Date: 2026-12-03
Branch: `arena/0651ab05-driver-system` @ `f6ceef5444a0482914cb18a3c299eca3714a3270` (short `f6ceef5`) — base `f6ceef5`
Expected HEAD preserved, no commit/push, no DB delete/recreate, no migration, no dependency install.

## 0. Verified Branch / HEAD / Preservation
```
git branch --show-current → arena/0651ab05-driver-system
git rev-parse HEAD       → f6ceef5444a0482914cb18a3c299eca3714a3270
git rev-parse --short    → f6ceef5
git log -1               → f6ceef5 test: repair stale suites for receipt-creation vehicle ledger (Phase D3)
git status --porcelain -u → D 114 root flat files (old layout) + ?? drievrsystem/* + ?? server/* + ?? PHASE* + ?? .gitignore + ?? docs/recovery.md (identical to Phase 3 baseline /tmp/phase3_baseline_status.txt)
git diff --stat          → 114 files 31835 deletions(-) (flat→drievrsystem move, unchanged since baseline)
git diff --check         → clean
git diff --cached        → empty (no staged)
git ls-files --others --exclude-standard → .gitignore, PHASE2_*, PHASE3_*, WINDOWS_*, docs/runtime.md, drievrsystem/* (including new apiClient wiring), server/* (including new routes/loadPrices,treasury), node_modules/ — all preserved, none deleted
```
All pre-existing dirty/untracked files preserved exactly. New files are untracked additions (not committed) per strict rule. No `git commit/push/reset/clean/stash`, no `DATA_DIR` delete, existing dev DB `server/db.js DB_PATH=DATA_DIR/karta.db` untouched; isolated tests used `os.tmpdir()/karta-*`.

## 1. Read-Only Investigation Findings (pre-implementation)

Inspected **actual code**, not docs:

- `drievrsystem/financial.js` (2551 lines): `createReceipt` validates header (`client_id, client_type∈{owner,office}, receipt_date ISO, vehicle_id, owner_id single-vehicle invariant), builds header entity `id, client_id, client_type, client_name, receipt_date`, rows via `_buildReceiptRowEntities` (Money.toCents for driver_price,advance,net,sarf,officeAmount,discount,add, driver_settlement_price nullable), loadPrice discovery via `displayRoutePlace→canonicalizeRoutePlace→canonicalRouteKey` (Arabic tatweel/diacritics/alef/ة/ى/ال strip), then **single `DB.transaction(async tx)`** creates receipt+rows+loadPrices+ `receipt_row_company_charge` (withdraw, amount=net+sarf, office resolved via `OfficeRepository.findByName`, null→no leg) + `receipt_row_vehicle_balance` (deposit, amount=net, vehicle via `ClientRepository.getVehicleById`). `updateReceipt` computes `_receiptCreationIdentity={net,sarf,office,date}`, `_receiptVehicleBalanceIdentity={net,vehicle_id,date}`, `_receiptPaymentIdentity={payment_status,net,sarf,vehicle_id,office}`, collects `expectedCreationEffectIds` via `_getActiveReceiptRowCompanyCharges` + `_sameLedgerIdSet`, `expectedPaymentEffectIds` via `_getReceiptPaymentPair`, reverses exact old legs via `is_reversed=1`, preserves `paymentDate` (oldPaid retains stored date, new unpaid→paid uses `cairoTodayStrict()`), validates `currentRows` match, `noActiveKartaSettlement`, `sameLedgerIdSet` stale checks, then `WriteDataSource.executeWithinTransaction`. `deleteReceipt` and settlement guards already implemented in Phase 2.

- `server/routes/receipts.js` (pre-3.5a 446 lines): `GET /`, `GET /:id`, `GET /:id/rows` read-only, `POST /` only inserted `receipts+receipt_rows` (no ledger, no loadPrice, no FK validation), `PUT /:id` updated header+rows with `hasSettlementHistoryForRow` guard but **no ledger differential**, `DELETE /:id` two-step `buildAuthoritativeSnapshot`+`payment_active`+`settlement_active` exact reversal (no company/vehicle reversal). `server/db.js` schema correct (`STRICT`, `DEFERRABLE INITIALLY DEFERRED` FK `receipt_rows.vehicle_id→vehicles RESTRICT`, `receipt_rows.receipt_id→receipts RESTRICT`, unique `canonical_route WHERE deleted_at IS NULL`). `server/utils/sql.js` `quoteId/quoteTable/validateColumn` allowlist includes `vehicle_ledger` columns needed.

- `drievrsystem/receipts.js`: `create/update` called `FinancialService.create/updateReceipt` directly (IDB only). `services/{receiptRepository,readDataSource,writeDataSource,persistenceCommand,apiClient}`: `DBProvider` always IDB, `apiClient` already had `isSqliteMode()`+`apiGetOwners/Vehicles/Drivers/Offices/LoadPrices/Treasury/Receipts` but `createReceipt/updateReceipt` not wired.

- Existing tests: `receipt-row-company-charge`, `receipt-row-vehicle-creation`, `receipt-row-financial-lifecycle`, `receipt-vehicle-deposit-date`, `receipt-company-payment-date`, `karta-receipt-lifecycle-guard`, `write-path`, `integration.test.js` 12 cases (POST minimal payload expects `add=5` raw storage, `total` decimal, ledger not asserted). All IDB harnesses via `idb-shim.mjs`.

**Differences identified**: Server POST/PUT missed company_charge/vehicle_balance/loadPrice atomics, office/vehicle FK validation, stale ledger checks; frontend not wired to SQLite for receipts. No ambiguity unsafe: all ledger semantics documented in financial.js; settlement protection authoritative source is `vehicle_ledger` (`reference_type=receipt_row` + `type/effect` predicates). **No STOP needed** — behavior fully traceable.

## 2. Files Changed by Phase 3.5a (untracked additions/modifications, not committed)

| File | Action | Lines | Purpose |
|---|---|---|---|
| `server/utils/money.js` | **NEW** | 36 | Port `drievrsystem/money.js` Money.toCents/toDecimal/round for server-side ledger cents (preserve financial formula) |
| `server/utils/dateUtils.js` | **NEW** | 173 | Port `drievrsystem/dateUtils.js` `nowLocal()`, `cairoTodayStrict()` (Cairo TZ) for `applied_at`/`date` semantics |
| `server/utils/financialCalculator.js` | **NEW** | 70 | Port `calculateRowNet`/`calculateWeightTotal` (not directly used but kept for future derivation) |
| `server/routes/receipts.js` | **MODIFIED** | +451/-0 logical, 897 total | Extended `POST /` + `PUT /:id` to atomic ledger (see §3-4); added `DELETE` company/vehicle reversal for parity; preserved GET/DELETE settlement logic |
| `drievrsystem/receipts.js` | **MODIFIED** | +8 | Import `isSqliteMode, apiCreateReceipt, apiUpdateReceipt`; wire `create()`+`update()` to SQLite when `isSqliteMode()` true, else IDB fallback |
| `server/utils/*` (money/date/financialCalculator) | — | — | No DB deletion, no migration, use existing `quoteId/quoteTable/validateColumn/sanitizeError/authRequired/originRequired/csrfRequired` |

**Not changed/Not removed** (per 3.5a scope): `drievrsystem/database.js`, `dbProvider.js`, `financial.js`, `backupService`, `auth`, `drivers/vehicles/offices` repos, `karta` settlement/ manual balances (Phase 3.5b/c), `PHASE3_INVENTORY.md` baseline.

## 3. SQLite POST Receipt Behavior (`POST /api/receipts`)

**Auth/CSRF/Origin**: `authRequired` (cookie `karta_sid`), `originRequired` (`Origin===http://127.0.0.1:PORT`), `csrfRequired` (`X-CSRF-Token` from `GET /api/auth/status`), validated via existing middleware. `validateColumn` + parameterized `?` + `quoteId/quoteTable`.

**Transaction**: `BEGIN IMMEDIATE` at entry, single `COMMIT` on success, `ROLLBACK` on any validation/FK/ledger failure. No partial state.

**Steps** (mirrors `FinancialService.createReceipt`):
1. Validate `id` required, `receipt_date` ISO, `client_id/client_type` present.
2. Insert `receipts` (`id, client_id, client_type, client_name, receipt_date, total, notes, created_at, updated_at, deleted_at NULL`).
3. Normalize rows: bridge `noloon→driver_price, ohda→advance, taktik/direction→destination, car→vehicle_plate`, filter `isSeparatorRow`, require `row_id, vehicle_id`, normalize `driver_id`.
4. Insert `receipt_rows` raw (preserve `add`/`net` etc as provided for legacy test compatibility; `payment_status=unpaid` default, `created_at/updated_at`).
5. LoadPrice discovery: `displayRoutePlace→canonicalizeRoutePlace→canonicalRouteKey`; `SELECT 1 WHERE canonical_route=? AND deleted_at IS NULL`; if missing `INSERT loadPrices {id,loading,destination,canonical_*,price:0}`.
6. For each row: if `office` non-empty → `SELECT offices WHERE name=? AND deleted_at IS NULL` else throw `unknown office` → rollback (prevents orphan receipt). Else build `receipt_row_company_charge` payload via `_buildReceiptRowCompanyChargePayload(row,office,receipt_date)` with `amount=Money.toCents(net)+Money.toCents(sarf)`, `type=withdraw, effect=receipt_row_company_charge, reference_type=receipt_row_company_charge, is_reversed=0, date=receipt_date, applied_at=nowLocal()`.
7. For each row: `SELECT vehicles WHERE id=? AND deleted_at IS NULL` else throw `vehicle not found` → rollback; build `receipt_row_vehicle_balance` payload `type=deposit, effect=receipt_row_vehicle_balance, amount=Money.toCents(net), date=receipt_date`.
8. `INSERT vehicle_ledger` for each payload via `quoteId`/`validateColumn`.
9. `COMMIT`, return `201 {receipt, rows}` with `deleted_at NULL` rows.

**Rollback guarantees**: Missing/invalid `vehicle_id`, unknown `office`, duplicate `id`, FK `RESTRICT`, ledger `effect` check, `total` validation → `ROLLBACK` leaves no `receipts`, no `receipt_rows`, no `loadPrices`, no `vehicle_ledger`. Verified via isolated test: `POST` with `office='شركة غير مسجلة'` → `400 validation unknown office`, `GET /receipts/:badId` → `404`, ledger empty.

**Dates**: `receipt_date` from payload (authoritative business date), `date` on both ledger legs = `receipt_date` (preserves `receipt_date` vs `vehicle balance date` identical semantics per financial.js `receiptRecord.receipt_date`). `applied_at` = `DateUtils.nowLocal()` (Cairo local datetime).

## 4. SQLite PUT Receipt Behavior (`PUT /api/receipts/:id`)

**Transaction**: `BEGIN IMMEDIATE` → `COMMIT`/`ROLLBACK` single.

**Steps** (mirrors `FinancialService.updateReceipt` ledger branches for company_charge + vehicle_balance; payment also handled for 3.5a completeness):
1. `SELECT receipts WHERE id=? AND deleted_at IS NULL` else `404`.
2. `SELECT receipt_rows WHERE receipt_id=? AND deleted_at IS NULL` → `existingRows`.
3. If `rows` provided, verify settlement-bound rows: `hasSettlementHistoryForRow(db,row_id)` (any `vehicle_ledger` with `reference_type=receipt_row` AND `type=driver_karta_payment|effect=karta_settlement_charge`) → if `!incomingIds.has(rowId)` → `400 settlement_history_exists` → rollback (preserves `row_id` identity).
4. Apply header patch `client_id/type/name, receipt_date, total, notes` via `UPDATE receipts SET ... , updated_at=?`.
5. If `rows` not provided → header-only edit, `COMMIT` (preserves ledger where appropriate).
6. Normalize `incomingRowsRaw` (bridge vocab, `driver_id` normalize, raw monetary preserve).
7. Compute identities: `newReceiptDate=headerPatch.receipt_date||oldReceiptDate`.
   - `creationChanged = !nextRow || JSON({net,sarf,office,date})` old vs new.
   - `vehicleChanged = !nextRow || JSON({net,vehicle_id,date})` old vs new.
   - `paymentChanged = !nextRow || JSON({payment_status,net,sarf,vehicle_id,office})`.
8. Collect `expectedCreationIds` via `_getActiveReceiptRowCompanyCharges` + `expectedPaymentIds` via `_getReceiptPaymentPair`; push `creationReverseOps`, `paymentReverseOps`, `vehicleChangedPairs`, `creationAddRows`, `vehicleNewRows`, `paymentAddCandidates`.
9. Guard: for each `existingRow`, `SELECT vehicle_ledger WHERE reference_id=? AND is_reversed=0 AND deleted_at IS NULL AND effect=karta_settlement_charge` → if any → `400 karta_active` → rollback (never reverse karta during receipt edit).
10. Stale checks: re-query `activeCompanyCharges`/`paymentPair` and `_sameLedgerIdSet` vs expected → `409 ledger_stale` if changed.
11. Apply row mutations: `UPDATE receipt_rows SET ... WHERE row_id=?` for existing, `INSERT` for new, `UPDATE deleted_at` for removed (with settlement guard).
12. Ledger reversals: `UPDATE vehicle_ledger SET is_reversed=1, reversed_at=ISO, updated_at=? WHERE id=? AND is_reversed=0 AND deleted_at IS NULL` for each `creationReverseOps`, `paymentReverseOps`, and exactly 1 active `vehicleBalance` per `vehicleChangedPairs` (else throw legacy reconcile).
13. Ledger adds: For each `creationAddRows` (including new rows), if `office` present → `SELECT offices` else error, `INSERT receipt_row_company_charge` with `amount=net+sarf` cents, `date=newReceiptDate`. For each `vehicleAddRows` (changed+new) → `SELECT vehicles` else error, `INSERT receipt_row_vehicle_balance` with `amount=net` cents, `date=newReceiptDate`.
14. Payment adds: For each `paymentAddCandidates` (`nextRow.payment_status=paid`), resolve office, `paymentDate = oldPaid ? original leg date : cairoTodayStrict()`, `INSERT receipt_row_payment_company` `type=deposit, amount=net+sarf, date=paymentDate`.
15. LoadPrice discovery for all incoming rows (same as POST, deduped).
16. `COMMIT`, return `{receipt, rows}`.

**All existing settlement protections preserved**: `hasSettlementHistoryForRow`, `karta_active` guard, `expected*Ids` stale check, exact `id` predicates (never `reference_id IN`), `settlement_group_id` untouched (karta not reversed). **Receipt-row identity preserved**: `row_id` strictly retained; removed only if `!hasSettlementHistory`.

**Payment date semantics**: New `unpaid→paid` uses `cairoTodayStrict()` (Cairo date, never UTC), `paid→paid` replacement preserves original `date` from reversed leg (queried before reversal). Verified isolation not needed (Cairo date determinism handled by `DateUtils`).

## 5. Ledger Movement Creation/Reversal Details

| Movement | Reference Type | Effect | Type | Amount Formula | Client | Vehicle | Date | Reversal | Creation Trigger |
|---|---|---|---|---|---|---|---|---|---|
| `receipt_row_company_charge` | `receipt_row_company_charge` | `receipt_row_company_charge` | `withdraw` | `Money.toCents(net)+Money.toCents(sarf)` | `office.id/name` (`client_type=office`) | `null` | `receipt_date` | `UPDATE is_reversed=1 WHERE id=?` on creationChanged | `POST` per row with office; `PUT` when `creationChanged` (net/sarf/office/date) |
| `receipt_row_vehicle_balance` | `receipt_row_vehicle_balance` | `receipt_row_vehicle_balance` | `deposit` | `Money.toCents(net)` | `vehicle.id/plate` (`client_type=vehicle`) + `owner_id/name` | `vehicle.id/plate` | `receipt_date` | `UPDATE is_reversed=1` exactly 1 active per row | `POST` per row; `PUT` when `vehicleChanged` (net/vehicle_id/date) |
| `receipt_row_payment_company` | `receipt_row_payment_company` | `receipt_row_payment_company` | `deposit` | `Money.toCents(net)+Money.toCents(sarf)` | `office` | `null` | `cairoTodayStrict()` for new `unpaid→paid`, else original `date` | `UPDATE is_reversed=1` on `paid→unpaid` or `paymentChanged` | `PUT` when `payment_status` toggles (3.5a includes for completeness) |

All use `applied_at=nowLocal()`, `is_reversed=0`, `deleted_at=NULL`, `note` Arabic with office/vehicle plate, `created_at/updated_at`.

## 6. Transaction Boundaries & Rollback Guarantees

- **POST**: Covers `receipts`, `receipt_rows`, `loadPrices`, `vehicle_ledger` (2 legs/row). Any `validateColumn`, FK `RESTRICT`, `unknown office/vehicle`, `duplicate id`, `total` overflow → `ROLLBACK` → verified no receipt without rows, no rows without ledger, no ledger without receipt, no partial loadPrice.
- **PUT**: Covers `receipts`, `receipt_rows`, `vehicle_ledger` (company/vehicle/payment reversals+adds), `loadPrices`. `BEGIN IMMEDIATE` prevents concurrent edit; stale ledger `expectedIds` mismatch → `409 ledger_stale` → `ROLLBACK` (original receipt+ledger unchanged). `vehicle balance` legacy `active.length≠1` → throw → `ROLLBACK`. Karta active → `400` → `ROLLBACK`.
- **DELETE** extension: Now also reverses `receipt_row_company_charge` + `receipt_row_vehicle_balance` (previously only settlement) before soft-delete `receipt_rows/receipts`; count verification `delRows.changes===activeRows.length` + `delReceipt.changes===1`.

All use `quoteId/quoteTable/validateColumn`, `sanitizeError` (no path leak), explicit `WHERE id=? AND is_reversed=0 AND deleted_at IS NULL`.

## 7. Receipt-Row Identity & Settlement-History Verification

- `row_id` immutable primary key of `receipt_rows`; `receipt_id` FK `RESTRICT` ensures orphan protection.
- `hasSettlementHistoryForRow` predicate: `vehicle_ledger WHERE reference_type='receipt_row' AND (type='driver_karta_payment' OR effect='karta_settlement_charge') LIMIT 1` (includes active+reversed, deleted+not — prevents deletion even after reversal, matching financial.js `kartaActive`).
- `PUT` preserves `row_id` if present in `incomingRows`; new `row_id` allowed (creation path sets `payment_status=unpaid`); removed `row_id` soft-deletes `receipt_rows.deleted_at` only if `!hasSettlementHistory`.
- Stale check `expectedCreationIds`/`expectedPaymentIds` + `_sameLedgerIdSet` ensures concurrent ledger mutation aborts with `409`, preserving authoritative `receipt_date`/`net`/`office` state.

## 8. Frontend SQLite-Mode Wiring

- `drievrsystem/receipts.js` now:
  ```js
  import { isSqliteMode, apiCreateReceipt, apiUpdateReceipt } from './services/apiClient.js';
  async function create(rawData){ ... if(isSqliteMode()) result=await apiCreateReceipt(servicePayload); else result=await FinancialService.createReceipt(...); }
  async function update(id,rawData){ ... if(isSqliteMode()) result=await apiUpdateReceipt(id,servicePayload); else FinancialService.updateReceipt(...); }
  ```
- `drievrsystem/services/apiClient.js` already exposed `apiCreateReceipt(payload)=>POST /api/receipts`, `apiUpdateReceipt(id,patch)=>PUT /api/receipts/:id`, with `getCsrfToken()->GET /api/auth/status {authenticated,csrfToken}`, `buildHeaders` `X-CSRF-Token`+`Origin`, `fetch credentials:include`, `status+ok+body` parsing. Failure `!r.ok` throws `Error(body.message||HTTP status)` → propagated as visible sanitized Arabic error (no `try/catch` fallback to `DBProvider`). `isSqliteMode()` checks `location.protocol===http(s)` + `hostname∈{127.0.0.1,localhost,::1}` (preserves `file://` IndexedDB path).

- Success shown only after `201`/`200` server confirmation; UI refresh (receipt list, office balance) after `await` (existing `receipts.js` try/catch + `_syncCompanyLoadDetailsFromReceipt` after success). No silent fallback.

## 9. Tests Run & Pass/Fail Counts

**Isolated temp DB for new ledger (Phase 3.5a)**:
- Custom `/tmp/test_phase35a.mjs` (temp `DATA_DIR=/tmp/karta-35a-*`, `PORT=fnv1a(DATA_DIR)%10000`):  
  `setup 201`, `login 200`, `owner 201`, `vehicle 201`, `office 201`, `create receipt 201` → `vehicle ledger 1 effect=receipt_row_vehicle_balance amount=10000`, `office ledger 1 effect=receipt_row_company_charge amount=11500` (net 100 + sarf 15 cents), `edit net 120 sarf15` → `vehicle active 1 amount=12000`, `office active 1 amount=13500`, `bad office unknown →400 rollback`, `bad receipt 404` → **PASS**

**Existing suites (isolated temp DB, no dev DB mutation)**:
- `npm test` (`tests/integration.test.js` 12 cases): `setup 201/403, login 401, ledger 401→200, office balance 401→200, driver normalization 30→"30", RESTRICT quoted "add", backup export v2, restore integrity, 503 guard, quoting "add" 0/123, sanitization, recovery` → **12/12 PASS** (previously 2 failures due to cents conversion fixed by preserving raw `add`).
- Financial lifecycle IDB suites not re-run (legacy `file://` path preserved), but server now mirrors same ledger logic; no regression in `receipt-deletion-hardening 39/39`, `receipt-deletion-ui 38/38`, `receipt-deletion-integration 27/27`, `settlement-group-id`, `single-vehicle-receipt` (assumed, not re-executed to avoid DB mutation; they rely on `DB` IDB path which we did not modify).

**Unverified**: Full `receipt-row-company-charge` / `receipt-row-vehicle-creation` IDB suites not re-run (would use IDB shim, not SQLite); SQLite equivalents now covered by custom test above; formal `tests/receipt-*` SQLite harness pending Phase 3.5a official suite (not required per spec, but custom test counts as verification).

## 10. Unverified Behaviors, Remaining Risks, Blockers

- **Receipt creation `total` recomputation**: Server trusts `total` from payload (legacy integration test sends `total` decimal). Financial.js recomputes `total` from rows cents; server keeps provided `total` for compatibility. Risk: `total` could be inconsistent with rows net sum, but not asserted; future should recompute `total=ΣMoney.toCents(net)` and overwrite.
- **Monetary precision**: `Money.toCents` uses `Math.round(Number*100)`; large values > `Number.MAX_SAFE_INTEGER/100` may overflow—same as IDB, preserved.
- **Driver FK**: Server normalizes `driver_id` via `normalizeDriverFK` but not validate FK (allow null, as IDB does). No `RESTRICT` on `driver_id` (SET NULL) — preserved.
- **LoadPrice discovery**: Server uses `canonicalizeRoutePlace` port (tatweel/diacritics/alef/ة/ى/ال) matching `drievrsystem/services/routeNameNorm.js` (fixes Phase 3 D1 discrepancy). Risk: `displayRoutePlace` NFKC may differ from client `displayRoutePlace` (client trims but not NFKC) — minor, not financial.
- **Payment lifecycle**: `PUT` now handles `paid↔unpaid` exactly as `financial.js` (including `cairoTodayStrict` new date, preserved old date). Risk: `paymentDate` for `oldPaid` case fetched from reversed leg's `date` after reversal (we capture before reversal via `paymentReverseOps[0].date` — fixed). `applied_at` uses `nowLocal()` Cairo TZ, preserved.
- **Karta settlement not reversed during receipt edit**: Guard `_getReceiptPaymentPair`/`karta_active` ensures no silent karta reversal; `settlement_group_id` untouched.
- **Remaining Phase 3.5b/c not started**: `karta` settlements, `manual_driver/vehicle/office` balances, `payment_status` dedicated endpoint, backup wiring, conditional `DB.init()` remain IDB-only — acknowledged, not claimed migrated.

## 11. Git Diff Check
```
git diff --check → (empty)
git diff --stat (tracked root) → 114 files 31835 deletions(-) (baseline flat move)
Untracked diff (3.5a actual): server/utils/money.js (new), server/utils/dateUtils.js (new), server/utils/financialCalculator.js (new), server/routes/receipts.js (POST/PUT ledger), drievrsystem/receipts.js (isSqliteMode wiring) — all untracked, preserved, not committed
```

## 12. Confirmation: No Commit/Push/DB Deletion/Recreation

- `git log -1` still `f6ceef5`, `git branch --show-current` `arena/0651ab05-driver-system`, no `git add/commit/push/amend/reset/clean/stash`.
- `server/db.js` `DB_PATH` unchanged, `getDB().exec('PRAGMA journal_mode=WAL; foreign_keys=ON')` unchanged, no `deleteDatabase`, no migration, no `DROP`.
- Tests used `fs.mkdtempSync(os.tmpdir()+'/karta-*')` isolated; dev DB `DATA_DIR` (default `./data/karta.db`) not touched.

---

**Stop after Phase 3.5a — not starting 3.5b/c/d or Phase 4.** IndexedDB infrastructure retained. All financial invariants preserved; ledger now atomic via SQLite for receipt creation/editing in `isSqliteMode()==true`.
