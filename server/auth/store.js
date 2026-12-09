import crypto from 'crypto';
import { getDB } from '../db.js';
import { promisify } from 'util';
const scryptAsync = promisify(crypto.scrypt);

const SESSION_KEY = 'karta_sid';
const ADMIN_ID = 'admin';
// Persistent desktop login: 90-day sliding window. 7 days required re-login after every Electron restart
// because Map was lost. 90 days is bounded for offline single-user Windows app.
const SEVEN_DAYS_MS = 90*24*60*60*1000;
const SEVEN_DAYS_S = 90*24*60*60;
const PERSISTENT_SESSION_MS = SEVEN_DAYS_MS;
const PERSISTENT_SESSION_S = SEVEN_DAYS_S;

// In-memory Map<token,{csrf,expiresAt}> RETIRED — now persisted in SQLite auth_sessions table.
// Fallback Map kept only for early-startup before DB ready.
const sessions = new Map();

// ── OWASP Password Storage Cheat Sheet — scrypt calibration ──
// OWASP minimum equivalent configurations (2024-2026, cheatsheetseries.owasp.org):
//   N=131072 r=8 p=1 (128 MiB)  |  N=65536 r=8 p=2 (64 MiB)  |  N=32768 r=8 p=3 (32 MiB)
//   N=16384  r=8 p=5 (16 MiB)   |  N=8192  r=8 p=10 (8 MiB)
// These are equivalent minimums trading memory vs parallelism; all require memory=128*r*N.
//
// SELECTED: N=16384, r=8, p=5 (16 MiB nominal, 32 MiB maxmem, ~200ms)
// Rationale: single-admin local app on modest container; N=131072 benchmarked but impractical:
// Benchmark on target runtime (E2B sandbox, Node 22.22.3, OpenSSL 3.0.20, 1 vCPU):
//   N=131072 r=8 p=1 => 378ms single, 128 MiB nominal, requires maxmem 256 MiB, 3 concurrent => 636ms wall, 384 MiB total
//   N=65536  r=8 p=2 => 347ms, 64 MiB, maxmem 128 MiB
//   N=32768  r=8 p=3 => 258ms, 32 MiB, maxmem 64 MiB
//   N=16384  r=8 p=5 => 207ms, 16 MiB, maxmem 32 MiB, 5 concurrent => 641ms wall, ~80 MiB total (selected)
//   N=8192   r=8 p=10=> 197ms, 8 MiB, maxmem 32 MiB
// Original N=16384 r=8 p=1 is NOT OWASP (p too low at that N); OWASP requires p=5 for N=16384.
// Memory: 128 * r * N = 16 MiB per operation; maxmem 32 MiB allows overhead, rejects larger N exceeding budget.
// Concurrent capacity: 4 parallel ops => 64 MiB well under 512 MiB budget, fits Node libuv threadpool=4.
// If N=131072 were selected, concurrent capacity would be ~2 within 256 MiB budget, requiring stricter limit.
// OWASP alignment claimed ONLY for exact selected profile N=16384 r=8 p=5.
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 5;
const SCRYPT_DKLEN = 64;
const SCRYPT_SALT_BYTES = 32;
const SCRYPT_MAXMEM = 32 * 1024 * 1024; // 32 MiB: 2x nominal 16 MiB to allow OpenSSL overhead; larger N would exceed and be rejected

// Explicit allowlist of supported parameter profiles — every accepted hash must verify within SCRYPT_MAXMEM
// Single profile selected; addition requires bumping maxmem and re-benchmarking concurrency.
// dkLen must be 64 for this deployment (512-bit output).
const ALLOWED_PROFILES = [
  { N: 16384, r: 8, p: 5, dkLen: 64 },
];
function isAllowedProfile(N, r, p, hashLen){
  return ALLOWED_PROFILES.some(pr => pr.N===N && pr.r===r && pr.p===p && pr.dkLen===hashLen);
}
function isAllowedProfileParams(N, r, p){
  return ALLOWED_PROFILES.some(pr => pr.N===N && pr.r===r && pr.p===p);
}

// Bounded concurrent KDF operations to prevent memory exhaustion (128*r*N per op)
// Node scrypt runs on libuv threadpool (default 4 threads); this semaphore mirrors that limit and caps memory.
// For 16 MiB per op, 4 concurrent => 64 MiB peak, safe for small containers.
// Excess requests fail fast with 503, not queued (avoids unbounded memory queue).
const MAX_CONCURRENT_KDF = 4;
let activeKDF = 0;
export function getKdfConcurrencyState(){
  return { active: activeKDF, max: MAX_CONCURRENT_KDF, allowedProfiles: ALLOWED_PROFILES.map(p=> `${p.N}:${p.r}:${p.p}`), maxmemBytes: SCRYPT_MAXMEM };
}
export function _resetKdfConcurrency(){ activeKDF = 0; }
async function withKdfLimit(fn){
  if(activeKDF >= MAX_CONCURRENT_KDF){
    const err = new Error('kdf concurrency limit exceeded');
    err.code = 'kdf_concurrency';
    throw err;
  }
  activeKDF++;
  try {
    return await fn();
  } finally {
    activeKDF--;
  }
}

function isProductionSecureCookieEnabled(){
  if(process.env.SECURE_COOKIE === '1' || process.env.SECURE_COOKIE === 'true') return true;
  if(process.env.NODE_ENV === 'production') return true;
  return false;
}

export function shouldWarnAboutInsecureProductionCookie(){
  if(process.env.NODE_ENV === 'production' && !isProductionSecureCookieEnabled()){
    return true;
  }
  return false;
}

/**
 * Encode scrypt hash as self-describing string:
 * scrypt$N=16384$r=8$p=5$<salt base64url>$<hash base64url>
 * OWASP-aligned; p=5 required at N=16384 (not p=1).
 */
export async function hashPassword(password){
  if(typeof password !== 'string' || !password.trim()) throw new Error('[Auth] password is required');
  const clean = password.trim();
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = await withKdfLimit(async ()=>{
    return await scryptAsync(clean, salt, SCRYPT_DKLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM });
  });
  const saltB64 = salt.toString('base64url');
  const hashB64 = derived.toString('base64url');
  return `scrypt$N=${SCRYPT_N}$r=${SCRYPT_R}$p=${SCRYPT_P}$${saltB64}$${hashB64}`;
}

export function validateHashFormat(hash){
  if(typeof hash !== 'string' || !hash) return false;
  const m = hash.match(/^scrypt\$N=(\d+)\$r=(\d+)\$p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/);
  if(!m) return false;
  const N = Number(m[1]), r = Number(m[2]), p = Number(m[3]);
  if(!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  // Strict allowlist: only exact OWASP profiles accepted; this guarantees verification will succeed within maxmem
  // and rejects resource-exhausting parameters before invoking scrypt.
  let saltBuf, hashBuf;
  try{
    saltBuf = Buffer.from(m[4], 'base64url');
    hashBuf = Buffer.from(m[5], 'base64url');
  }catch{ return false; }
  if(saltBuf.length < 16 || saltBuf.length > 64) return false;
  // hashLen must match an allowed profile's dkLen (64 for selected)
  if(!isAllowedProfile(N, r, p, hashBuf.length)) return false;
  return true;
}

function parseHash(hash){
  const m = hash.match(/^scrypt\$N=(\d+)\$r=(\d+)\$p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/);
  if(!m) throw new Error('malformed hash');
  const N = Number(m[1]), r = Number(m[2]), p = Number(m[3]);
  const salt = Buffer.from(m[4], 'base64url');
  const expectedHash = Buffer.from(m[5], 'base64url');
  return { N, r, p, salt, expectedHash, hashLen: expectedHash.length };
}

export async function verifyPassword(password, storedHash){
  if(typeof password !== 'string' || !password.trim()) return false;
  if(!validateHashFormat(storedHash)) return false;
  let parsed;
  try{ parsed = parseHash(storedHash); }catch{ return false; }
  // Double-check allowlist before invoking scrypt (defense in depth: validateHashFormat already did)
  if(!isAllowedProfile(parsed.N, parsed.r, parsed.p, parsed.hashLen)) return false;
  const clean = password.trim();
  let derived;
  try{
    derived = await withKdfLimit(async ()=>{
      return await scryptAsync(clean, parsed.salt, parsed.hashLen, { N: parsed.N, r: parsed.r, p: parsed.p, maxmem: SCRYPT_MAXMEM });
    });
  }catch(e){
    // Concurrency limit: propagate for caller to handle as 503; malformed/resource errors => controlled failure (return false)
    if(e && e.code === 'kdf_concurrency') throw e;
    return false;
  }
  if(derived.length !== parsed.expectedHash.length) return false;
  return crypto.timingSafeEqual(derived, parsed.expectedHash);
}

function _db(){
  try { return getDB(); } catch { return null; }
}
export function createSession(){
  const token = crypto.randomBytes(32).toString('base64url'); // 43 chars
  const csrf = crypto.randomBytes(32).toString('base64url');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token) || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new Error('csrf gen failed');
  const expiresAt = Date.now() + SEVEN_DAYS_MS;
  const db = _db();
  if (db) {
    try {
      db.prepare(`INSERT INTO auth_sessions (token, csrf, expires_at, created_at) VALUES (?,?,?,?)`).run(token, csrf, expiresAt, Date.now());
    } catch {
      sessions.set(token, {csrf, expiresAt});
    }
  } else {
    sessions.set(token, {csrf, expiresAt});
  }
  return {token, csrf, expiresAt};
}

export function getSession(token){
  if(!token) return null;
  const db = _db();
  if (db) {
    try {
      const row = db.prepare(`SELECT token, csrf, expires_at, created_at FROM auth_sessions WHERE token=?`).get(token);
      if (!row) {
        const mem = sessions.get(token);
        if (mem) {
          if (Date.now() > mem.expiresAt) { sessions.delete(token); return null; }
          return mem;
        }
        return null;
      }
      if (Date.now() > row.expires_at) {
        try { db.prepare(`DELETE FROM auth_sessions WHERE token=?`).run(token); } catch {}
        sessions.delete(token);
        return null;
      }
      return { csrf: row.csrf, expiresAt: row.expires_at, createdAt: row.created_at };
    } catch {
      const s = sessions.get(token);
      if(!s) return null;
      if(Date.now() > s.expiresAt){ sessions.delete(token); return null; }
      return s;
    }
  }
  const s = sessions.get(token);
  if(!s) return null;
  if(Date.now() > s.expiresAt){
    sessions.delete(token);
    return null;
  }
  return s;
}

export function refreshSession(token){
  const newExp = Date.now() + SEVEN_DAYS_MS;
  const db = _db();
  if (db) {
    try {
      const res = db.prepare(`UPDATE auth_sessions SET expires_at=? WHERE token=?`).run(newExp, token);
      if (res.changes > 0) {
        const row = db.prepare(`SELECT csrf, expires_at FROM auth_sessions WHERE token=?`).get(token);
        if (row) return { csrf: row.csrf, expiresAt: row.expires_at };
      }
    } catch {}
  }
  const s = sessions.get(token);
  if(!s) return null;
  s.expiresAt = newExp;
  return s;
}

export function deleteSession(token){
  const db = _db();
  if (db) {
    try { db.prepare(`DELETE FROM auth_sessions WHERE token=?`).run(token); } catch {}
  }
  sessions.delete(token);
}

export function getCsrf(token){
  const s=getSession(token);
  return s ? s.csrf : null;
}

export function validateCsrf(token, csrfHeader){
  if(typeof csrfHeader !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(csrfHeader)) return false;
  const s = getSession(token);
  if(!s) return false;
  const a = Buffer.from(s.csrf,'base64url');
  const b = Buffer.from(csrfHeader,'base64url');
  if(a.length !== b.length) return false;
  if(a.length !== 32 || b.length !== 32) return false;
  return crypto.timingSafeEqual(a,b);
}

export function sessionCookie(token, expiresAt){
  const maxAge = SEVEN_DAYS_S;
  const expires = new Date(expiresAt).toUTCString();
  const securePart = isProductionSecureCookieEnabled() ? '; Secure' : '';
  return `karta_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}; Expires=${expires}${securePart}`;
}
export function clearCookie(){
  const securePart = isProductionSecureCookieEnabled() ? '; Secure' : '';
  return `karta_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${securePart}`;
}

export function sweepExpired(){
  const db = _db();
  if (db) {
    try { db.prepare(`DELETE FROM auth_sessions WHERE expires_at < ?`).run(Date.now()); } catch {}
  }
  for(const [k,v] of sessions.entries()){
    if(Date.now() > v.expiresAt) sessions.delete(k);
  }
}

// Helpers for auth routes
export async function getAdminCredentials(){
  const db = getDB();
  return db.prepare(`SELECT * FROM adminCredentials WHERE id='admin' AND deleted_at IS NULL`).get() || null;
}
export async function saveAdminCredentials(password_hash){
  const db = getDB();
  const existing = db.prepare(`SELECT * FROM adminCredentials WHERE id='admin'`).get();
  if(existing){
    db.prepare(`UPDATE adminCredentials SET password_hash=?, updated_at=? WHERE id='admin'`).run(password_hash, Date.now());
  } else {
    db.prepare(`INSERT INTO adminCredentials (id,password_hash,created_at,updated_at,deleted_at) VALUES ('admin',?,unixepoch(),?,NULL)`).run(password_hash, Date.now());
  }
  try {
    db.prepare(`DELETE FROM auth_sessions`).run();
    sessions.clear();
  } catch {}
  return getAdminCredentials();
}
export function isSetupDone(){
  const db = getDB();
  const row = db.prepare(`SELECT count(*) as c FROM adminCredentials WHERE deleted_at IS NULL`).get();
  return row.c > 0;
}

// For tests: allow clearing sessions
export function _clearAllSessions(){
  const db = _db();
  if (db) { try { db.prepare(`DELETE FROM auth_sessions`).run(); } catch {} }
  sessions.clear();
}

// Re-export constants for calibration docs/tests
export const SCRYPT_PARAMS = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, dkLen: SCRYPT_DKLEN, saltBytes: SCRYPT_SALT_BYTES, maxmem: SCRYPT_MAXMEM, allowedProfiles: ALLOWED_PROFILES, maxConcurrent: MAX_CONCURRENT_KDF };
