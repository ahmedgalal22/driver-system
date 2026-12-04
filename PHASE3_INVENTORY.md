# Phase 3 Persistence/API Inventory — Read-Only Discovery

Branch: `arena/0651ab05-driver-system` @ `f6ceef5`
Date: 2026-12-03

## Frontend Repositories & Direct DB Access

| Frontend Module | File | Persistence Path | Stores Used | Direct DB vs Provider |
|---|---|---|---|---|
| Database abstraction | `drievrsystem/database.js` | IndexedDB (IDBDatabase, objectStore) | All 10 stores | Direct IDB |
| Generic provider | `drievrsystem/services/dbProvider.js` | Wraps `DB.*` (always IndexedDB) | All stores via DB | Provider |
| Auth (login) | `drievrsystem/auth.js` + `services/authRepository.js` | `DBProvider` → `adminCredentials` + server `/api/auth/*` (SQLite) | adminCredentials | Mixed (provider + server) |
| Financial core | `drievrsystem/financial.js` | `DB` (direct), `DBProvider` via `ReceiptRepository`/`WriteDataSource` | receipts, receipt_rows, vehicle_ledger, loadPrices | Direct IDB |
| Receipt CRUD (form) | `drievrsystem/receipts.js` | `DBProvider` via `ClientRepository`, `ReceiptRepository` | receipts, receipt_rows, vehicles, drivers, offices, loadPrices | Provider |
| All Receipts page | `drievrsystem/allReceipts.js` | `ReceiptReadRepository` → `ReadDataSource` → `DBProvider` + `FinancialService.deleteReceipt` (IDB) / `receiptDeleteService` (SQLite for delete only) | receipts, receipt_rows | Provider + hybrid |
| Entity management | `drievrsystem/entities.js` | `ClientRepository` → `DBProvider` | vehicleOwners, vehicles, drivers | Provider |
| Offices | `drievrsystem/offices.js` | `OfficeRepository` → `DBProvider` | offices | Provider |
| Load Prices | `drievrsystem/loadPrices.js` | `LoadPriceRepository` → `DBProvider` | loadPrices | Provider |
| Dashboard | `drievrsystem/dashboard.js` | `DashboardRepository` → `DBProvider`, `FinancialService` ledger queries | mainCapitalTreasury, vehicle_ledger | Provider + Direct |
| Backup/Restore | `drievrsystem/app.js` backupService | Direct `DB._db` IndexedDB export + server `/api/backup/*` (SQLite) | All stores | Mixed |
| Receipt repositories | `services/receiptRepository.js`, `receiptReadRepository.js`, `readDataSource.js`, `writeDataSource.js` | `DBProvider` | receipts, receipt_rows | Provider |
| Client repo | `services/clientRepository.js` | `DBProvider` | vehicleOwners, vehicles, drivers | Provider |
| Office repo | `services/officeRepository.js` | `DBProvider` | offices | Provider |
| LoadPrice repo | `services/loadPriceRepository.js` | `DBProvider` | loadPrices | Provider |
| Dashboard repo | `services/dashboardRepository.js` | `DBProvider` | mainCapitalTreasury | Provider |
| Financial calc | `services/financialCalculator.js` | Pure JS, no persistence | — | None |
| Ledger diagnostics | `services/ledgerIntegrityDiagnostics.js` | `DBProvider` via `vehicle_ledger` | vehicle_ledger | Provider |
| Karta read | `services/driverKartaReadRepository.js` | `DBProvider` → `vehicle_ledger` | vehicle_ledger | Provider |

## Server SQLite Tables & Routes

| Table | Route | Methods | Auth/CSRF/Origin | Notes |
|---|---|---|---|---|
| adminCredentials | `/api/auth` | POST /setup, POST /login, POST /logout, GET /status, GET /csrf | origin+auth+csrf per method | Implemented |
| vehicleOwners | `/api/owners` | GET /, GET /:id, POST /, PUT /:id, DELETE /:id | auth+origin+csrf | Implemented |
| vehicles | `/api/vehicles` | GET /, GET /:id, POST /, PUT /:id, DELETE /:id | auth | Implemented |
| drivers | `/api/drivers` | GET /, GET /:id, POST /, POST /unique, PUT /:id, DELETE /:id | auth | Implemented |
| offices | `/api/offices` | GET /, POST /, GET /:id, PUT /:id | auth | Implemented (no DELETE) |
| receipts | `/api/receipts` | GET /, GET /:id, GET /:id/rows, POST /, PUT /:id, DELETE /:id (atomic settlement reversal) | auth+origin+csrf | Implemented, but POST only creates receipt+rows, not ledger |
| receipt_rows | (via receipts) | same as receipts | — | Implemented |
| vehicle_ledger | `/api/vehicles/:id/ledger`, `/api/offices/:id/balance` (GET) | GET ledger/balance | auth | Implemented read-only, no write |
| loadPrices | — | — | — | **MISSING** |
| mainCapitalTreasury | — | — | — | **MISSING** |
| vehicle_ledger writes (karta settlement, payment status, manual balances) | — | — | — | **MISSING** — FinancialService does direct DB writes |
| backup | `/api/backup` | GET /export, POST /restore | auth+csrf | Implemented |

## Inventory Matrix

| Frontend Operation | Current Persistence Path | Existing API Endpoint | SQLite Implementation | Missing Work | Risk |
|---|---|---|---|---|---|
| **Auth setup/login/logout/status** | `fetch /api/auth/*` (server) + `DBProvider adminCredentials` (fallback) | `/api/auth/*` | ✅ Server SQLite | Remove IDB fallback after verification | Low — already wired |
| **Receipt create** (receipt + rows) | `FinancialService.createReceipt` → `DB.transaction` (IDB) | `POST /api/receipts` (creates receipt+rows only) | ⚠️ Partial — server creates receipt+rows but not ledger (vehicle creation, company charge) | Implement server ledger creation atomically or wire to use existing endpoint + separate ledger endpoints | High — financial semantic mismatch |
| **Receipt update** (edit) | `FinancialService` + `PUT /api/receipts/:id` server check (settlement history) | `PUT /api/receipts/:id` (preserves settlement rows) | ✅ Server implements settlement-preserve logic | Wire frontend edit to `PUT /api/receipts` already partially | Medium |
| **Receipt delete** (with settlement reversal) | `receiptDeleteService` → `DELETE /api/receipts/:id` (Phase 2) | `DELETE /api/receipts/:id` (atomic reversal) | ✅ Fully implemented Phase 2 | None | None |
| **Receipt read/list** | `ReceiptReadRepository` → `DBProvider` | `GET /api/receipts`, `GET /api/receipts/:id`, `GET /:id/rows` | ⚠️ Implemented but frontend still uses provider | Wire `allReceipts.js` to `GET /api/receipts` | Medium |
| **VehicleOwners CRUD** | `ClientRepository` → `DBProvider` | `/api/owners` | ✅ Server exists but unused | Wire repository to HTTP | Low |
| **Vehicles CRUD** | `ClientRepository` → `DBProvider` | `/api/vehicles` | ✅ Server exists but unused | Wire repository | Low |
| **Drivers CRUD** | `ClientRepository` → `DBProvider` | `/api/drivers` | ✅ Server exists but unused | Wire repository | Low |
| **Offices CRUD** | `OfficeRepository` → `DBProvider` | `/api/offices` | ✅ Server exists but unused | Wire repository | Low |
| **LoadPrices CRUD** | `LoadPriceRepository` → `DBProvider` | **None** | ❌ Missing | Implement `GET/POST/PUT/DELETE /api/loadPrices` | Medium |
| **Dashboard Treasury** | `DashboardRepository` → `DBProvider` | **None** | ❌ Missing | Implement `GET/POST/DELETE /api/treasury` | Medium |
| **Karta settlement create/update/reverse/batch/history** | `FinancialService` → `DB` direct | **None** | ❌ Missing | Implement `/api/karta/*` endpoints preserving settlement_group_id logic | High |
| **Payment status change** (paid/unpaid) | `FinancialService.setReceiptRowPaymentStatus` → `DB.transaction` | **None** (server only blocks delete if paid) | ❌ Missing | Implement server endpoint | High |
| **Manual driver/vehicle/office balances** | `FinancialService` → `DB` | **None** (read only via `/api/vehicles/:id/ledger`) | ❌ Missing | Implement write endpoints | Medium |
| **Ledger queries** (driver balance, office balance, vehicle ledger) | `FinancialService` → `DB.getByIndex` | `GET /api/vehicles/:id/ledger`, `GET /api/offices/:id/balance` (read) | ⚠️ Partial read | Wire read, need write | Medium |
| **Backup export/restore** | `backupService` IDB + `fetch /api/backup/*` SQLite | `/api/backup/export`, `/api/backup/restore` | ✅ Server implemented | Wire frontend backup buttons to server when in SQLite mode (currently only IDB) | Low |

**Summary:**
- ✅ Wired: Receipt delete (Phase 2), Auth (partial)
- ⚠️ Server exists but not wired: owners/vehicles/drivers/offices, receipt read
- ❌ Missing server: loadPrices, treasury, karta settlements, payment status, manual balances, ledger writes
- All financial writes currently depend on IndexedDB (`DB`/`DBProvider`) — removal unsafe until missing APIs implemented.
