import path from 'path';
import os from 'os';
import crypto from 'crypto';

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.env.APPDATA || process.env.HOME || os.homedir(), 'Karta');

function fnv1a(str){
  let h = 0x811c9dc5;
  for(let i=0;i<str.length;i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function normalizedDataDir(p){
  let n = path.resolve(p); n=n.replace(/\/+$/,''); return n.toLowerCase();
}
export function getPort(dataDir = DATA_DIR){
  const norm = normalizedDataDir(dataDir);
  return 33100 + (fnv1a(norm) % 10000);
}
export const PORT = Number(process.env.PORT) || getPort(DATA_DIR);
export const EXPECTED_ORIGIN = `http://127.0.0.1:${PORT}`;
export const DB_PATH = path.join(DATA_DIR, 'karta.db');
export const RESTORE_MARKER_PATH = path.join(DATA_DIR, 'karta.db.restore-in-progress.json');
export const TMP_DB_PATH = path.join(DATA_DIR, 'karta.db.tmp');
export const ROLLBACK_DB_PATH = path.join(DATA_DIR, 'karta.db.rollback');

export function isProductionSecureCookieEnabled(){
  if(process.env.SECURE_COOKIE === '1' || process.env.SECURE_COOKIE === 'true') return true;
  if(process.env.NODE_ENV === 'production') return true;
  return false;
}

export { DATA_DIR };
