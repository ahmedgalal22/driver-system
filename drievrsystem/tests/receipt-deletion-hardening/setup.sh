#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
W="${TMPDIR:-/tmp}/wpt-receipt-deletion-hardening"
rm -rf "$W"; mkdir -p "$W/services"
cp "$ROOT/money.js" "$W/" 2>/dev/null || true
cp "$ROOT/services/apiClient.js" "$W/services/"
cp "$ROOT/services/receiptDeleteService.js" "$W/services/"
cp "$(dirname "${BASH_SOURCE[0]}")/run.mjs" "$W/"
cd "$W" && node run.mjs
