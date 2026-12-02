# Recovery Procedure

## Marker File
`DATA_DIR/karta.db.restore-in-progress.json` controls restore state.

States:
- `pending` — restore started (preRestore snapshot captured: counts+hashes), transaction in progress or failed before verification.
- `verified_rollback` — restore failed but original DB verified after explicit `ROLLBACK` (counts+hashes match preRestore, `integrity_check=ok`, `foreign_key_check=0`). Marker is then safely cleared and service resumes.
- `gone` — successful restore; marker removed only after `integrity_check=ok`, `foreign_key_check=0`, counts+hashes verified against backup meta.
- Absent — normal operation.

## Retention Rules
- **Never remove `pending` until rollback is verified** (explicit `ROLLBACK` + `PRAGMA integrity_check` + `foreign_key_check` + per-table counts+deterministic hashes). Unverified pending must keep 503.
- On success, write `gone` then `unlinkSync` — 503 guard treats `gone` as still blocking until unlink completes (avoids race).
- On verified failure, persist `verified_rollback` briefly then unlink and clear in-memory flag; this is the only safe auto-clear path.

## Startup Recovery
On boot (`server/index.js`):
1. `getDB()` ensures WAL/FK.
2. `performStartupRecovery()` inspects marker:
   - `pending` + `preRestore` present → verify current DB against `preRestore` (counts+hashes). If ok → write `verified_rollback` then unlink, resume. If not → keep 503, log `pending_verification_failed_keep_503`.
   - `pending` without `preRestore` (legacy) → if `integrity_check=ok` && `foreign_key_check=0` → warn and clear; else keep 503.
   - `gone` or `verified_rollback` → unlink and resume.
   - No marker → normal.
3. If marker remains, service serves 503 for all business routes (see below) until operator intervention.

## 503 Guard
`restoreGuardMiddleware` returns 503 for every business route when marker pending:
- Blocked: `/api/offices`, `/api/vehicles`, `/api/drivers`, `/api/owners`, `/api/vehicleOwners`, `/api/receipts`, `/api/vehicles/:id/ledger`, `/api/offices/:id/balance`
- Allowed: `/api/backup/*` (restore/export/verify), `/api/health`, `/api/auth/status`, `/api/auth/csrf`

This is enforced app-wide, not via `BEGIN IMMEDIATE` locking. `BEGIN IMMEDIATE` is used inside restore transaction for isolation, but 503 is explicit.

## Manual Recovery (when verification fails)
If startup logs `pending_verification_failed_keep_503` or restore returns `503 restore_failed_verification`:
1. **Do not delete marker** until you have validated.
2. Inspect marker: `cat $DATA_DIR/karta.db.restore-in-progress.json`
3. Check integrity: `sqlite3 $DATA_DIR/karta.db "PRAGMA integrity_check; PRAGMA foreign_key_check;"`
4. If integrity ok but hashes mismatch, you may need to restore from a known-good backup export (v2 with tableHashes).
5. If integrity fails, restore the last known-good `karta.db` file from OS backup (do not remove WAL/SHM separately; copy db file after ensuring no process holds lock: `lsof`/`fuser` on Linux, `handle` on Windows).
6. After manual fix, remove marker: `rm $DATA_DIR/karta.db.restore-in-progress.json` and restart server.

## Windows Close/Rename/Retry
- `node:sqlite` DatabaseSync releases lock on `db.close()` synchronously. No native handle linger (unlike `better-sqlite3` which held handle until GC).
- For file operations requiring close (e.g., copying snapshot), use `server/utils/sqliteCompat.js:retryOnWindowsBusy` — 6 attempts exponential backoff on `EBUSY`/`EPERM`/`EACCES`.
- Restore does **not** close+rename main DB; it restores inside one transaction so no Windows rename race.
- If you must replace `karta.db` file manually, stop server first, then use retry helper or plain `fs.rename`.

## Verification After Restore
Restore does not return success until:
- `PRAGMA integrity_check` → `ok`
- `PRAGMA foreign_key_check` → 0 rows
- Per-store counts match backup `recordCounts`
- Per-store deterministic hashes (stableJson sorted by key) match backup `tableHashes` (if present)

Hashes are SHA-256 of concatenated `stableJson` of each row sorted by key — deterministic across platforms.
