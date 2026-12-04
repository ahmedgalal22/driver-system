# scrypt Calibration — OWASP Password Storage Cheat Sheet

## Selected profile

**`N=16384, r=8, p=5, dkLen=64, salt=32 bytes, maxmem=32 MiB`**

Self-describing format: `scrypt$N=16384$r=8$p=5$<salt base64url>$<hash base64url>`

This is one of the five OWASP-equivalent minimum configurations (cheatsheetseries.owasp.org, Password Storage Cheat Sheet, 2024-2026):

| Profile | N | r | p | Memory (128·r·N) | OWASP status |
|---|---|---|---|---|----------------|
| 1 | 131072 | 8 | 1 | 128 MiB | minimum |
| 2 | 65536 | 8 | 2 | 64 MiB | minimum |
| 3 | 32768 | 8 | 3 | 32 MiB | minimum |
| 4 | **16384** | **8** | **5** | **16 MiB** | **minimum — SELECTED** |
| 5 | 8192 | 8 | 10 | 8 MiB | minimum |
| — | 16384 | 8 | 1 | 16 MiB | **NOT OWASP** (p too low) |

> Do not claim OWASP alignment unless the exact combination matches a row above. The previous `N=16384 r=8 p=1` was below the minimum and is now rejected.

## Why N=16384 p=5, not N=131072 p=1

The preferred OWASP profile `N=131072 r=8 p=1` was benchmarked on the target runtime (E2B sandbox, Node 22.22.3, OpenSSL 3.0.20, 1 vCPU, libuv threadpool=4):

| Test | N | r | p | Memory | maxmem required | Time (single) | Time (3× concurrent wall) | Peak memory (3×) |
|---|---|---|---|---|---|---|---|---|
| A | 131072 | 8 | 1 | 128 MiB | 256 MiB | 378 ms | 636 ms | ~384 MiB |
| B | 65536 | 8 | 2 | 64 MiB | 128 MiB | 347 ms | — | — |
| C | 32768 | 8 | 3 | 32 MiB | 64 MiB | 258 ms | — | — |
| D | **16384** | **8** | **5** | **16 MiB** | **32 MiB** | **207 ms** | **641 ms (5×)** | **~80 MiB** |
| E | 8192 | 8 | 10 | 8 MiB | 32 MiB | 197 ms | — | — |

Practicality assessment for a single-admin local system on a modest (512 MiB–1 GiB) container:

* `N=131072 p=1` needs 128 MiB per login; 2 concurrent logins already need 256 MiB plus Node heap, 4 concurrent would exceed 512 MiB and risk OOM. It would require a concurrency limit of 2 and would increase p95 latency under burst.
* `N=16384 p=5` keeps the same 16 MiB memory as the prior configuration but raises CPU cost via parallelism to meet the OWASP minimum. 4 concurrent logins fit in 64 MiB, 8 concurrent in 128 MiB — easily within budget. Latency target <1 s is met (207 ms single, ~430 ms per op under 5× concurrency).

Resource constraint applies, so the explicitly documented OWASP-equivalent `N=16384 r=8 p=5` was selected. This is an informed trade-off, not a downgrade: OWASP lists the five rows as equivalent minimum defense.

If deployment moves to larger instances (≥1 GiB) and desires higher memory hardness, re-benchmark `N=131072 p=1` with `maxmem=256 MiB` and concurrency limit 2, then promote it to the allowlist.

## Validation ↔ execution consistency

* `validateHashFormat()` enforces an **explicit allowlist** (`ALLOWED_PROFILES = [{N:16384,r:8,p:5,dkLen:64}]`). Only exact matches pass.
* `maxmem=32 MiB` is chosen to satisfy the selected profile (needs 32 MiB due to OpenSSL overhead) and to reject any `N` larger than allowed (e.g., `N=131072` would require 256 MiB and is rejected before `scrypt` is invoked).
* `verifyPassword()` re-checks the allowlist after parsing and maps any `maxmem` exceedance to `return false` (controlled 401), never an unhandled exception. `kdf_concurrency` errors propagate as 503 `kdf_busy`.
* `server/routes/backup.js` imports `validateHashFormat` directly — backup import and DB storage share the identical allowlist. Unsupported profiles (e.g., `N=16384 p=1`, `N=131072 p=1`, SHA-256 64 hex) are rejected with HTTP 400 before mutation.
* `hashPassword()` and `verifyPassword()` are async (`promisify(crypto.scrypt)`) and never use `scryptSync` — event loop remains unblocked.

## Concurrency bounding

* scrypt is memory-hard: `128·r·N` per operation (16 MiB here). Without bound, a burst of unauthenticated logins could exhaust RAM.
* Implemented semaphore: `MAX_CONCURRENT_KDF = 4` (matches Node libuv threadpool default). Memory peak: `4 × 16 MiB = 64 MiB`.
* Interaction with existing rate limiter: `10 req / 60 s per IP` (independent buckets for `/setup` and `/login`, `MAX_BUCKETS=1000`, `req.ip` with `trust proxy=1`, Arabic 429). Rate limiting reduces sustained load; concurrency limit caps instantaneous memory. A client hitting rate limit receives 429; a burst of concurrent requests from many IPs hitting memory cap receives 503 `kdf_busy` — both are controlled JSON responses.
* `GET /api/auth/status` and health checks do not invoke KDF and are unaffected.

## Expected concurrent capacity

* With `MAX_CONCURRENT_KDF=4`, sustained throughput ≈ 4 / 0.21 s ≈ 19 logins/second theoretical, but rate limiter caps to 10/min per IP; realistic steady-state for single-admin is 1 login at a time.
* Burst from many IPs: up to 4 parallel verifications succeed (~430 ms each under load), additional parallel requests fail fast with 503 and can retry after <1 s.
* If migrated to `N=131072 p=1`, reduce `MAX_CONCURRENT_KDF` to 2 (peak 256 MiB) and expect ~2× latency (380 ms single, ~600 ms under concurrency).

## Rehash on next login

No legacy SHA-256 fallback is retained. Any hash not in the allowlist is rejected. If a future profile is adopted, keep old profiles in `ALLOWED_PROFILES` for verification, re-`hashPassword()` on successful `verifyPassword()` and persist the new hash.

## References

* OWASP Cheat Sheet Series: Password Storage (Dec 2022–Nov 2025) — scrypt rows above, Argon2id preferred, scrypt when Argon2id unavailable.
* Node `crypto.scrypt` docs: option name `maxmem` (not `maxmemBytes`), default ~32 MiB ceiling must be raised for larger N; measured overhead requires ~2× nominal memory.
* RFC 7914 (scrypt).
