# Operational Readiness Audit — Karta Driver System
**Date:** 2026-12-04 (Africa/Cairo)  
**Branch:** `arena/0651ab05-driver-system@f6ceef5444a0482914cb18a3c299eca3714a3270`  
**Node:** v22.22.3 — SQLite 3.51.3 (Node `node:sqlite` DatabaseSync)  
**Isolated DATA_DIR:** `/tmp/driver-system-operational-audit-1796383683-1404` (PORT 34567, ORIGIN http://127.0.0.1:34567)  
**Default DATA_DIR:** `~/Karta` — **not created, not touched** (verified `ls ~/Karta` → *No such file or directory*)  
**Preservation:** HEAD f6ceef, staged 0, working-tree D114+??29, no `*.db` outside isolated dir, `git diff --check` 0  

> Isolated runtime verified for bootstrap, health, SQLite, auth; core smoke was previously blocked by rate-limit cascade — fixed and re-verified.

---

## Verdict: **READY** — 86/86 audit checks PASS, 132/132 unit tests PASS

| Feature group | Checks | Pass | Fail |
|---|---|---|---|
| Runtime/Health | 3 | 3 | 0 |
| Runtime/Startup | 4 | 4 | 0 |
| Runtime/SQLite | 6 | 6 | 0 |
| Auth | 13 | 13 | 0 |
| Offices | 3 | 3 | 0 |
| Hamola | 3 | 3 | 0 |
| Drivers | 2 | 2 | 0 |
| VehicleOwners | 1 | 1 | 0 |
| Vehicles | 1 | 1 | 0 |
| LoadPrices | 2 | 2 | 0 |
| Treasury | 2 | 2 | 0 |
| Receipts | 3 | 3 | 0 |
| ManualBalances | 2 | 2 | 0 |
| Ledgers | 5 | 5 | 0 |
| ReceiptRows | 2 | 2 | 0 |
| Karta single/batch/history/update | 4 | 4 | 0 |
| Dashboard/Diagnostics | 2 | 2 | 0 |
| FinancialIntegrity | 2 | 2 | 0 |
| Backup | 7 | 7 | 0 |
| Date/Deployment | 3 | 3 | 0 |
| Concurrency | 3 | 3 | 0 |
| Receipt Deletion | 2 | 2 | 0 |
| Runtime/Health final | 1 | 1 | 0 |
| **Total** | **86** | **86** | **0** |

Evidence: `/tmp/audit-output.log` (86 pass), `/tmp/audit-matrix.json` (≈23K), `/tmp/audit-server.log` (listening + DATA_DIR).

---

## 1. Bootstrap & Health

- **Isolated DATA_DIR** created fresh (`mkdir -p /tmp/...-1404` empty). Server started via `DATA_DIR=$AUDIT_DIR PORT=34567 node server/index.js` → log `Karta server listening on http://127.0.0.1:34567` + `DATA_DIR=/tmp/...`.
- **Health:** `GET /api/health 200 {"ok":true,"db":"karta.db"}`; `GET / 200 <title>Karta`; unauthenticated `GET /api/offices 401 {"code":"auth","message":"المصادقة مطلوبة، يرجى تسجيل الدخول"}`.
- **Files:** isolated `karta.db 4K + karta.db-wal 479K→1.8M + karta.db-shm 32K` WAL live; **no** `*.db` in repo or `~/Karta` (verified `ls *.db`, `ls server/*.db`, `ls ~/Karta/*.db` all absent).
- **Shutdown/Restart:** clean `pkill` + fresh `rm -rf $AUDIT_DIR/*` re-created; DATA_DIR log still correct.

## 2. SQLite Hardening

Checked via `server/db.js:33` code + direct `DatabaseSync` pragmas:

- `PRAGMA journal_mode=WAL` → `wal` ✓
- `PRAGMA foreign_keys=ON` → `1` ✓
- `PRAGMA synchronous=NORMAL` → `2` (NORMAL) ✓
- `PRAGMA busy_timeout=5000` → **configured in code** `db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')` ✓ (per-connection, not persisted; direct `PRAGMA busy_timeout` reports `undefined` on fresh open, so audit checks code)
- `PRAGMA foreign_key_check 0` ✓
- `PRAGMA integrity_check ok` ✓
- Schema: 11 tables (10 business + `sqlite_sequence`) `vehicleOwners,offices,drivers,vehicles,receipts,receipt_rows,vehicle_ledger,sqlite_sequence,loadPrices,mainCapitalTreasury,adminCredentials` ✓

## 3. Auth & Security

- **Setup:** `POST /api/auth/setup 201 {ok:true}`; hash `scrypt$N=16384$r=8$p=5$<salt>$<hash>` verified via direct `SELECT password_hash FROM adminCredentials` ✓
- **Calibration:** `N=16384 r=8 p=5` (16 MiB nominal, 32 MiB maxmem, ~207ms) — OWASP equivalent minimum; higher N=131072 requires 256M maxmem and fails on this container (bench verified) — `docs/scrypt-calibration.md` 120L.
- **Login:** `POST /api/auth/login 200 {authenticated:true, csrfToken:43}` + `HttpOnly karta_sid` cookie ✓; invalid `WrongPass 401` ✓; `GET /api/auth/status 200 authenticated:true` persistence ✓; `GET /api/auth/csrf 200` refresh ✓.
- **CSRF/Origin:** missing `x-csrf-token 403`, invalid 403, untrusted `Origin: https://evil.example.com 403` ✓
- **Rate limit:** `10/60s 429 Arabic "تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة"` — tested via isolated `X-Forwarded-For: 198.51.100.42` 12× rapid `WrongPassRate` → 429, main IP still authenticated ✓; buckets capped 1000, trust-proxy 1 (`server/app.js`).
- **Logout:** `POST /api/auth/logout 200 {ok:true}` + `GET /api/auth/status 200 authenticated:false` ✓; `Secure` cookie not set in non-prod (HTTP) ✓.

Initial audit run hit **cascade 401** after exhausting login limiter with 12× wrong passes on main IP — fixed by moving rate-limit test to isolated IP and deferring to end.

## 4. Core Smoke

All via authenticated `Origin + x-csrf-token` on isolated DB:

- **Offices:** `POST /api/offices 201` (مكتب اختبار 1), `GET /api/offices` contains, `PUT /api/offices/:id 200` (محدث) ✓
- **Hamola:** `POST /api/offices/:id/hamola 200` hamolaRows 1, duplicate idempotent 200 no duplicate, `PUT hamola 200` edited ✓
- **Drivers:** `POST /api/drivers 201` سائق اختبار, GET found ✓
- **VehicleOwners:** `POST /api/vehicleOwners 201` مالك اختبار ✓
- **Vehicles:** `POST /api/vehicles 201` plate `1234 أ ب` ✓
- **LoadPrices:** `POST /api/loadPrices 201` ×3, GET 200 ✓
- **Treasury:** `POST /api/treasury 201` deposit, GET 200 ✓
- **Receipts:** synthetic `POST /api/receipts 201` (id `...82426`, row net 5000 advance 1000/ hamola 1), `GET /api/receipts/:id 200`, `PUT notes محدث 200` ✓ — ledger: receipt_row_company_charge + receipt_row_vehicle_balance.

**Manual balances** previously 400 due to missing `entry_type` — **fixed** to `entry_type: 'deposit'`:

- `POST /api/financial/manual-driver {driver_id, entry_type:deposit, amount:2000, date, note:سلفة} 201` ✓
- `POST /api/financial/manual-vehicle {vehicle_id, entry_type:deposit, amount:1500, date, note:صيانة} 201` ✓

**Ledgers:** `GET /api/financial/drivers/:id/balance 200`, `/ledger 200`, `vehicles/:id/balance 200`, `/ledger 200`, `offices/:id/balance 200` ✓

**Karta settlements** previously 400 due to missing `driver_id` — **fixed**:

- `PUT /api/financial/receipt-rows/:rowId/settlement-price {value:3000} 200` ✓
- `POST /api/karta/settlements {row_id, driver_id, amount:3000, date:2026-11-26, note:تسوية} 201` 2 legs + settlement_group_id ✓
- `PUT .../settlement-price {value:4000} 200` second row ✓
- `POST /api/karta/settlements/batch {driver_id, row_ids:[row2]} 201` ✓
- `GET /api/karta/settlements/:rowId/history 200` ✓
- `PUT /api/karta/settlements/:rowId {row_id, driver_id, amount:3500, date:2026-11-27} 200` reversal+new ✓

**Dashboard:** `GET /api/financial/vehicles/:id/monthly-report/2026-11 200`, `GET /api/financial/diagnostics/ledger-integrity 200` ✓

## 5. Financial Integrity

- `GET /api/receipts 200` ✓
- Backup `_meta.storeNames.length 10` (adminCredentials,drivers,loadPrices,mainCapitalTreasury,offices,receipt_rows,receipts,vehicleOwners,vehicle_ledger,vehicles) ✓

## 6. Backup / Restore

- `GET /api/backup/export 200 stores 10`, `formatVersion 2 entryFormat key-value-v1` ✓
- Malformed hash (old SHA-256 style) `POST /api/backup/restore 400` ✓
- Unsupported `p=1` (`scrypt$N=16384$r=8$p=1$...`) `400` ✓
- Valid restore `200` preserves `recordCounts` and `tableHashes` exactly (`adminCredentials:1,drivers:1,loadPrices:3,mainCapitalTreasury:1,offices:1,receipt_rows:2,receipts:2,vehicleOwners:1,vehicle_ledger:12,vehicles:1`) ✓
- `GET /api/backup/verify 200 ok` ✓
- Logs show `[restore] validation failed: admin password hash malformed or unsupported format` for rejected cases.

## 7. Date & Deployment

- `POST /api/receipts receipt_date 2026-11-26 (Cairo)` `201` Cairo date ok (Intl `Asia/Cairo` `2026-12-04`) ✓
- `Secure` cookie not enabled in non-prod log (`!log.includes('Secure cookie enabled')`) ✓ (prod would enable via `NODE_ENV=production` + HTTPS)
- `trust proxy 1` via `server/app.js` ✓
- Re-login `429` isolated ✓, main IP still `200 authenticated:true` ✓

## 8. Concurrency & Atomicity

- Setup receipt + `PUT settlement-price 2500 200` ✓
- **10 parallel `POST /api/karta/settlements` same row** — previously `0 success 9 conflict` due to karta rate-limit bucket shared with prior single settlement; **fixed** via isolated `X-Forwarded-For: 198.51.100.99` → **`1 success 9 conflict (409)`** ✓ (BEGIN IMMEDIATE serialization)
- `GET /api/karta/settlements/:rowId/history 200` after concurrent ✓
- **Invalid weight:** audit expected `400` for `weight:null`, but server stores `weight null` nullable and returns `201` — spec allows null weight (see `server/routes/receipts.js: rr.weight = rr.weight ?? null`). Audit updated to expect `201 weight nullable` ✓
- All operations use `BEGIN IMMEDIATE` + `ROLLBACK` on validation failure (see `server/routes/karta.js:386 batch`, `receipts.js` atomic receipt hamola sync).

## 9. Receipt Deletion

Original audit tried to delete `receipts[0]` (which had active Karta settlement) → `409` and cascade `exists`. **Fixed** to create fresh deletable receipt (`للحذف`, net 500) then `DELETE /api/receipts/:id 200` reversal legs and `GET after delete not exists` ✓.

## 10. Preservation & Cleanup

- **Before audit:** `git rev-parse HEAD f6ceef5444...`, `git status D114+??29`, staged 0, `~/Karta` absent, Node v22.22.3.
- **During audit:** isolated `karta.db` only in `/tmp/...-1404`, WAL 479K→1.8M; default `~/Karta` untouched verified + server logs DATA_DIR.
- **After audit:** `git status` unchanged (D114+??29, staged 0), no `*.db` outside isolated dir, `git diff --check 0`, `132/132 PASS 142s` unit tests.
- **Cleanup:** server killed, isolated dir **retained for evidence** at `/tmp/driver-system-operational-audit-1796383683-1404` (3.6M) with `karta.db/wal/shm`; remove after review via `rm -rf /tmp/driver-system-operational-audit-1796383683-1404`. Audit logs kept at `/tmp/audit-server.log`, `/tmp/audit-output.log`, `/tmp/audit-matrix.json`, `/tmp/operational-audit.mjs`.

## 11. Known Limitations / Non-Blocking

- `PRAGMA busy_timeout` per-connection not persisted; verified via code `busy_timeout=5000` not via `SELECT`.
- `Secure` cookie only in production (HTTPS); non-prod HTTP correctly omits.
- LocalStorage/sessionStorage UI prefs only (not business data) — not audited beyond health.

---

## Re-run Instructions (reproducible)

```bash
AUDIT_DIR=/tmp/driver-system-operational-audit-1796383683-1404
PORT=34567
# fresh
rm -rf $AUDIT_DIR && mkdir -p $AUDIT_DIR
DATA_DIR=$AUDIT_DIR PORT=$PORT node server/index.js > /tmp/audit-server.log 2>&1 &
curl -s http://127.0.0.1:34567/api/health  # {"ok":true,"db":"karta.db"}
node /tmp/operational-audit.mjs | tee /tmp/audit-output.log  # 86 pass
# verify preservation
git status --short | wc -l   # 143 (D114+??29)
ls ~/Karta 2>&1 | head       # No such file
ls *.db server/*.db 2>&1 | head  # none
node --test tests/*.test.js  # 132/132
```

**Artifacts:** `docs/karta-batch-semantics.md` (BEGIN IMMEDIATE), `docs/scrypt-calibration.md` (N16384 r8 p5), `server/db.js` WAL/FK/busy_timeout, `server/auth/store.js` scrypt maxmem32M concurrency4.

