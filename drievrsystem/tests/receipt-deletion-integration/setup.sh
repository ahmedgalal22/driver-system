#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# Run integration in isolated temp DB — does not touch user's DATA_DIR
cd "$ROOT"
node drievrsystem/tests/receipt-deletion-integration/run.mjs
