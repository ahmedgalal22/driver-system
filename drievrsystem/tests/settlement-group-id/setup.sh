#!/usr/bin/env bash
# Phase 1 settlement_group_id suite — fresh SQLite + IndexedDB shim verification.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
W="${TMPDIR:-/tmp}/wpt-settlement-group-id"
rm -rf "$W"; mkdir -p "$W/services" "$W/server" "$W/server/utils"
cp "$ROOT"/{database.js,financial.js,money.js,dateUtils.js} "$W/"
cp "$ROOT"/services/*.js "$W/services/"
mkdir -p "$W/server/utils"
cp "$ROOT"/../server/db.js "$W/server/" 2>/dev/null || true
cp "$ROOT"/../server/config.js "$W/server/" 2>/dev/null || true
cp "$ROOT"/../server/utils/*.js "$W/server/utils/" 2>/dev/null || true
cp "$ROOT"/tests/write-path/idb-shim.mjs "$W/"
cp "$(dirname "${BASH_SOURCE[0]}")/run.mjs" "$W/"
cd "$W" && node run.mjs
