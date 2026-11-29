/**
 * database.js — IndexedDB layer (Phase 1)
 * Public API: DB.* — unchanged for MySQL migration (Phase 2)
 */

/**
 * database.js — IndexedDB Abstraction Layer
 * ─────────────────────────────────────────────────────────────────────────────
 * PHASE 1: IndexedDB implementation.
 * PHASE 2: Replace internals only — public API (DB.*) stays identical.
 *
 * PUBLIC API (never changes between phases):
 *   DB.getAll(store, filters?)       → Promise<Array>
 *   DB.getById(store, id)            → Promise<Object|null>
 *   DB.getByIndex(store, index, val) → Promise<Array>
 *   DB.add(store, payload)           → Promise<Object>       ← injects timestamps
 *   DB.update(store, id, patch)      → Promise<Object>
 *   DB.delete(store, id)             → Promise<Object>       ← soft-delete
 *   DB.hardDelete(store, id)         → Promise<void>         ← permanent (rare)
 *   DB.transaction(ops)              → Promise<Array>        ← atomic batch
 *   DB.transaction(async (tx) => {})
 *                                      → Promise<*>          ← scoped reads/writes
 *   DB.findByFields(store, filters)  → Promise<Array>
 *
 * STORES / SCHEMA defined in DB.STORES below.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const DB = (() => {

  // ─── CONFIGURATION ──────────────────────────────────────────────────────────

  const DB_NAME    = 'Operating System';
  const DB_VERSION = 1;

  const STORES = {

    adminCredentials: {
      name: 'adminCredentials',
      keyPath: 'id',
      autoIncrement: false,
      indexes: [],
    },

    vehicles: {
      name: 'vehicles',
      keyPath: 'id',
      autoIncrement: true,
      indexes: [
        { name: 'by_plate',    keyPath: 'plate',      options: { unique: false } },
        { name: 'by_office',   keyPath: 'office_id',  options: { unique: false } },
        { name: 'by_deleted',  keyPath: 'deleted_at' },
      ],
    },

    /**
     * vehicle_ledger: normalised financial events for owners/offices.
     * Key fields: owner_id/client_id, type, amount (cents), reference_type/id,
     * date, applied_at, is_reversed.
     */
    vehicle_ledger: {
      name: 'vehicle_ledger',
      keyPath: 'id',
      autoIncrement: true,
      indexes: [
        { name: 'by_vehicle',            keyPath: 'vehicle_id',                      options: { unique: false } },
        { name: 'by_reference_id',       keyPath: 'reference_id',                    options: { unique: false } },
        { name: 'by_reference_type',     keyPath: 'reference_type',                  options: { unique: false } },
        { name: 'by_effect',             keyPath: 'effect',                          options: { unique: false } },
        { name: 'by_type',               keyPath: 'type',                            options: { unique: false } },
        { name: 'by_is_reversed',        keyPath: 'is_reversed',                     options: { unique: false } },
        { name: 'by_ref_active',         keyPath: ['reference_id', 'is_reversed'],   options: { unique: false } },
        { name: 'by_deleted',            keyPath: 'deleted_at' },
      ],
    },

    offices: {
      name: 'offices',
      keyPath: 'id',
      autoIncrement: true,
      indexes: [
        { name: 'by_name',    keyPath: 'name',    options: { unique: true } },
        { name: 'by_deleted', keyPath: 'deleted_at' },
      ],
    },

    /**
     * loadPrices: global route/price reference records.
     * canonical_route exists only while a route is active. Soft deletion clears
     * it so the same route can later be rediscovered at price zero.
     */
    loadPrices: {
      name: 'loadPrices',
      keyPath: 'id',
      autoIncrement: false,
      indexes: [
        { name: 'by_canonical_route', keyPath: 'canonical_route', options: { unique: true } },
        { name: 'by_deleted', keyPath: 'deleted_at' },
      ],
    },

    /**
     * receipts: dispatch/payment documents (كارتات).
     * UUID keyPath. Money fields stored as integer cents.
     */
    receipts: {
      name: 'receipts',
      keyPath: 'id',
      autoIncrement: false,
      indexes: [
        { name: 'by_deleted',  keyPath: 'deleted_at' },
      ],
    },

    /**
     * vehicleOwners: vehicle owners (clients).
     */
    vehicleOwners: {
      name          : 'vehicleOwners',
      keyPath       : 'id',
      autoIncrement : false,
      indexes: [
        { name: 'by_name',     keyPath: 'name',     options: { unique: false } },
        { name: 'by_deleted',  keyPath: 'deleted_at' },
      ],
    },

    /**
     * drivers: driver name cache for receipt datalists.
     */
    drivers: {
      name          : 'drivers',
      keyPath       : 'id',
      autoIncrement : true,
      indexes: [
        { name: 'by_name',     keyPath: 'name',     options: { unique: false } },
        { name: 'by_phone',    keyPath: 'phone',    options: { unique: false } },
        { name: 'by_deleted',  keyPath: 'deleted_at' },
      ],
    },

    /** receipt_rows: normalized receipt row entities (first-class financial entity) */
    receipt_rows: {
      name          : 'receipt_rows',
      keyPath       : 'row_id',
      autoIncrement : false,
      indexes: [
        { name: 'by_receipt',        keyPath: 'receipt_id',                    options: { unique: false } },
        { name: 'by_driver',         keyPath: 'driver_id',                     options: { unique: false } },
        { name: 'by_vehicle',        keyPath: 'vehicle_id',                    options: { unique: false } },
        { name: 'by_receipt_driver', keyPath: ['receipt_id', 'driver_id'],     options: { unique: false } },
      ],
    },

    /**
     * mainCapitalTreasury: owner primary capital book for the embedded
     * Dashboard section. It is intentionally separate from vehicle_ledger.
     */
    mainCapitalTreasury: {
      name          : 'mainCapitalTreasury',
      keyPath       : 'id',
      autoIncrement : false,
      indexes: [
        { name: 'by_type',     keyPath: 'type',       options: { unique: false } },
        { name: 'by_deleted',  keyPath: 'deleted_at',  options: { unique: false } },
      ],
    },

  };

  // ─── INTERNAL STATE ──────────────────────────────────────────────────────────

  let _db = null; // IDBDatabase instance
  let _readyPromise = null; // single source of truth for readiness

  // ─── SCHEMA LIFECYCLE ────────────────────────────────────────────────────────

  function _schema_error(message) {
    return new Error(`[DB] ${message}`);
  }

  function _create_schema_for_fresh_database(db, schema) {
    for (const storeDef of Object.values(schema)) {
      const store = db.createObjectStore(storeDef.name, {
        keyPath       : storeDef.keyPath,
        autoIncrement : storeDef.autoIncrement,
      });
      for (const { name, keyPath, options } of (storeDef.indexes || [])) {
        store.createIndex(name, keyPath, options || {});
      }
    }
  }

  function _run_upgrade(event) {
    const db = event.target.result;
    const oldVersion = event.oldVersion;

    if (oldVersion === 0) {
      _create_schema_for_fresh_database(db, STORES);
      return;
    }
    throw _schema_error(
      `Existing database version ${oldVersion} is not supported by this build. No data was changed. Delete the IndexedDB database "${DB_NAME}" manually (DevTools → Application → IndexedDB → Delete, or clear site data) and reload to create a fresh database.`
    );
  }

  // ─── INIT ────────────────────────────────────────────────────────────────────

  /**
   * Open (or upgrade) the IndexedDB database.
   * Must be called once at app startup: await DB.init()
   */
  function init() {
    if (_readyPromise) return _readyPromise;

    _readyPromise = new Promise((resolve, reject) => {
      if (_db) return resolve(_db);

      const request = indexedDB.open(DB_NAME, DB_VERSION);
      let settled = false;
      let upgradeFailure = null;

      request.onupgradeneeded = (event) => {
        try {
          _run_upgrade(event);
        } catch (err) {
          upgradeFailure = err instanceof Error ? err : _schema_error(String(err));
          try { event.target.transaction.abort(); } catch (_) {}
        }
      };

      request.onsuccess = (event) => {
        const openedDb = event.target.result;
        if (settled) {
          openedDb.close();
          return;
        }

        _db = openedDb;
        _db.onversionchange = () => {
          _db.close();
          _db = null;
          _readyPromise = null;
          console.warn('[DB] Database version changed — connection closed. Reload this tab after the upgrade completes.');
        };

        settled = true;
        resolve(_db);
      };

      request.onerror = () => {
        if (settled) return;
        settled = true;
        _readyPromise = null;
        reject(upgradeFailure || _wrap_error('init', request.error));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        _readyPromise = null;
        reject(new Error('[DB] Upgrade blocked by another Karta tab or window. Close other tabs/windows using this database, then reload or retry.'));
      };
    });

    return _readyPromise;
  }

  // ─── INTERNAL HELPERS ────────────────────────────────────────────────────────

  async function _ensure_ready() {
    if (!_readyPromise) {
      await init();
      return;
    }
    await _readyPromise;
  }

  function _assert_ready() {
    if (!_db) throw new Error('[DB] Not initialised after init().');
  }

  function _wrap_error(context, err) {
    try {
      let msg;
      try {
        msg = err?.message ?? String(err ?? 'unknown error');
      } catch (_) {
        try { msg = String(err); } catch { msg = 'unknown error'; }
      }
      return new Error(`[DB:${context}] ${msg}`);
    } catch (_) {
      return new Error(`[DB:${context}] unknown error`);
    }
  }

  function _debug_enabled() {
    return typeof window !== 'undefined' && window.__DB_DEBUG__ === true;
  }

  function _debug_log(message, data) {
    if (!_debug_enabled()) return;
    if (data !== undefined) {
      console.info(`[DB:debug] ${message}`, data);
      return;
    }
    console.info(`[DB:debug] ${message}`);
  }

  function _assertNoPredicate(input) {
    if (typeof input === 'function') {
      throw new Error('[DB] predicate queries are not allowed');
    }
  }

  /**
   * Returns current timestamp (ms since epoch).
   */
  function _now() {
    return Date.now();
  }

  function _inject_timestamps(payload, isNew) {
    const now = Date.now();
    const next = { ...payload };
    next.updated_at = now;
    if (isNew) {
      next.created_at = now;
      next.deleted_at = null;
    }
    return next;
  }

  function _mergeUpdate(existing, patch) {
    const merged = { ...existing, ...patch };
    return merged;
  }

  /**
   * Open a single-store IDB transaction and return { tx, store }.
   * mode: 'readonly' | 'readwrite'
   */
  function _open_tx(storeName, mode = 'readonly') {
    _assert_ready();
    if (!_db.objectStoreNames.contains(storeName)) {
      throw new Error(`[DB] Invalid store: ${storeName}`);
    }
    const tx    = _db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    return { tx, store };
  }

  /**
   * Promisify a single IDBRequest.
   */
  function _req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror   = () => reject(request.error);
    });
  }

  // ─── PUBLIC API ───────────────────────────────────────────────────────────────

  /**
   * DB.getAll(store, filters?)
   * Returns all non-deleted records.
   */
  async function getAll(storeName, filters = null) {
    await _ensure_ready();
    _assert_ready();
    const { store } = _open_tx(storeName, 'readonly');
    const all = await _req(store.getAll());

    let result = all.filter((r) => r.deleted_at === null);

    if (filters) {
      result = result.filter((r) =>
        Object.entries(filters).every(([k, v]) => r[k] === v)
      );
    }

    return result;
  }

  /**
   * DB.getById(store, id)
   * Returns one record or null. Returns null if soft-deleted.
   */
  async function getById(storeName, id) {
    await _ensure_ready();
    _assert_ready();
    const { store } = _open_tx(storeName, 'readonly');
    const record = await _req(store.get(id));

    if (!record || record.deleted_at !== null) return null;
    return record;
  }

  /**
   * DB.getByIndex(store, indexName, value)
   * Returns all non-deleted records matching a specific index value.
   */
  async function getByIndex(storeName, indexName, value) {
    await _ensure_ready();
    _assert_ready();

    const { store } = _open_tx(storeName, 'readonly');
    const index      = store.index(indexName);

    const queryValue = Array.isArray(value) ? IDBKeyRange.only(value) : value;
    const all        = await _req(index.getAll(queryValue));

    return all.filter((r) => r.deleted_at === null);
  }

  /**
   * DB.findByFields(store, filters, options?)
   */
  async function findByFields(storeName, filters = {}, options = {}) {
    if (typeof arguments[1] === 'function') {
      throw new Error('[DB] predicate functions are forbidden');
    }
    _assertNoPredicate(filters);
    await _ensure_ready();
    _assert_ready();
    const { store } = _open_tx(storeName, 'readonly');
    const all = await _req(store.getAll());
    const includeDeleted = options?.includeDeleted === true;

    return all.filter((record) => {
      if (!includeDeleted && record?.deleted_at !== null) return false;
      return Object.entries(filters || {}).every(([key, value]) => record?.[key] === value);
    });
  }

  /**
   * DB.add(store, payload)
   * Inserts a new record. Injects timestamp fields automatically.
   */
  async function add(storeName, payload) {
    await _ensure_ready();
    _assert_ready();
    const record    = _inject_timestamps(payload, true);
    const { store } = _open_tx(storeName, 'readwrite');
    const id        = await _req(store.add(record));

    return { ...record, id };
  }

  /**
   * DB.update(store, id, patch)
   * Merges patch into the existing record. Updates updated_at.
   */
  async function update(storeName, id, patch) {
    await _ensure_ready();
    _assert_ready();
    return new Promise((resolve, reject) => {
      const tx    = _db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);

      const getReq = store.get(id);

      getReq.onsuccess = () => {
        const existing = getReq.result;

        if (!existing) {
          tx.abort();
          return reject(_wrap_error('update', `Record ${id} not found in ${storeName}`));
        }
        if (existing.deleted_at !== null) {
          tx.abort();
          return reject(_wrap_error('update', `Record ${id} is soft-deleted`));
        }

        const merged = _mergeUpdate(existing, patch);
        const updated = _inject_timestamps(merged, false);
        const putReq  = store.put(updated);

        putReq.onsuccess = () => resolve(updated);
        putReq.onerror   = () => { tx.abort(); reject(_wrap_error('update:put', putReq.error)); };
      };

      getReq.onerror = () => reject(_wrap_error('update:get', getReq.error));
      tx.onerror     = () => reject(_wrap_error('update:tx',  tx.error));
    });
  }

  /**
   * DB.delete(store, id)
   * Soft-delete: sets deleted_at to current timestamp.
   */
  async function softDelete(storeName, id) {
    await _ensure_ready();
    _assert_ready();
    return new Promise((resolve, reject) => {
      const tx    = _db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);

      const getReq = store.get(id);

      getReq.onsuccess = () => {
        const existing = getReq.result;

        if (!existing) {
          tx.abort();
          return reject(_wrap_error('delete', `Record ${id} not found in ${storeName}`));
        }
        if (existing.deleted_at !== null) {
          tx.abort();
          return reject(_wrap_error('delete', `Record ${id} already deleted`));
        }

        const now = _now();
        const deleted = {
          ...existing,
          updated_at: now,
          deleted_at: now,
        };

        const putReq = store.put(deleted);

        putReq.onsuccess = () => resolve(deleted);
        putReq.onerror   = () => { tx.abort(); reject(_wrap_error('delete:put', putReq.error)); };
      };

      getReq.onerror = () => reject(_wrap_error('delete:get', getReq.error));
      tx.onerror     = () => reject(_wrap_error('delete:tx',  tx.error));
    });
  }

  /**
   * DB.hardDelete(store, id)
   * Permanent removal. Use only for cleanup / admin ops.
   */
  async function hardDelete(storeName, id) {
    await _ensure_ready();
    _assert_ready();
    const { store } = _open_tx(storeName, 'readwrite');
    await _req(store.delete(id));
  }

  /**
   * Callback transaction API.
   */
  async function transactionCallback(callback, meta) {
    if (typeof callback !== 'function') {
      throw new Error('[DB.transaction] callback must be a function');
    }
    const storesHint = meta && Array.isArray(meta.stores) && meta.stores.length > 0 ? meta.stores : null;

    await _ensure_ready();
    _assert_ready();

    const explicitStores = storesHint ? storesHint : Object.keys(STORES);
    const storeNames = [...new Set(explicitStores)];

    for (const name of storeNames) {
      if (!_db.objectStoreNames.contains(name)) {
        throw new Error(`[DB] Invalid store: ${name}`);
      }
    }

    return new Promise((resolve, reject) => {
      const tx = _db.transaction(storeNames, 'readwrite');
      let callbackResult;
      let done = false;

      function fail(err) {
        if (done) return;
        done = true;
        try { tx.abort(); } catch (_) {}
        const wrapped = err instanceof Error ? err : _wrap_error('transaction', err);
        reject(wrapped);
      }

      function txStore(storeName) {
        if (!storeNames.includes(storeName)) {
          throw new Error(`[DB.transaction] Store "${storeName}" was not opened in this transaction.`);
        }
        return tx.objectStore(storeName);
      }

      function txReq(request, context) {
        return new Promise((resolveReq, rejectReq) => {
          request.onsuccess = () => resolveReq(request.result);
          request.onerror = () => {
            const err = _wrap_error(context, request.error);
            fail(err);
            rejectReq(err);
          };
        });
      }

      const txApi = Object.freeze({
        async getAll(storeName, filters = null, options = {}) {
          try {
            const all = await txReq(txStore(storeName).getAll(), `tx:getAll:${storeName}`);
            const includeDeleted = options?.includeDeleted === true;
            let result = includeDeleted ? all : all.filter((r) => r?.deleted_at === null);
            if (filters) {
              _assertNoPredicate(filters);
              result = result.filter((r) =>
                Object.entries(filters).every(([k, v]) => r?.[k] === v)
              );
            }
            return result;
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async getById(storeName, id, options = {}) {
          try {
            const record = await txReq(txStore(storeName).get(id), `tx:getById:${storeName}`);
            if (!record) return null;
            if (options?.includeDeleted !== true && record.deleted_at !== null) return null;
            return record;
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async getByIndex(storeName, indexName, value, options = {}) {
          try {
            const index = txStore(storeName).index(indexName);
            const queryValue = Array.isArray(value) ? IDBKeyRange.only(value) : value;
            const all = await txReq(index.getAll(queryValue), `tx:getByIndex:${storeName}.${indexName}`);
            return options?.includeDeleted === true
              ? all
              : all.filter((r) => r?.deleted_at === null);
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async findByFields(storeName, filters = {}, options = {}) {
          try {
            if (typeof filters === 'function') {
              throw new Error('[DB] predicate functions are forbidden');
            }
            _assertNoPredicate(filters);
            const all = await txReq(txStore(storeName).getAll(), `tx:findByFields:${storeName}`);
            const includeDeleted = options?.includeDeleted === true;
            return all.filter((record) => {
              if (!includeDeleted && record?.deleted_at !== null) return false;
              return Object.entries(filters || {}).every(([key, value]) => record?.[key] === value);
            });
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async add(storeName, payload) {
          try {
            const staged = _inject_timestamps(payload, true);
            const id = await txReq(txStore(storeName).add(staged), `tx:add:${storeName}`);
            return { ...staged, id };
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async update(storeName, id, patch, options = {}) {
          try {
            const store = txStore(storeName);
            const existing = await txReq(store.get(id), `tx:update:get:${storeName}`);
            if (!existing) {
              throw _wrap_error('tx:update', `Record ${id} not found in ${storeName}`);
            }
            if (options?.includeDeleted !== true && existing.deleted_at !== null) {
              throw _wrap_error('tx:update', `Record ${id} is soft-deleted`);
            }
            const merged = _mergeUpdate(existing, patch);
            const updated = _inject_timestamps(merged, false);
            await txReq(store.put(updated), `tx:update:put:${storeName}`);
            return updated;
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async delete(storeName, id, patch = null) {
          try {
            const store = txStore(storeName);
            const existing = await txReq(store.get(id), `tx:delete:get:${storeName}`);
            if (!existing) {
              throw _wrap_error('tx:delete', `Record ${id} not found in ${storeName}`);
            }
            if (existing.deleted_at !== null) {
              throw _wrap_error('tx:delete', `Record ${id} already deleted`);
            }
            const now = _now();
            const deleted = {
              ...existing,
              ...(patch || {}),
              updated_at: now,
              deleted_at: now,
            };
            await txReq(store.put(deleted), `tx:delete:put:${storeName}`);
            return deleted;
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async hardDelete(storeName, id) {
          try {
            await txReq(txStore(storeName).delete(id), `tx:hardDelete:${storeName}`);
            return { id, hardDeleted: true };
          } catch (err) {
            fail(err);
            throw err;
          }
        },

        async runOps(ops = []) {
          try {
            const normalizedOps = ops.map((o) => ({ ...o, op: o.op || o.type }));
            const results = [];
            for (const op of normalizedOps) {
              switch (op.op) {
                case 'add':
                  results.push(await this.add(op.store, op.payload));
                  break;
                case 'update':
                  results.push(await this.update(op.store, op.id, op.patch));
                  break;
                case 'delete':
                  results.push(await this.delete(op.store, op.id, op.patch || null));
                  break;
                case 'hardDelete':
                  results.push(await this.hardDelete(op.store, op.id));
                  break;
                default:
                  throw _wrap_error('tx:runOps', `Unknown op: ${op.op}`);
              }
            }
            return results;
          } catch (err) {
            fail(err);
            throw err;
          }
        },
      });

      tx.onerror = () => fail(_wrap_error('transaction', tx.error));
      tx.onabort = () => fail(_wrap_error('transaction', 'Transaction aborted'));
      tx.oncomplete = () => {
        if (done) return;
        done = true;
        resolve(callbackResult);
      };

      Promise.resolve()
        .then(() => callback(txApi))
        .then((result) => {
          callbackResult = result;
        })
        .catch((err) => {
          fail(err);
        });
    });
  }

  async function transactionBatch(ops, meta) {
    await _ensure_ready();
    return new Promise((resolve, reject) => {
      _assert_ready();

      if (!ops || ops.length === 0) return resolve([]);

      const normalizedOps = ops.map((o) => ({
        ...o,
        op: o.op || o.type,
      }));
      const storeNames = [...new Set(normalizedOps.map((o) => o.store))];

      for (const name of storeNames) {
        if (!_db.objectStoreNames.contains(name)) {
          return reject(new Error(`[DB] Invalid store: ${name}`));
        }
      }

      const tx = _db.transaction(storeNames, 'readwrite');

      const results = [];
      let currentOpIndex = 0;

      tx.onerror   = () => reject(_wrap_error('transaction', tx.error));
      tx.onabort   = () => reject(_wrap_error('transaction', 'Transaction aborted'));

      function runNext() {
        if (currentOpIndex >= normalizedOps.length) {
          return;
        }

        const op    = normalizedOps[currentOpIndex++];
        let store;
        try {
          store = tx.objectStore(op.store);
        } catch (err) {
          tx.abort();
          return reject(_wrap_error('transaction', err));
        }

        let request;
        let staged;

        try {
          switch (op.op) {

          case 'add': {
            try {
              staged = _inject_timestamps(op.payload, true);
            } catch (err) {
              tx.abort();
              return reject(_wrap_error('transaction:add', err));
            }
            try {
              request = store.add(staged);
            } catch (err) {
              tx.abort();
              return reject(_wrap_error('transaction:add', err));
            }
            request.onsuccess = () => {
              results.push({ ...staged, id: request.result });
              runNext();
            };
            request.onerror = () => {
              tx.abort();
              reject(_wrap_error('transaction:add', request.error));
            };
            break;
          }

          case 'update': {
            let getReq;
            try {
              getReq = store.get(op.id);
            } catch (err) {
              tx.abort();
              return reject(_wrap_error('transaction:update:get', err));
            }
            getReq.onsuccess = () => {
              const existing = getReq.result;
              if (!existing) {
                tx.abort();
                return reject(_wrap_error('transaction:update', `Record ${op.id} not found in ${op.store}`));
              }

              let merged;
              try {
                merged = _mergeUpdate(existing, op.patch);
              } catch (err) {
                tx.abort();
                return reject(_wrap_error('transaction:update', err));
              }
              let updated;
              try {
                updated = _inject_timestamps(merged, false);
              } catch (err) {
                tx.abort();
                return reject(_wrap_error('transaction:update', err));
              }
              let putReq;
              try {
                putReq  = store.put(updated);
              } catch (err) {
                tx.abort();
                return reject(_wrap_error('transaction:update', err));
              }
              putReq.onsuccess = () => {
                results.push(updated);
                runNext();
              };
              putReq.onerror = () => {
                tx.abort();
                reject(_wrap_error('transaction:update', putReq.error));
              };
            };
            getReq.onerror = () => {
              tx.abort();
              reject(_wrap_error('transaction:update:get', getReq.error));
            };
            break;
          }

          case 'delete': {
            let getReq;
            try {
              getReq = store.get(op.id);
            } catch (err) {
              tx.abort();
              return reject(_wrap_error('transaction:delete:get', err));
            }
            getReq.onsuccess = () => {
              const existing = getReq.result;
              if (!existing) {
                tx.abort();
                return reject(_wrap_error('transaction:delete', `Record ${op.id} not found in ${op.store}`));
              }
              let deleted;
              try {
                const now = _now();
                deleted = {
                  ...existing,
                  ...(op.patch || {}),
                  updated_at: now,
                  deleted_at: now,
                };
              } catch (err) {
                tx.abort();
                return reject(_wrap_error('transaction:delete', err));
              }
              let putReq;
              try {
                putReq   = store.put(deleted);
              } catch (err) {
                tx.abort();
                return reject(_wrap_error('transaction:delete', err));
              }
              putReq.onsuccess = () => {
                results.push(deleted);
                runNext();
              };
              putReq.onerror = () => {
                tx.abort();
                reject(_wrap_error('transaction:delete', putReq.error));
              };
            };
            getReq.onerror = () => {
              tx.abort();
              reject(_wrap_error('transaction:delete:get', getReq.error));
            };
            break;
          }

          case 'hardDelete': {
            const delReq = store.delete(op.id);
            delReq.onsuccess = () => {
              results.push({ id: op.id, hardDeleted: true });
              runNext();
            };
            delReq.onerror = () => {
              tx.abort();
              reject(_wrap_error('transaction:hardDelete', delReq.error));
            };
            break;
          }

          default:
            tx.abort();
            return reject(_wrap_error('transaction', `Unknown op: ${op.op}`));
        }
        } catch (err) {
          tx.abort();
          return reject(_wrap_error('transaction', err));
        }
      }

      tx.oncomplete = () => resolve(results);

      runNext();
    });
  }

  async function transaction(opsOrCallback, meta) {
    if (typeof opsOrCallback === 'function') {
      return transactionCallback(opsOrCallback, meta);
    }
    return transactionBatch(opsOrCallback, meta);
  }

  // ─── DIAGNOSTICS (dev only) ──────────────────────────────────────────────────

  /**
   * DB.dump(store?) — returns ALL records including soft-deleted.
   */
  async function dump(storeName) {
    if (location.hostname !== 'localhost') {
      throw new Error('Forbidden in production');
    }
    await _ensure_ready();
    _assert_ready();
    const names = storeName ? [storeName] : Object.keys(STORES);
    const result = {};

    for (const name of names) {
      const { store } = _open_tx(name, 'readonly');
      result[name] = await _req(store.getAll());
    }

    return storeName ? result[storeName] : result;
  }

  /**
   * DB.nuke() — destroys entire DB. DANGER. Dev only.
   */
  async function nuke() {
    if (location.hostname !== 'localhost') {
      throw new Error('Forbidden in production');
    }
    await _ensure_ready();
    _readyPromise = null;
    if (_db) { _db.close(); _db = null; }
    return new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => { console.warn('[DB] Database nuked.'); resolve(); }
      req.onerror   = () => reject(req.error);
    });
  }

  // ─── EXPORT ──────────────────────────────────────────────────────────────────

  return Object.freeze({
    init,
    getAll,
    getById,
    getByIndex,
    findByFields,
    add,
    update,
    delete: softDelete,
    hardDelete,
    transaction,
    dump,
    nuke,
    STORES,
    get _db() { return _db; },
  });

})();
export { DB };
