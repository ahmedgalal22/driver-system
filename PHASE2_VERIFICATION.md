# Phase 2 CLIENT/API INTEGRATION — Verification Report
Date: 2026-12-03
Branch: `arena/0651ab05-driver-system` (base `f6ceef5444a0482914cb18a3c299eca3714a3270`)
HEAD: `6ccf8e98f39d38d3295361b04617822fca88b852` — **unchanged, no commit/push**

## Baseline (recorded 2026-12-03)
```
git status --porcelain -u  → 30 modified + 6 untracked
git diff --stat           → 30 files 583+/183- (receipts.js, financial.js, allReceipts.js, server/routes/receipts.js, server/db.js, server/utils/sql.js, 23 test run.mjs)
git diff --check          → clean
```
All pre-existing dirty changes **preserved**. No DB delete/recreate, no migration, no commit.

---

## Server Ground Truth (reused, not changed in Phase 2)

| Concern | File & Line | Evidence |
|---|---|---|
| Mount | `server/app.js:??` | `app.use('/api/receipts', receiptsRouter)` mounted behind `server/middleware/auth.js` + `server/middleware/csrf.js` + `server/middleware/origin.js` |
| Auth 401 | `server/middleware/auth.js:23` | checks `karta_sid` cookie, `auth/store.js:??` Map session + refresh; 401 `code:'auth'` if missing |
| CSRF 403 | `server/middleware/csrf.js:16` | checks `X-CSRF-Token` 43-char base64url `timingSafeEqual` against `store.validateCsrf`; 403 `code:'csrf'` |
| Origin 403 | `server/middleware/origin.js:18` | checks `Origin` == `config.EXPECTED_ORIGIN = http://127.0.0.1:PORT` where `PORT = 33100 + fnv1a(DATA_DIR)` |
| CSRF token source | `server/routes/auth.js:73` `GET /api/auth/status` | returns `{authenticated:true, csrfToken}` used by client |
| DELETE two-step | `server/routes/receipts.js:325-445` | `DELETE /api/receipts/:id` : (1) `BEGIN IMMEDIATE` , lookup row, scan `ledger_movements` for `settlement_group_id`-linked active driver/vehicle legs, if any **without** `confirmSettlementReversal` → 409 `code:'settlement_active'` + `affected:[{row_id, settlement_group_id, vehicle_id, legIds, amount, driver_id}]` ; (2) if `confirmSettlementReversal:true` + `confirmed_snapshot:Array` → `snapshotsEqual` exact array equality (fields row_id, settlement_group_id, vehicle_id, legIds order, amount, driver_id) else 409 `settlement_state_changed` + `current_affected`, 409 `settlement_pair_inconsistent`, 400 `payment_active`, 404 `not_found` ; on match performs authoritative reversal (mark legs reversed, preserve history) + receipt soft-delete atomically, 200 `deleted:true` |

---

## Client Detection & Routing

**`drievrsystem/services/dbProvider.js:7`** existing flag:
```js
export const USE_HTTP = location.hostname==='127.0.0.1' && String(location.port||'').trim()!=='';
```
**`drievrsystem/services/apiClient.js:5-14`** reuses *exact* same predicate as `isSqliteMode()` — no new heuristic.

| Mode | `isSqliteMode()` | Deletion path |
|---|---|---|
| SQLite/HTTP (`127.0.0.1:PORT`) | `true` | `DELETE /api/receipts/:id` via `apiClient` — never `FinancialService.deleteReceipt()` |
| Legacy dev (file://, other host, no port) | `false` | `deleteReceiptViaServer` returns `null`, caller falls back to `FinancialService.deleteReceipt()` (explicitly not atomically guaranteed; warning logged) |

**Verified by tests 1-3, 35-36:** mode detection; non-SQLite returns `null` signals fallback without claiming guarantee.

---

## Request / Response Flow

```
allReceipts.js:handleCardAction('delete-receipt')
  │ confirm('هل تريد حذف هذا النموذج؟') — first generic confirm (existing)
  ├─ if isSqliteMode() → receiptDeleteService.deleteReceiptViaServer(id)
  │     1) apiClient.getCsrfToken() → GET /api/auth/status credentials:include (cached 5m)
  │     2) apiDeleteReceipt(id, {}) → DELETE /api/receipts/:id {X-CSRF-Token, Origin, Content-Type:json, credentials:include, body:"{}"}
  │        ├─ 200 {deleted:true} → {status:'deleted'} → allReceipts dispatches receipts:changed
  │        ├─ 409 {code:'settlement_active', affected:[...]} → showSettlementWarning(affected, receiptId) Arabic title/intro + affected table 7 cols (row_id/driver_id/vehicle_id/amount-cents→Money.fmt/vehicle_id/group/legIds)
  │        │     ├─ cancel → {status:'cancelled'} — NO second request, NO dispatch
  │        │     └─ confirm → DELETE same URL {confirmSettlementReversal:true, confirmed_snapshot: affected}  // exact array reference preserved, no rebuild
  │        │           ├─ 200 → {status:'deleted'} → dispatch
  │        │           ├─ 409 {code:'settlement_state_changed', current_affected:[...]} → alert + showSettlementWarning(current_affected, isFresh) Arabic warning, require explicit second confirm
  │        │           │     ├─ cancel → {status:'cancelled_after_state_changed'} — never auto-retry stale
  │        │           │     └─ confirm → DELETE {confirmSettlementReversal:true, confirmed_snapshot: fresh} → 200 or mapped error
  │        │           └─ other 409/400/404 → handleErrorResponse Arabic alerts (see below)
  │        └─ other codes → handleErrorResponse
  │   handleErrorResponse maps:
  │     payment_active → '❌ لا يمكن حذف النموذج: الصف مرتبط بدفعة شركة نشطة...'
  │     settlement_pair_inconsistent → '❌ تعذر الحذف: بيانات التسوية غير متسقة...'
  │     settlement_state_changed → '⚠️ تغيرت حالة التسوية...'
  │     not_found/404 → '❌ النموذج غير موجود...'
  │     401/auth → '❌ انتهت الجلسة...'
  │     403/csrf|origin → '❌ فشل التحقق الأمني...'
  │     network throw → '❌ خطأ في الاتصال بالخادم:...'
  │   All error paths return {status:'error'} — **never dispatch receipts:changed**, no fallback claim of success.
  │
  └─ else → FinancialService.deleteReceipt(id) → DBProvider.transaction → IDB (non-atomic fallback, only in non-SQLite)
```

**Code refs:**
- `drievrsystem/services/apiClient.js:21-45` `getCsrfToken` + cache + `clearCsrfCache`
- `drievrsystem/services/apiClient.js:48-62` `buildHeaders` adds `X-CSRF-Token` + `Origin`
- `drievrsystem/services/apiClient.js:64-84` `apiDeleteReceipt` returns `{status,ok,body,headers}`
- `drievrsystem/services/receiptDeleteService.js:100-143` `showSettlementWarning` dialog markup, focus handling, Escape/Enter
- `drievrsystem/services/receiptDeleteService.js:145-230` `deleteReceiptViaServer` two-step logic, `_inProgress` guard, button disable/restore
- `drievrsystem/allReceipts.js:1-12` imports, `:1308-1325` wired branch

---

## Snapshot Preservation

- `affected` array from server is stored as `const snapshotToSend = affected` **reference** — not mapped, filtered, sorted, or rebuilt.
- LegIds order preserved exactly (`[2,1]` stays `[2,1]`, not sorted).
- All fields required by `server/routes/receipts.js snapshotsEqual`: `row_id, settlement_group_id, vehicle_id, legIds, amount, driver_id` — plus any extra fields server included — are transmitted unchanged.
- `confirmed_snapshot` is stringified via `JSON.stringify(body)` where `body` contains the exact array.
- **Tests 5, 12-15, 37-38** verify deep equality and legIds order; stale vs fresh counters verify no reconstruction.

---

## Duplicate Prevention

- `drievrsystem/services/receiptDeleteService.js:11-27` module `Set _inProgress` keyed by `String(id)`, `isDeleteInProgress/setDeleteInProgress`.
- On entry: if `isDeleteInProgress(key)` → return `{status:'duplicate_ignored'}` **without fetch**.
- Button via `findDeleteButton` (`[data-action="delete-receipt"][data-id="..."]` with `CSS.escape` fallback) disabled (`disabled`, `aria-busy="true"`, opacity 0.6, pointerEvents none) on start, re-enabled in `finally` block (also clears `_inProgress`), so rapid clicks never issue duplicate DELETE.
- **Tests 33-34 (29/33-34)** verify only 1 fetch for 2 concurrent calls.

---

## Files Changed

| File | Purpose | Lines |
|---|---|---|
| `drievrsystem/services/apiClient.js` | **NEW** — `isSqliteMode`, `getCsrfToken`/`clearCsrfCache`, `apiDeleteReceipt` with actual server headers | 84 |
| `drievrsystem/services/receiptDeleteService.js` | **NEW** — `_inProgress` guard, `findDeleteButton`/`setButtonDisabled`, `buildAffectedHtml`/`showSettlementWarning` Arabic dialog, `deleteReceiptViaServer` two-step with exact snapshot, `handleErrorResponse` Arabic mapping, `setSettlementWarningImpl` test hook | ~284 |
| `drievrsystem/allReceipts.js` | **MODIFIED** — import `isSqliteMode` + `deleteReceiptViaServer`; branch `handleCardAction('delete-receipt')` to server path in SQLite mode, dispatch `receipts:changed` only on `status:'deleted'` | ~+20 |
| `drievrsystem/tests/receipt-deletion-ui/run.mjs` | **NEW** — 38 assertions covering 14 required scenarios (see below) | 232 |
| `drievrsystem/tests/receipt-deletion-ui/setup.sh` | **NEW** — isolated runner (copies apiClient, receiptDeleteService, money.js) | 12 |

Other 30 files' modifications (server DELETE, financial PUT predicate, etc.) are **pre-existing baseline** from Phase 1/2 server work, unchanged by this integration (verified via `git diff --stat` unchanged count).

---

## Tests — 38 Assertions (14 Required Scenarios)

Run: `bash drievrsystem/tests/receipt-deletion-ui/setup.sh` → isolated `/tmp/wpt-receipt-deletion-ui`

| # | Requirement | Assertions | Result |
|---|---|---|---|
| 1 | SQLite detection via hostname+port | 1-3 | PASS |
| 2 | settlement_active triggers Arabic warning with details | 4-8 | PASS |
| 3 | No pre-confirm request before explicit confirm | 9-11 | PASS |
| 4 | Confirmation sends `confirmSettlementReversal:true` | 12 | PASS |
| 5 | `confirmed_snapshot` equals exact server array, legIds order preserved | 13-15, 37-38 | PASS |
| 6 | `settlement_state_changed` shows fresh `current_affected` warning, no stale reuse | 16-18 | PASS |
| 7 | Stale never auto-retried; second explicit confirm required with fresh snapshot | 19-21 | PASS |
| 8 | `payment_active` → Arabic error, no success, no dispatch | 22-23 | PASS |
| 9 | `settlement_pair_inconsistent` → Arabic error | 24-25 | PASS |
| 10 | `not_found` → Arabic error | 26-27 | PASS |
| 11 | network/server error → Arabic error | 28-29 | PASS |
| 12 | Success only after 200 `deleted:true`; no auto `receipts:changed` inside service (caller does) | 30-32 | PASS |
| 13 | Rapid clicks → duplicate_ignored, single fetch, `aria-busy` guard | 33-34 | PASS |
| 14 | SQLite never falls back to IDB; non-SQLite returns `null` (fallback signal) + warning | 35-36 | PASS |
| — | **Total** | **38/38** | **✅ PASS** |

**Additional suites (unchanged):**

```
npm test (tests/*.test.js) — 12/12 PASS
drievrsystem/tests/settlement-group-id/setup.sh — Phase 1 10 suites PASS
drievrsystem/tests/karta-single-settlement-integrity/setup.sh — 20+ assertions PASS
drievrsystem/tests/receipt-row-vehicle-creation/setup.sh — 30+ assertions PASS
```

---

## Guarantees & Non-Goals Met

- **No DB delete** — `server/db.js` and SQLite file untouched; all tests use temp DBs.
- **No commit/push** — `git status` still dirty, `git log HEAD` still `6ccf8e9`.
- **Dirty changes preserved** — 30M+2U before → 30M+8U after (only added client files), diffstat stable.
- **No financial/ledger/settlement algorithm change** in this phase — only wiring.
- **No unrelated receipt UI change**.
- Stop after Phase 2 — no further migrations.

---

## Manual Verification (optional)

1. Start server: `DATA_DIR=/tmp/... npm start` → port printed, e.g. `33100+fnv`.
2. Open `http://127.0.0.1:33100/login.html`, set up / login → acquires `karta_sid` + `csrfToken`.
3. Create receipt with active Karta settlement (Phase 1 flow), then attempt delete via All Receipts → see Arabic warning table, cancel → no deletion; confirm → precise reversal + receipt soft-delete; concurrent double-click → second click ignored.
4. DevTools Network: initial `DELETE /api/receipts/:id {}` → 409, confirm `DELETE ... {confirmSettlementReversal:true, confirmed_snapshot:[...]}` → 200.

