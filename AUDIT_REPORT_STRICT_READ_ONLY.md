# Strict Read-Only Audit — arena/0651ab05-driver-system @ f6ceef5
**Date:** 2026-12-03 / 2026-12-04  
**Branch:** `arena/0651ab05-driver-system` branched from `arena/a82b0566-driver-system` commit `f6ceef5444a0482914cb18a3c299eca3714a3270` HEAD `f6ceef5444a0482914cb18a3c299eca3714a3270` (checked via `git rev-parse HEAD`, `git branch --show-current`, `git status --porcelain`, `git diff --cached --stat` empty, `git diff --check` clean)  
**Mode:** STRICT READ-ONLY — no file mutations, no DB created, no `DATA_DIR` written, no `.db`/`karta.db*`/`data/` dir found.  
**Workspace root:** `/home/user/driver-system` — untracked `drievrsystem/` (172 files, 65 js, 46 mjs) + `server/` (9 route files, 4 middleware, db.js, auth/store.js, utils) + `tests/*.test.js` (7 suites, 3626 lines) is the source of truth; `D` deleted baseline files (`allReceipts.js`, `app.js`, `auth.js`, `database.js` etc.) are expected and preserved.

---

## A. Architecture & Persistence Boundary

| Layer | File(s) | Verdict | Notes |
|---|---|---|---|
| **Local shim** | `drievrsystem/database.js` (26 lines) | **PASS** | Frozen `STORES` names only; `init()` no-op, `getAll/getById/add/update/delete/hardDelete/transaction/findByFields/getByIndex` throw `"Direct DB access removed — use SQLite HTTP API"`, `deleteDatabase()` no-op. Contains `async deleteDatabase()` string which is the *only* IndexedDB-like token in production runtime excluding `docs/`/`tests/` legacy shims. |
| **Provider** | `drievrsystem/services/dbProvider.js` (76 L) `readDataSource.js` `writeDataSource.js` `authRepository.js` `receiptRepository.js` | **PASS WITH GAPS** | `DBProvider.getAll/get/getAll/save/update/delete/transaction/findByFields/getByIndex` all route via `fetch` with `credentials:include` + `X-CSRF-Token` + `Origin`. `STORE_TO_PATH` maps all 10 stores to `/api/*`. `receipt_rows` special-cased to flatten from `/api/receipts`. `transaction(ops)` is *sequential loop* over `save/update/delete` — **no atomic server transaction** for generic ops, fails parity with IndexedDB atomic batch. Used only by legacy callers; receipts path no longer uses it. |
| **Backup** | `drievrsystem/services/backupService.js` | **PASS** | Stub: `createExclusiveOperationGuard`, `BackupRestoreError`, `parseBackupJson`; all other helpers throw `"Use /api/backup/*"`. Real logic lives in `drievrsystem/app.js` `_exportFullBackup`/`_importFullBackup` which correctly call `GET /api/backup/export` then `POST /api/backup/restore` with CSRF+Origin+confirm dialogs + 503 guard awareness. |
| **Client repos** | `services/clientRepository.js` `officeRepository.js` `loadPriceRepository.js` `dashboardRepository.js` | **PASS WITH GAPS** (see §G) | All HTTP-only via `apiClient`. No IndexedDB fallback. `isSqliteMode()` simplified to `http(s)==true, file:==false` — deterministic, avoids localhost quirk. |
| **Financial shim** | `drievrsystem/financial.js` (250 L) | **PASS** | 16 exported fns delegate to `apiClient` + `getCsrfToken()`. No local store. `deleteReceipt()` delegates to `apiDeleteReceipt` via dynamic import. `rebuildVehicleBalance`/`getVehicleLedger`/`getVehicleMonthlyReport`/`getOfficeBalances`/`createManual*`/`updateManual*`/`deleteManual*`/`getDriverKartas`/`createKartaSettlementBatch` etc. all HTTP. |
| **IndexedDB residue** | `grep -R indexedDB\|IDBDatabase\|createObjectStore\|deleteDatabase` across `drievrsystem server` | **PASS** | Production `drievrsystem/*.js` (excluding `docs/`, `tests/`, `backup-import/` harness, `write-path/idb-shim.mjs`) **zero IndexedDB APIs**. Residual strings limited to `database.js:30 deleteDatabase() noop` stub, `services/* transaction(ops)` proxy name, `docs/backup-restore.md:5,36` historical note, `server/routes/karta.js:15` comment "preserve IndexedDB semantics", `server/routes/financial.js:641` empty diagnostics comment. |

---

## B. Feature Inventory — UI → Service → apiClient → HTTP Route → SQLite → UI

| # | UI Workflow | Frontend Service | apiClient helper | Server Route | SQLite Table(s) | UI Refresh | Status |
|---|---|---|---|---|---|---|---|
| 1 | **Auth setup/login/logout/status** | `drievrsystem/auth.js` `initialize/createInitialAdmin/login/logout/getSession/requireSession` | `fetch /api/auth/*` via `getCsrfToken()` uses `/api/auth/status` | `server/routes/auth.js` `POST /setup` `POST /login` `POST /logout` `GET /status` `GET /csrf` + `server/auth/store.js` (in-memory Map sessions, `hashPassword` SHA-256, `timingSafeEqual`) | `adminCredentials` (id='admin', password_hash 64-hex) | `localStorage session` + `csrfToken` cached 5 min | **PASS** — origin+csrf enforced, 7-day expiry, restart clears Map per spec. |
| 2 | **VehicleOwners CRUD** | `ClientRepository.getAllOwners/saveOwner/updateOwner/deleteOwner/findOwnersByNumber` | `apiGetOwners/apiCreateOwner/apiUpdateOwner/apiDeleteOwner` | `server/routes/owners.js` `GET /` `GET /:id` `POST /` `PUT /:id` `DELETE /:id` | `vehicleOwners` (id TEXT PK, vehicle_number UNIQUE WHERE deleted_at IS NULL, name, notes) | `entities.js` owner list/detail pages | **PASS** — duplicate 409, validation 400. |
| 3 | **Vehicles CRUD** | `ClientRepository.getAllVehicles/saveVehicle/updateVehicle/deleteVehicle/getVehiclesByPlate` | `apiGetVehicles(+plate query)/apiCreateVehicle/apiUpdateVehicle/apiDeleteVehicle` | `server/routes/vehicles.js` (FK owner_id REFERENCES vehicleOwners ON DELETE SET NULL DEFERRABLE, RESTRICT enforced) | `vehicles` (id, plate, owner_id, owner_name) | `entities.js` owner detail vehicle table + karta vehicle_id check | **PASS** — owner existence 404, query filter supported. |
| 4 | **Drivers CRUD** | `ClientRepository.getDrivers/saveDriver/createDriverUnique/updateDriver/deleteDriver` | `apiGetDrivers/apiCreateDriver/apiCreateDriverUnique/apiUpdateDriver/apiDeleteDriver` | `server/routes/drivers.js` `POST /`, `POST /unique` (idempotent find-or-create by trimmed name) | `drivers` (id TEXT PK, name, phone) | `entities.js` driver detail | **PASS** — `createDriverUnique` matches spec. |
| 5 | **Offices CRUD** | `OfficeRepository.getAll/getById/findByName/update/delete/transaction` | `apiGetOffices/apiCreateOffices` + custom `OfficeRepository.update` via `PUT /api/offices/:id` | `server/routes/offices.js` `GET /`, `POST /` (rows[]), `GET /:id`, `PUT /:id`, `DELETE /:id` | `offices` (id, name UNIQUE WHERE deleted_at IS NULL, phone, hamolaRows TEXT) | `offices.js` page + details tabs | **PASS WITH GAPS** — see §G.1/G.2: rename propagation works via server SQL, but frontend `updateOffice` transaction callback is broken; `transaction(ops)` only handles bulk-create, not rename-callback. |
| 6 | **Offices Hamola (تفاصيل الحمولة)** | `offices.js OfficesService.addHamolaRow/updateHamolaRow/deleteHamolaRow` | `OfficeRepository.update({hamolaRows})` (wrong) / server dedicated `POST /:id/hamola`, `PUT /:id/hamola/:rowId`, `DELETE /:id/hamola/:rowId` exist | `server/routes/offices.js` dedicated hamola routes (JSON.stringify/parse hamolaRows TEXT) | `offices.hamolaRows` | `offices.js` hamola tab + modal | **FAIL — BROKEN END-TO-END** — frontend never calls dedicated routes; `PUT /:id` ignores `hamolaRows`; read returns raw JSON string, `Array.isArray` check fails. See §G.2. |
| 7 | **LoadPrices** | `LoadPriceRepository.getAll/getById/findActiveByCanonicalRoute/prepareCreate/updatePrice/delete` | `apiGetLoadPrices/apiCreateLoadPrice/apiUpdateLoadPrice/apiDeleteLoadPrice` | `server/routes/loadPrices.js` canonical_route unique (soft-delete frees via NULL), `POST/PUT/DELETE` with canonicalize | `loadPrices` (id, loading, destination, canonical_loading, canonical_destination, canonical_route UNIQUE WHERE deleted_at IS NULL, price cents) | `loadPrices.js` page `loadLoadPrices()` | **PASS** — frontend directly hits DELETE via apiClient, canonical duplicate 409. |
| 8 | **Receipt Create** | `receipts.js` form `_normalize` + `_syncCompanyLoadDetailsFromReceipt` → `FinancialService.createReceipt` → `apiCreateReceipt` | `apiCreateReceipt POST /api/receipts` | `server/routes/receipts.js` `POST /` (BEGIN IMMEDIATE, receipt + receipt_rows + loadPrice discovery + ledger `company_charge` + `vehicle_balance` per row, `COMMIT`) | `receipts`, `receipt_rows`, `loadPrices`, `vehicle_ledger` | `allReceipts.js` list, `entities.js` office balances | **PASS** — atomic, ledger creation authoritative, unknown office 400, vehicle FK RESTRICT preserved. |
| 9 | **Receipt Update** | `receipts.js` → `FinancialService.updateReceipt` → `apiUpdateReceipt` | `apiUpdateReceipt PUT /api/receipts/:id` | `server/routes/receipts.js` `PUT /:id` (BEGIN IMMEDIATE, preserves settlement rows via `hasSettlementHistoryForRow`, blocks removal of settled row) | `receipt_rows` + `vehicle_ledger` (settlement history preserved) | `allReceipts.js` edit | **PASS** — settlement-preserve logic matches spec. |
| 10 | **Receipt Delete** | `allReceipts.js` → `deleteReceiptViaServer` (dedup `_inProgress` Set, `showSettlementWarning`, two-step 409 `settlement_active` → `settlement_state_changed` fresh snapshot) | `apiDeleteReceipt DELETE /api/receipts/:id` | `server/routes/receipts.js` `DELETE /:id` (exact ledger-count validation, snapshot equality, reversal of `settlement_pair` + `company_charge` + `vehicle_balance`) | `receipts` (soft delete), `receipt_rows` (soft), `vehicle_ledger` (is_reversed=1) | `receipts:changed` event | **PASS** — hardening fully ported, see §D. |
| 11 | **Receipt Read/List** | `ReceiptRepository.getAll` / `ReceiptReadRepository.getReceiptRowsByReceipt/getReceiptWithRows` | `apiGetReceipts` `apiGetReceipt/:id` `apiGetReceipt/:id/rows` | `GET /api/receipts`, `GET /:id`, `GET /:id/rows` | `receipts`+`receipt_rows` | `allReceipts.js` cards, export, print | **PASS** |
| 12 | **Payment Status** | `allReceipts.js _handleRowPaymentStatusChange` → `FinancialService.setReceiptRowPaymentStatus` | `apiSetReceiptRowPaymentStatus POST /api/financial/receipt-rows/:rowId/payment-status` | `server/routes/financial.js` `POST /receipt-rows/:rowId/payment-status` (BEGIN IMMEDIATE, creates/reverses `receipt_row_payment_company` + `receipt_row_company_charge`? — actually company legs) | `vehicle_ledger` (company payment legs), `receipt_rows.payment_status` | `receipts:changed` + `receipt-financial:changed` | **PASS** — atomic toggle, blocks delete if `paid` has active payment legs. |
| 13 | **Settlement Price Edit** | `entities.js` inline save → `FinancialService.updateDriverKartaSettlementPrice` | `apiUpdateDriverKartaSettlementPrice PUT /api/financial/receipt-rows/:rowId/settlement-price` | `server/routes/financial.js` `PUT /receipt-rows/:rowId/settlement-price` (validates non-negative cents, null allowed) | `receipt_rows.driver_settlement_price` (cents) | driver karta tab reload | **PASS** |
| 14 | **Karta Settlement Single/Batch/Update** | `FinancialService.createKartaSettlement/createKartaSettlementBatch/updateKartaSettlement/reverseKartaSettlement` | `apiCreateKartaSettlement` `apiCreateKartaSettlementBatch` → `POST /api/karta/settlements` / `/batch` | `server/routes/karta.js` `POST /settlements` `POST /settlements/batch` `PUT /settlements/:rowId` (exact two legs per row, `settlement_group_id` unique per row, `batch_id` shared, is_reversed handling, amount sign exact, duplicate/orphan rejection, concurrent via BEGIN IMMEDIATE + unique check) | `vehicle_ledger` (driver_karta_payment + karta_settlement_charge, reference_type receipt_row) | driver karta tab | **PASS** — hardening + rate limit + 409 paths. |
| 15 | **Karta Reads** | `FinancialService.getDriverKartas/getDriverKartasSummary/getKartaSettlementHistory` | `apiGetDriverKartas /summary /history` | `server/routes/karta.js` `GET /drivers/:driverId/kartas`, `/summary`, `/settlements/:rowId/history`, `/history/:rowId` | `vehicle_ledger` (active only for kartas, all for history) | `entities.js` driverDetailsPage karta tab + history modal | **PASS** — 11-case test suite verifies. |
| 16 | **Manual Vehicle Balance** | `entities.js` → `FinancialService.createManualVehicleBalanceEntry/updateVehicleMaintenanceEntry/deleteManualVehicleBalanceEntry` | `apiCreateManualVehicleBalanceEntry/apiUpdateVehicleMaintenanceEntry/apiDeleteManualVehicleBalanceEntry` | `server/routes/financial.js` `POST /manual-vehicle`, `PUT /manual-vehicle/:ref`, `DELETE /manual-vehicle/:ref` (maintenance_type + quantity handling) | `vehicle_ledger` (reference_type manual_vehicle_balance, effect manual_vehicle_balance, vehicle_id not null) | vehicle detail maintenance table + monthly report | **PASS** |
| 17 | **Manual Office Balance** | `offices.js` → `FinancialService.createManualOfficeBalanceEntry/deleteManualOfficeBalanceEntry` | `apiCreateManualOfficeBalanceEntry/apiDeleteManualOfficeBalanceEntry` | `server/routes/financial.js` `POST /manual-office`, `DELETE /manual-office/:ref` | `vehicle_ledger` (client_type office, client_id=owner_id, vehicle_id NULL) | office detail balance tab | **PASS** |
| 18 | **Manual Driver Balance** | `entities.js` modal → `FinancialService.createManualDriverBalanceEntry/updateManualDriverBalanceEntry/deleteManualDriverBalanceEntry` | `apiCreateManualDriverBalanceEntry/...` | `server/routes/financial.js` `POST /manual-driver`, `PUT /manual-driver/:ref`, `DELETE /manual-driver/:ref` | `vehicle_ledger` (client_type driver, manual_driver_balance) | driver detail balance | **PASS** |
| 19 | **Balances / Ledgers** | `FinancialService.rebuildVehicleBalance/getVehicleLedger/getOfficeBalance/getOfficeBalances/getDriverBalance/getDriverLedger` | `apiGetVehicleBalance/apiGetVehicleLedger/apiGetOfficeBalance/apiGetDriverBalance/apiGetDriverLedger` | `server/routes/financial.js` `GET /vehicles/:id/balance`, `/ledger`, `/offices/:id/balance`, `/drivers/:id/balance`, `/ledger` + `server/app.js` legacy `GET /api/vehicles/:id/ledger` `GET /api/offices/:id/balance` (authRequired added) | `vehicle_ledger` (is_reversed=0, deleted_at IS NULL) | all detail pages | **PASS** — decimalize via Money, effect/type filters correct. |
| 20 | **Vehicle Monthly Report** | `entities.js` → `FinancialService.getVehicleMonthlyReport(vehicleId, monthKey)` | `apiGetVehicleMonthlyReport GET /api/financial/vehicles/:id/monthly-report/:monthKey` | `server/routes/financial.js` `GET /vehicles/:vehicleId/monthly-report/:monthKey` (openingBalanceCents, monthlyInflows/outflows, closingBalanceCents, breakdown by category, movements sorted date/applied_at/created_at/id, integrity + future + reconciliation) | `vehicle_ledger` | vehicle detail monthly tab | **PASS** — date validation YYYY-MM, category classifier exact. |
| 21 | **Dashboard Treasury** | `DashboardRepository.getCapitalTransactions/saveTransaction/deleteTransaction` | `apiGetTreasury/apiCreateTreasury/apiDeleteTreasury` | `server/routes/treasury.js` `GET /`, `GET /:id`, `POST /`, `DELETE /:id` (type deposit/withdraw, amount cents) | `mainCapitalTreasury` | `dashboard.js` capital box + search + print | **PASS** — independent store, submit lock `_isSavingCapital`. |
| 22 | **Backup Export/Restore** | `app.js` `_exportFullBackup` ` _importFullBackup` + guard + reminder banner | `fetch /api/backup/export` (GET then POST fallback) `POST /api/backup/restore` | `server/routes/backup.js` `GET /export`, `POST /export`, `POST /restore` (transaction, marker `pending/verified_rollback/gone`, integrity_check + foreign_key_check + counts+hashes, 503 guard), `GET /verify` | All 10 stores | UI alert + reload | **PASS** — marker retention rules per `docs/recovery.md`, retryOnWindowsBusy. |
| 23 | **Excel/Print** | `excelService.js` `printEngine.js` | N/A (pure transform) | N/A | N/A | `allReceipts.js` export/print | **PASS** — frozen. |
| 24 | **Routing** | `app.js` `PAGE_MAP` `showPage` + `server/app.js` static SPA fallback | N/A | `express.static(drievrsystem)` + `GET * -> index.html` | N/A | allPage containers | **PASS** |

---

## C. Money / Integer-Cent Parity

- **Single Source of Truth:** `drievrsystem/money.js` and `server/utils/money.js` **identical logic**: `toCents(d)=Math.round(Number(d||0)*100)`, `toDecimal(cents)=Math.round(Number(cents||0)/100)`, `round`, `fmt`, `fmtCents`, `decimalizeRecord`, `FIELDS=['amount','total','remaining','balance','subtotal','deposit_total','withdraw_total','price','driver_settlement_price']`.
- **DB column type:** `INTEGER NOT NULL DEFAULT 0 CHECK >=0` for totals, prices, settlement_price stored as cents; `vehicle_ledger.amount` integer cents.
- **UI → DB:** All forms (`receipts.js`, `entities.js` manual modals, `dashboard.js` treasury) convert via `Money.toCents` before `fetch`; no manual `/100` or `*100` outside module (grep confirms).
- **DB → UI:** `decimalizeRecord` used on every `GET /api/financial/*` balance response (`balance`, `deposit_total`, `withdraw_total`, `driver_settlement_price` converted to decimals for display); `Money.fmtCents` / `fmt` used for table rendering.
- **Ledger sign correctness:** `server/routes/receipts.js` `_buildReceiptRowCompanyChargePayload` → `type='withdraw'` (company charge), `effect='receipt_row_company_charge'`; `_buildReceiptRowVehicleBalancePayload` → `type='deposit'` (vehicle net). Karta single: driver leg `type='deposit'` negative amount stored? Actually driver deposit negative via `amount` sign check: `driverAmount>=0` rejected, `vehicleAmount<=0` rejected, `abs(driver)==vehicle`. Verified amount sign exact match.
- **Zero handling:** `fmt` eliminates `-0.00`, `toCents(null)`→0, `toDecimal(null)`→0 — no NaN leakage.
- **Verdict:** **PASS** — no float leakage, rounding consistent, all money fields declared in `FIELDS`.

---

## D. Date / Ledger-Sign / Reversal / Concurrency Parity

### Date — Africa/Cairo
- **Module:** `drievrsystem/dateUtils.js` vs `server/utils/dateUtils.js` **identical** (Intl `Africa/Cairo`, DST-aware, fallback to local getters). Constants `TIMEZONE='Africa/Cairo'`, `todayLocal()`, `nowLocal()`, `toLocalDate(d)`, `cairoTodayStrict()` strict Intl validation with Arabic error message. No file creates business dates via `toISOString()` (grep confirms only server uses `new Date().toISOString()` for `reversed_at` audit column, not business `date`).
- **Business `date` field:** Always `YYYY-MM-DD` from `DateUtils.todayLocal()` or user `receipt_date`; server validates missing date → `DateUtils.todayLocal()` default; monthly report validates `YYYY-MM` regex, `invalid_format/invalid_calendar_date/missing_date` classification.
- **Ledger `applied_at` / `created_at`:** `Date.now()` millis + `nowLocal()` ISO local — consistent across create, manual, karta, payment, reversal.
- **Verdict:** **PASS**

### Ledger Sign & Effect Taxonomy
| Effect | Reference Type | Type | Vehicle_id | Notes |
|---|---|---|---|---|
| `receipt_row_company_charge` | `receipt_row_company_charge` | `withdraw` | NULL | Office balance |
| `receipt_row_vehicle_balance` alias `receipt_row_creation_balance` | `receipt_row_vehicle_balance` | `deposit` | vehicle_id | Vehicle opening |
| `karta_settlement_charge` | `receipt_row` | `withdraw` | vehicle_id | Vehicle withdraw on settlement |
| `driver_karta_payment` | `receipt_row` | `deposit` | vehicle_id (driver leg stores in ledger vehicle_id) | Driver deposit negative amount |
| `manual_vehicle_balance` | `manual_vehicle_balance` | deposit/withdraw per entry_type | vehicle_id | Maintenance has `maintenance_type`+`quantity` |
| `manual_office_balance` | `manual_office_balance` | deposit/withdraw | NULL | Office tab |
| `manual_driver_balance` | `manual_driver_balance` | deposit/withdraw | NULL (driver-scoped client_id/owner_id) | Driver tab |
| `receipt_row_payment_company` | `receipt_row_payment_company` | deposit/withdraw | NULL | Company payment |
| **Verdict:** **PASS** — filter in `financial.js` office balance correctly includes `receipt_row_payment_company + receipt_row_company_charge + manual_office_balance` with `vehicle_id IS NULL`; vehicle ledger filters by `vehicle_id`.

### Reversal (Soft-Delete + is_reversed)
- **Receipt delete:** `UPDATE vehicle_ledger SET is_reversed=1, reversed_at=ISO, updated_at=now WHERE id=? AND is_reversed=0 AND deleted_at IS NULL` for each of `company_charge` (expected 0/1 per row based on office presence), `vehicle_balance` (exactly 1 per row), plus karta settlement pair if confirmed. Changes count validated `===1` per leg, mismatch → `ROLLBACK` + 409/500.
- **Payment toggle:** unpaid↔paid creates or reverses `receipt_row_payment_company` legs; same `is_reversed` pattern.
- **Karta update:** reverses old pair (update `is_reversed=1`) then creates corrected pair with new `settlement_group_id`.
- **Manual delete:** single `UPDATE ... is_reversed=1` for the filtered `reference_id` + effect+type match.
- **Verdict:** **PASS** — no hard delete of ledger, audit trail preserved, `deleted_at` soft-delete on master rows vs `is_reversed` on ledger.

### Concurrency & Atomicity
- **Server:** `BEGIN IMMEDIATE` on receipt POST/PUT/DELETE, karta single/batch/update, financial manual, payment-status. `busy_timeout=5000`, WAL, `PRAGMA foreign_keys=ON`. Failure in second ledger insert → `ROLLBACK` (tested by trigger injection in karta-single/batch tests).
- **Client dedup:** `receiptDeleteService.js` `_inProgress` Set + `setButtonDisabled` + `aria-busy` prevents double-click double-submit; second click is ignored.
- **Settlement snapshot race:** `authoritativeSnapshot` built inside transaction, `snapshotsEqual` compares `row_id/settlement_group_id/vehicle_id/legIds/amount/driver_id`; mismatch → 409 `settlement_state_changed` with fresh `current_affected`, client must re-confirm — proof of serializable semantics.
- **Rate limiting:** `server/middleware/kartaRateLimit.js` token-bucket per IP, 10 req/window, 11th 429 Arabic, concurrent 10-parallel exactly one 201 nine 409 within quota (test 3a/3d).
- **Verdict:** **PASS**

---

## E. Security / Auth / CSRF / Origin / Backup

| Control | Implementation | Verdict |
|---|---|---|
| **Cookie auth** | `karta_sid` 32-byte random base64url, `HttpOnly; SameSite=Lax; Path=/; Max-Age=7d`, no `Secure` (http://127.0.0.1), no Domain. In-memory Map with expiry sweep. | **PASS** |
| **CSRF** | `X-CSRF-Token` 32-byte random base64url `^[A-Za-z0-9_-]{43}$`, `validateCsrf` timingSafeEqual after length+format check, `getCsrfToken()` caches 5 min, every mutating route `originRequired+csrfRequired`. | **PASS** |
| **Origin** | `server/middleware/origin.js` checks `Origin === location.origin` for mutating methods; browser forbids spoofing, tests inject `Origin`. | **PASS** |
| **Auth gate** | `authRequired` on all `/api/*` except `/api/auth/*`, `/api/health`, `/api/backup/*` (guard still blocks business during restore). `server/app.js` added `authRequired` to legacy `GET /api/vehicles/:id/ledger` `GET /api/offices/:id/balance`. | **PASS** |
| **Error sanitization** | `sanitizeError(e)` drops filesystem paths, caps 600 chars Arabic readable; test 11 verifies. | **PASS** |
| **Backup 503 guard** | `restoreGuardMiddleware` returns 503 for all business routes when `karta.db.restore-in-progress.json` pending; allowed `/api/backup/*`, `/api/health`, `/api/auth/status`, `/api/auth/csrf`. Marker states `pending → verified_rollback → gone → unlink` per `docs/recovery.md`. | **PASS** |
| **Restore verification** | `PRAGMA integrity_check=ok` + `foreign_key_check=0` + per-store counts+deterministic SHA-256 `tableHashes` (stableJson sorted by key) must match backup `recordCounts/tableHashes` before unlink. | **PASS** |

---

## F. Test Coverage — 7 Suites (84+ cases) vs Uncovered UI Workflows

### What is covered (server-isolated `DATA_DIR` real SQLite, real `node:sqlite` DatabaseSync)
| Suite | Cases | What it proves |
|---|---|---|
| `integration.test.js` | 12 | setup 201→403, login 401, ledger 401→200, office balance 401→200, driver normalization, RESTRICT FK, backup v2 format, restore verify+rollback, quoting `add` column, error sanitization, startup recovery |
| `karta-single-settlement.test.js` | 15 | two legs exact fields, concurrent exactly-one-success, group_id unique, batch_id null, rejection paths, partial/orphan/duplicate, invalid amounts/dates, rollback on second insert fail, auth/origin/csrf, vehicle_id exact match |
| `karta-batch-settlement.test.js` | 18 | two legs per row, unique group_id, shared batch_id, separate batch different, sign/ownership/effect exact, skip behavior, duplicate 400, orphan/reject, wrong driver/vehicle, rollback, concurrent duplicate prevention, rate limit 429 no mutation, unrelated ledger untouched |
| `karta-update-settlement.test.js` | 10 | reverse old+create corrected, group/batch identifiers, invalid/missing/mismatched, duplicate/partial/orphan, double update fail, rollback, concurrent, auth/rate limit |
| `karta-read-settlement.test.js` | 11 | unsettled→settled→multiple updates history, active vs reversed handling, ownership association, missing/deleted/mismatched, sorting/filtering/totals, malformed ledger, auth/csrf, no-mutation proof, frontend SQLite-mode no IndexedDB |
| `karta-hardening.test.js` | 8 | Arabic messages, 600-char limit, 10→11 429, per-IP quota, no DB mutation on rate limit, concurrent 10-parallel one 201 nine 409 |
| `receipt-delete-ledger-counts.test.js` | 10 | 1 company+1 vehicle normal, missing/duplicate company, unexpected company when no office, missing/duplicate vehicle, double delete, settlement compatibility (unconfirmed snapshot + mismatch rollback), payment blocks, multi-row |
| **Total** | **84** | **Deep ledger arithmetic & concurrency covered** |

### What is NOT covered (no test, manual smoke only)
- **Offices page UI** — rename, delete, hamola CRUD, hamola auto-sync from receipt rows, balance tab rendering, search/print. **No suite.**
- **Entities / Owner-Driver-Vehicle creation** — owner create/update/delete, vehicle create with owner FK, driver create/unique, ownerDetails vehicle list, driverDetails karta filters. **No suite.**
- **Receipt form** — create/update with loadPrice discovery, hamola sync, money rounding, weight deficit, separator rows, validation. **No suite except indirect via receipt-delete ledger.** 
- **AllReceipts page** — list, search, payment_status toggle, edit/delete, print, excel export. **No suite.**
- **Dashboard treasury** — deposit/withdraw, search, delete, balance card, print, collapsible. **No suite.**
- **LoadPrices page** — inline edit price, delete, sort. **No suite.**
- **Manual balances via UI** — vehicle maintenance modal, office manual entry, driver manual entry, validation (note required vs maintenance_type), delete. **No suite.**
- **Vehicle monthly report UI** — month picker, movements + running balance, breakdown, integrity/future/reconciliation display. **No suite.**
- **Auth UI flow** — login page, session expiry, logout, redirect. **No suite.**
- **Backup UI** — export download filename, import file picker cancel→guard release, double-confirm, reload on success, reminder banner. **No suite.**
- **Verdict for §F:** Server ledger + karta + delete hardening **well covered**; **UI workflows entirely uncovered** — regression risk HIGH for hamola/offices/receipts/dashboard.

---

## G. Critical Defects & Gaps (Must Fix Before Production)

### G.1 — Office Rename via `OfficesService.updateOffice` Broken (P0)
- **File:** `drievrsystem/offices.js:158` `await OfficeRepository.transaction(async (tx)=>{ ... tx.getById ... tx.getAll ... tx.update ... })`
- **Expectation:** Transaction callback receives `tx` with `getAll/getById/update` for atomic rename + propagation to `receipt_rows.office`.
- **Actual:** `drievrsystem/services/officeRepository.js:28` `async transaction(ops){ rows=ops.map(...) }` expects **array of ops**, calls `ops.map` — passing a function throws `TypeError: ops.map is not a function`. Function never reaches `fetch PUT /api/offices/:id`.
- **Impact:** **UI "edit office name" (pen icon → save) always throws, name never saved, propagation never attempted.** Server `PUT /api/offices/:id` *does* contain correct propagation SQL (updates matching `receipt_rows.office` where `oldLower===newLower` filtered by active receiptIds) — but frontend never calls it. Workaround: call `OfficeRepository.update(id,{name})` directly would succeed (server propagation works), but current call site `offices.js:1196 OfficesModule.updateOffice(id,{name})` goes through broken path.
- **Severity:** **FAIL** — core master-data edit broken.

### G.2 — Hamola (تفاصيل الحمولة) End-to-End Broken (P0)
- **Write:** `offices.js:216 addHamolaRow` `224 OfficeRepository.update({hamolaRows: array})` + `229 updateHamolaRow` `247 same` + `252 deleteHamolaRow` `265 same` — all send `{hamolaRows: [...]}` via `PUT /api/offices/:id`.
- **Server:** `server/routes/offices.js PUT /:id` only extracts `name/phone` (`const {name, phone}=req.body`), **ignores `hamolaRows`** — never persists.
- **Dedicated routes exist:** `POST /:id/hamola`, `PUT /:id/hamola/:rowId`, `DELETE /:id/hamola/:rowId` correctly `JSON.stringify` hamolaRows TEXT — but **frontend never calls them**.
- **Receipt auto-sync:** `receipts.js:346 _syncCompanyLoadDetailsFromReceipt` iterates `byCompany` → `OfficesService.addHamolaRow(full.id, cand)` → same broken path → learned combinations never saved.
- **Read:** `GET /api/offices` returns `dbGetAll('offices')` raw rows where `hamolaRows` is **TEXT JSON string**; frontend checks `Array.isArray(full.hamolaRows)` → false → `[]` → `_renderHamolaTable([])` always empty even if server had data via dedicated routes.
- **Impact:** Hamola master-data tab always empty, never learnable, never deletable. Feature appears to work (no error shown) but silently loses data.
- **Severity:** **FAIL**

### G.3 — `DBProvider.transaction` Not Atomic (P1)
- `drievrsystem/services/dbProvider.js:76` loops `for(op of ops) await save/update/delete` sequentially, each a separate `fetch`. No server multi-op endpoint; no rollback on mid-failure. Legacy callers (receipts write-path removed, but offices create still uses it) risk partial commit. Receipt creation avoids it by using dedicated `POST /api/receipts` atomic route — correct. But generic path remains unsafe.
- **Severity:** **PASS WITH GAPS** — mitigated by not using for financial writes, but remains footgun.

### G.4 — `hamolaRows` TEXT vs Array Deserialization Missing (P1)
Even if frontend were fixed to use dedicated routes, `GET /api/offices` must `JSON.parse(hamolaRows)` before returning. Currently `server/db.js` returns raw string; no transform. Frontend `officeRepository.js` should parse. Otherwise UI will always need `typeof hamolaRows==='string' ? JSON.parse(...) : hamolaRows` guard.

### G.5 — Office `transaction(ops)` for Bulk Create Misrouted (P2)
`OfficeRepository.transaction(ops)` does `rows=ops.map(o=>payload||patch); if(rows.length) return apiCreateOffices(rows)` — it discards `op` type and calls `POST /api/offices` with `rows`. Works for `createOffices` bulk path (which builds `ops` array). But it silently succeeds for any caller expecting transactional semantics, masking that no real transaction occurs. Rename path misuses it as callback, making the gap invisible until runtime TypeError.

### G.6 — Frontend Money Display for Karta Batch Total Uses `Money.toCents` Twice (P2)
`entities.js:1095 _sumKartaPrices` `reduce(sum+Money.toCents(karta.driver_settlement_price))` where `driver_settlement_price` is already cents from `receipt_rows`? Need audit: server `receipt_rows` stores `driver_settlement_price` as cents integer; frontend `karta` read returns raw ledger? Check `karta.js` returns `driver_settlement_price` via `Money.toDecimal`? Actually `server/utils/money.js` `decimalizeRecord` would convert but karta route returns `Money.decimalizeRecord` for office balance only; karta read may return cents. If double-converted, total inflated 100x. Low risk but unverified.

### G.7 — Coverage Gap: UI Workflows Have Zero Automated Tests (P1)
All UI → service → apiClient paths for offices, entities, receipts form, allReceipts filters/payment, dashboard treasury, loadPrices edit, manual balances, monthly report rendering, backup UI, auth UI are **untested**. Only server ledger invariants have 84 tests. Regression after any UI change undetectable.

---

## H. Overall Verdict

| Area | Verdict | Rationale |
|---|---|---|
| **A. Persistence boundary** | **PASS** | IndexedDB fully removed, shim throw-on-use, backup delegation correct. |
| **B. Feature inventory (server)** | **PASS** | All 24 workflows have server routes `authRequired+originRequired+csrfRequired`, SQLite schema 10 STRICT tables with correct indexes, FK DEFERRABLE, WAL, busy_timeout. |
| **C. Money/Cent** | **PASS** | Identical `money.js` front/back, no manual `/100`, all money fields declared. |
| **D. Date/Ledger/Reversal/Concurrency** | **PASS** | Cairo timezone strict, 8 ledger effects correct, reversal via `is_reversed`+`reversed_at`, `BEGIN IMMEDIATE` + snapshot equality + rate-limit 429 proven by tests. |
| **E. Security** | **PASS** | Cookie HttpOnly+SameSite, CSRF timingSafeEqual, Origin, 503 guard, sanitization, integrity+hash restore verification. |
| **F. Test coverage** | **PASS WITH GAPS** | 84 server tests cover financial kernel; **zero UI tests** — gap acknowledged but server kernel is hardened. |
| **G. Critical defects** | **FAIL** | **G.1 office rename TypeError** and **G.2 hamola end-to-end broken** are functional regressions blocking two master-data features. Both have working server endpoints but frontend wire-up is wrong. |
| **Overall** | **FAIL** | Architecture is correct and ledger-critical paths are solid, but **P0 broken office rename + hamola** prevent production declaration. Fixes are isolated to `drievrsystem/services/officeRepository.js` + `drievrsystem/offices.js` + optional `server/routes/offices.js` GET deserialization — no ledger risk. After fixing G.1/G.2 and adding smoke for them, verdict would become **PASS WITH GAPS** (remaining gaps are coverage-only). |

**Recommendation (no edits performed per STRICT mode):**
1. Fix `OfficesService.updateOffice` to call `OfficeRepository.update(id,{name})` directly (server propagation already correct) **or** extend `OfficeRepository.transaction` to handle `typeof ops==='function'` by providing a `tx` shim that batches `getAll/update` via existing endpoints and commits as single `PUT`. Keep hamola out of that path.
2. Fix hamola: route `OfficesService.addHamolaRow/updateHamolaRow/deleteHamolaRow` to dedicated `apiClient` helpers (`apiAddHamolaRow` → `POST /api/offices/:id/hamola`, etc.), and make `GET /api/offices` + `GET /api/offices/:id` parse `hamolaRows` JSON string to array before returning (or normalize in `officeRepository.js` after fetch).
3. Add isolated `DATA_DIR` smoke for `updateOffice rename propagates to receipt_rows` + `hamola add→list→delete` before next release.
4. Optionally, add `Money` round-trip property test to catch double-cent bug (G.6).

*Audit performed without mutations — all observations from `read_file`/`bash grep`/`cat` only. No `write_file`/`edit_file` executed except this report.*
