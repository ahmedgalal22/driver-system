# Runtime Decision

Node: 22.22.3 pinned in package.json engines

## Database Runtime
- **Chosen:** `node:sqlite` `DatabaseSync` (Node built-in, ExperimentalWarning since 22.5.0, stable for our usage).
- **Not chosen:** `better-sqlite3@9.2.2` / `@9.2.2` native addon.

### Why
`npm install better-sqlite3@9.2.2` fails reproducibly on Node 22.22.3 in this environment:

```
prebuild-install warn install unable to verify first certificate
gyp WARN install got error rolling back install - unable to verify first certificate
FetchError: request to https://nodejs.org/download/release/v22.22.3/node-v22.22.3-headers.tar.gz failed, reason: ECONNRESET
```

- Prebuilt binary not available for this platform/node ABI, fallback to `node-gyp` rebuild requires headers download which fails ECONNRESET/TLS.
- Committed metadata alone cannot reproducibly produce a working native build; `npm ci` from lockfile would also fail without external prebuilds.
- `node:sqlite` requires no native build, supports WAL, FK, DEFERRABLE, busy_timeout, and passes `PRAGMA integrity_check` / `foreign_key_check` needed for crash-safe restore.

### Verification
- `DATA_DIR=/tmp/karta-test node server/index.js` boots, creates 10 STRICT tables, WAL, `foreign_keys=ON`, `busy_timeout=5000`.
- `PRAGMA foreign_keys=ON` + `DEFERRED` + `RESTRICT` semantics verified: `DELETE FROM vehicles` with referencing `receipt_rows` → `FOREIGN KEY constraint failed`, preserved via explicit `ROLLBACK`.
- Marker + 503 guard enforces business-route blocking independent of SQLite locks.

### Future
If `better-sqlite3` prebuilds become available for Node 22.22.3 or headers fetch is fixed, a branch may re-evaluate. Until then, stay on `node:sqlite` and keep `package.json` free of native deps to ensure `npm install` from lockfile succeeds.
