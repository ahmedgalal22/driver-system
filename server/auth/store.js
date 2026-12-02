import crypto from 'crypto';
import { getDB } from '../db.js';

const SESSION_KEY = 'karta_sid';
const ADMIN_ID = 'admin';
const SEVEN_DAYS_MS = 7*24*60*60*1000;
const SEVEN_DAYS_S = 7*24*60*60;

// In-memory Map<token,{csrf,expiresAt}>
const sessions = new Map();

function toHex(buf){ return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join(''); }

export async function hashPassword(password){
  if(typeof password !== 'string' || !password.trim()) throw new Error('[Auth] password is required');
  const enc = new TextEncoder().encode(password.trim());
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return toHex(buf);
}

export function validateHashFormat(hash){
  if(typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) return false;
  return true;
}

export function timingSafeEqualHex(aHex, bHex){
  // strict 64 hex validation before conversion, equal-length check
  if(!validateHashFormat(aHex) || !validateHashFormat(bHex)) return false;
  const ab = Buffer.from(aHex,'hex');
  const bb = Buffer.from(bHex,'hex');
  if(ab.length !== 32 || bb.length !== 32) return false;
  if(ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export async function verifyPassword(password, storedHash){
  if(typeof password !== 'string' || !password.trim()) throw new Error('[Auth] password is required');
  if(!validateHashFormat(storedHash)) return false;
  const expected = await hashPassword(password.trim());
  // Use timingSafeEqual only after equal lengths (both 32B)
  const a = Buffer.from(expected,'hex');
  const b = Buffer.from(storedHash,'hex');
  if(a.length !== b.length) return false;
  return crypto.timingSafeEqual(a,b);
}

export function createSession(){
  const token = crypto.randomBytes(32).toString('base64url'); // 43 chars
  const csrf = crypto.randomBytes(32).toString('base64url');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token) || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new Error('csrf gen failed');
  const expiresAt = Date.now() + SEVEN_DAYS_MS;
  sessions.set(token, {csrf, expiresAt});
  return {token, csrf, expiresAt};
}

export function getSession(token){
  if(!token) return null;
  const s = sessions.get(token);
  if(!s) return null;
  if(Date.now() > s.expiresAt){
    sessions.delete(token);
    return null;
  }
  return s;
}

export function refreshSession(token){
  const s = sessions.get(token);
  if(!s) return null;
  s.expiresAt = Date.now() + SEVEN_DAYS_MS;
  return s;
}

export function deleteSession(token){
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
  // timingSafeEqual only after equal length
  if(a.length !== 32 || b.length !== 32) return false;
  return crypto.timingSafeEqual(a,b);
}

export function sessionCookie(token, expiresAt){
  const maxAge = SEVEN_DAYS_S;
  const expires = new Date(expiresAt).toUTCString();
  // Secure omitted entirely for http://127.0.0.1:PORT (never Secure=false)
  // HttpOnly; SameSite=Lax; Path=/; Max-Age; Expires; No Domain
  return `karta_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}; Expires=${expires}`;
}
export function clearCookie(){
  return `karta_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export function sweepExpired(){
  for(const [k,v] of sessions.entries()){
    if(Date.now() > v.expiresAt) sessions.delete(k);
  }
}

// On restart Map is empty → all sessions invalidated (spec)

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
  return getAdminCredentials();
}
export function isSetupDone(){
  const db = getDB();
  const row = db.prepare(`SELECT count(*) as c FROM adminCredentials WHERE deleted_at IS NULL`).get();
  return row.c > 0;
}
