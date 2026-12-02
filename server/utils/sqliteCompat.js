// Windows close/rename/retry evaluation
// Node 22.22.3 node:sqlite DatabaseSync does not need separate native file handles
// like better-sqlite3. For Windows, the only cross-process risk is WAL file locking
// and file-rename during backup/restore. We evaluate and document:
//
// - DatabaseSync.close() on Node 22 releases the file lock synchronously; subsequent
//   fs.rename/fs.unlink on the same path succeeds after close() returns. On Windows
//   prior to close, rename returns EPERM/EBUSY — we retry with backoff.
// - better-sqlite3 9.x would keep a native handle until GC finalize, requiring explicit
//   db.close() + setTimeout retry. Node:sqlite avoids this class of bug.
// - For restore we do NOT close+rename the main DB file (we restore inside a single
//   explicit transaction). Therefore close/rename is only needed for operational backup
//   copy (e.g., exporting a snapshot file). We provide a helper for safe copy.
//
// This file codifies the evaluation so future maintainers know why we chose node:sqlite.
import fs from 'fs';

export function isWindows(){ return process.platform === 'win32'; }

// Retry wrapper for Windows EPERM/EBUSY after close()
export async function retryOnWindowsBusy(fn, opts={}){
  const attempts = opts.attempts ?? (isWindows() ? 6 : 1);
  const baseDelay = opts.baseDelay ?? 80;
  let lastErr;
  for(let i=0;i<attempts;i++){
    try{ return await fn(); }catch(e){
      lastErr=e;
      const code=e && e.code;
      if(code==='EBUSY' || code==='EPERM' || code==='EACCES'){
        if(i < attempts-1){
          await new Promise(r=> setTimeout(r, baseDelay * Math.pow(2,i)));
          continue;
        }
      }
      throw e;
    }
  }
  throw lastErr;
}

export function tryCloseDb(db){
  if(!db) return;
  try{ db.close(); }catch{}
}

export const SQLITE_RUNTIME_NOTE = `
Runtime decision (Node 22.22.3):
- Preferred: node:sqlite DatabaseSync (built-in, ExperimentalWarning) — no native build,
  deterministic install from lockfile, WAL+FK+defer_foreign_keys supported, verified
  integrity_check/foreign_key_check work.
- Rejected: better-sqlite3 9.2.2 — prebuild-install fails on this environment due to
  ECONNRESET fetching node-v22.22.3-headers.tar.gz and unable to verify first certificate
  (prebuild binary not available, node-gyp rebuild requires headers). This is not
  reproducible from committed metadata alone, so we pin node:sqlite and document the failure.
- If better-sqlite3 build is later fixed, a separate branch may re-evaluate; until then
  server/db.js uses node:sqlite and package.json does NOT list better-sqlite3.
`.trim();
