/**
 * kartaDbProbe.js
 *
 * Answers one question about a file: is this a Karta database?
 *
 * The answer decides whether the app may open the file for writing. It is a
 * read-only probe (SQLite is opened with readOnly), it never creates, moves or
 * deletes anything, and it is used in two places:
 *   - server/db.js — refuse to open a karta.db that belongs to another program
 *   - server/config.js — adopt the old default folder only when it really holds
 *     a Karta database
 */
import fs from 'fs';
import { DatabaseSync } from 'node:sqlite';

// Tables that identify a Karta database. Kept in sync with STORES in server/db.js.
export const KARTA_SIGNATURE_TABLES = [
  'adminCredentials','vehicles','vehicle_ledger','offices','loadPrices',
  'receipts','vehicleOwners','drivers','receipt_rows','mainCapitalTreasury'
];

/**
 * @returns {{kind:'missing'|'empty'|'karta'|'foreign'|'not-sqlite'|'unreadable', tables:string[], kartaTables?:string[], error?:string}}
 *   missing    — no such file
 *   empty      — a SQLite file with no tables yet (a fresh database, safe to initialise)
 *   karta      — contains at least one Karta table
 *   foreign    — a SQLite database with tables, none of them Karta's
 *   not-sqlite — the file is not a SQLite database
 *   unreadable — the file exists but could not be read (permissions, lock, …)
 */
export function probeKartaDatabase(dbPath){
  if(!dbPath) return { kind:'missing', tables:[] };
  let stat;
  try{ stat = fs.statSync(dbPath); }
  catch{ return { kind:'missing', tables:[] }; }
  if(!stat.isFile()) return { kind:'foreign', tables:[], error:'not a regular file' };

  let conn = null;
  try{
    conn = new DatabaseSync(dbPath, { readOnly: true });
    let tables;
    try{
      tables = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>String(r.name));
    }catch(e){
      // SQLite opens lazily: a file that is not a database fails on first read.
      return { kind:'not-sqlite', tables:[], error:String((e && e.message) || e) };
    }
    if(tables.length === 0) return { kind:'empty', tables };
    const kartaTables = tables.filter(t=>KARTA_SIGNATURE_TABLES.includes(t));
    if(kartaTables.length > 0) return { kind:'karta', tables, kartaTables };
    return { kind:'foreign', tables };
  }catch(e){
    return { kind:'unreadable', tables:[], error:String((e && e.message) || e) };
  }finally{
    try{ if(conn) conn.close(); }catch{}
  }
}
