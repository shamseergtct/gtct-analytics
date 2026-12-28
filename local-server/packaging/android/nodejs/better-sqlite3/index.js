// better-sqlite3 compatible layer on top of node-sqlite3-wasm (pure WASM SQLite, no native build).
// Used where native modules cannot be loaded (Android / nodejs-mobile). Same API the POS uses:
// prepare().run/get/all/iterate/pluck/raw/bind, exec, pragma, transaction, function, backup, close.
"use strict";
const fs = require("fs");
const path = require("path");
const { Database: WasmDb } = require("node-sqlite3-wasm");

const STMT_CACHE = 400;
// Files this process has open. The WASM driver locks with a "<db>.lock" folder; if the app was
// killed during a write (Android does this), the folder stays and the DB reads as locked forever.
// A real lock is held for milliseconds, so a lock folder older than STALE_LOCK_MS is left over
// from a crash. (Never remove a fresh one: another process may be writing right now.)
const STALE_LOCK_MS = 60 * 1000;
const openFiles = new Map();
// GTCT_DB_SINGLE_PROCESS=1 (the Android app: only this process ever opens the file): a lock folder
// that exists before this process opens the database is always left over from a stopped run.
function clearStaleLock(file) {
  const key = path.resolve(file);
  if ((openFiles.get(key) || 0) > 0) return;
  const single = process.env.GTCT_DB_SINGLE_PROCESS === "1";
  for (const lock of [`${key}.lock`, `${key}-journal.lock`]) {
    try {
      const st = fs.statSync(lock);
      if (st.isDirectory() && (single || Date.now() - st.mtimeMs > STALE_LOCK_MS)) fs.rmdirSync(lock);
    } catch { /* none */ }
  }
}

// Named parameters: better-sqlite3 takes { name }, the WASM driver wants { "@name" / ":name" / "$name" }.
function paramNames(sql) {
  const clean = String(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""').replace(/--[^\n]*/g, "");
  const out = new Map();
  const re = /([@:$])([A-Za-z_][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(clean))) if (!out.has(m[2])) out.set(m[2], m[1] + m[2]);
  return out;
}

// busy_timeout: the WASM driver gives up at once when another process holds the lock.
// Wait and retry like native SQLite (a locked step has changed nothing, so retrying is safe).
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
function isBusy(e) { return /database is locked|SQLITE_BUSY/i.test(String(e && e.message)); }
// Error codes like better-sqlite3 (the POS checks err.code, e.g. SQLITE_CONSTRAINT_UNIQUE).
const CODES = [
  [/UNIQUE constraint failed/i, "SQLITE_CONSTRAINT_UNIQUE"],
  [/PRIMARY KEY constraint failed|PRIMARYKEY/i, "SQLITE_CONSTRAINT_PRIMARYKEY"],
  [/FOREIGN KEY constraint failed/i, "SQLITE_CONSTRAINT_FOREIGNKEY"],
  [/NOT NULL constraint failed/i, "SQLITE_CONSTRAINT_NOTNULL"],
  [/CHECK constraint failed/i, "SQLITE_CONSTRAINT_CHECK"],
  [/constraint failed/i, "SQLITE_CONSTRAINT"],
  [/database is locked/i, "SQLITE_BUSY"],
  [/database table is locked/i, "SQLITE_LOCKED"],
  [/readonly database|attempt to write a readonly/i, "SQLITE_READONLY"],
  [/unable to open database/i, "SQLITE_CANTOPEN"],
  [/malformed/i, "SQLITE_CORRUPT"],
  [/not a database/i, "SQLITE_NOTADB"],
];
function withCode(e) {
  if (e && typeof e === "object" && !e.code) {
    const msg = String(e.message || "");
    const hit = CODES.find(([re]) => re.test(msg));
    try { e.code = hit ? hit[1] : "SQLITE_ERROR"; } catch { /* ignore */ }
  }
  return e;
}
function withBusyRetry(db, fn) {
  const deadline = Date.now() + (db._busyMs || 0);
  for (;;) {
    try { return fn(); } catch (e) {
      if (!isBusy(e) || Date.now() >= deadline) throw withCode(e);
      Atomics.wait(sleepBuf, 0, 0, 15);
    }
  }
}

function toBindValue(v) {
  if (typeof v === "boolean") throw new TypeError("SQLite3 can only bind numbers, strings, bigints, buffers, and null");
  if (v === undefined) return null;
  return v;
}

function normaliseArgs(stmt, args) {
  if (!args.length) return undefined;
  if (args.length === 1) {
    const a = args[0];
    if (a && typeof a === "object" && !Array.isArray(a) && !Buffer.isBuffer(a) && !(a instanceof Uint8Array)) {
      const names = stmt._names();
      const out = {};
      for (const [k, full] of names) {
        if (!(k in a)) throw new RangeError(`Missing named parameter "${k}"`);
        out[full] = toBindValue(a[k]);
      }
      return out;
    }
    if (Array.isArray(a)) return a.map(toBindValue);
    return [toBindValue(a)];
  }
  // Mixed / varargs: flatten arrays like better-sqlite3 does.
  const flat = [];
  for (const a of args) {
    if (Array.isArray(a)) flat.push(...a.map(toBindValue));
    else flat.push(toBindValue(a));
  }
  return flat;
}

class Statement {
  constructor(db, sql) {
    this.database = db;
    this.source = sql;
    this._pluck = false;
    this._raw = false;
    this._bound = null;
    this.__names = null;
    const head = String(sql).trim().replace(/^(--[^\n]*\n|\s)+/g, "").slice(0, 12).toUpperCase();
    this.reader = /^(SELECT|PRAGMA|WITH|VALUES|EXPLAIN)/.test(head) || /\bRETURNING\b/i.test(sql);
    try { db._raw(sql); } catch (e) { throw withCode(e); } // compile now: syntax errors surface at prepare()
  }
  _names() { return this.__names || (this.__names = paramNames(this.source)); }
  _args(args) { return this._bound ? this._bound : normaliseArgs(this, args); }
  _row(row) {
    if (row == null) return row;
    if (this._pluck) return row[Object.keys(row)[0]];
    if (this._raw) return Object.values(row);
    return row;
  }
  pluck(on = true) { this._pluck = Boolean(on); if (on) this._raw = false; return this; }
  raw(on = true) { this._raw = Boolean(on); if (on) this._pluck = false; return this; }
  expand() { return this; }
  safeIntegers() { return this; }
  bind(...args) {
    if (this._bound) throw new TypeError("The bind() method can only be invoked once per statement object");
    this._bound = normaliseArgs(this, args);
    return this;
  }
  columns() {
    const raw = this.database._raw(this.source);
    let row;
    try { row = raw.get(this._bound || undefined); } finally { try { raw._reset(); } catch { /* ignore */ } }
    return row ? Object.keys(row).map((name) => ({ name, column: name, table: null, database: "main", type: null })) : [];
  }
  run(...args) {
    const a = this._args(args);
    const info = withBusyRetry(this.database, () => this.database._raw(this.source).run(a));
    return { changes: Number(info.changes), lastInsertRowid: info.lastInsertRowid };
  }
  get(...args) {
    const raw = this.database._raw(this.source);
    try {
      const a = this._args(args);
      return this._row(withBusyRetry(this.database, () => raw.get(a)));
    } finally {
      // get() stops after the first row: reset so the statement does not stay "in progress"
      // (that would block VACUUM / backups and hold read locks).
      try { raw._reset(); } catch { /* ignore */ }
    }
  }
  all(...args) {
    const a = this._args(args);
    const rows = withBusyRetry(this.database, () => this.database._raw(this.source).all(a));
    return this._pluck || this._raw ? rows.map((r) => this._row(r)) : rows;
  }
  *iterate(...args) {
    // Materialise first: the cached raw statement may be reused by the loop body.
    for (const r of this.all(...args)) yield r;
  }
}

class Database {
  constructor(filename = "", options = {}) {
    const file = filename === "" || filename == null ? ":memory:" : String(filename);
    this.name = file;
    this.memory = file === ":memory:";
    this.readonly = Boolean(options.readonly);
    if (!this.memory && options.fileMustExist && !fs.existsSync(file)) {
      const e = new Error(`unable to open database file`);
      e.code = "SQLITE_CANTOPEN";
      throw e;
    }
    if (!this.memory && !this.readonly) fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    if (!this.memory) clearStaleLock(file);
    this._db = new WasmDb(file, { readOnly: this.readonly, fileMustExist: Boolean(options.fileMustExist) });
    this._key = this.memory ? null : path.resolve(file);
    if (this._key) openFiles.set(this._key, (openFiles.get(this._key) || 0) + 1);
    this._cache = new Map();
    this._depth = 0;
    this._busyMs = 5000; // better-sqlite3 default timeout
  }
  get open() { return this._db.isOpen; }
  get inTransaction() { return this._db.inTransaction; }
  _raw(sql) {
    let s = this._cache.get(sql);
    if (s) { this._cache.delete(sql); this._cache.set(sql, s); return s; }
    s = this._db.prepare(sql);
    this._cache.set(sql, s);
    if (this._cache.size > STMT_CACHE) {
      const [oldSql, old] = this._cache.entries().next().value;
      this._cache.delete(oldSql);
      try { old.finalize(); } catch { /* ignore */ }
    }
    return s;
  }
  prepare(sql) { return new Statement(this, sql); }
  exec(sql) { withBusyRetry(this, () => this._db.exec(sql)); return this; }
  pragma(source, options = {}) {
    const m = /^\s*busy_timeout\s*=\s*(\d+)/i.exec(source);
    if (m) this._busyMs = Number(m[1]);
    const rows = withBusyRetry(this, () => this._db.all(`PRAGMA ${source}`));
    if (options.simple) { const r = rows[0]; return r ? r[Object.keys(r)[0]] : undefined; }
    return rows;
  }
  function(name, options, fn) {
    if (typeof options === "function") { fn = options; options = {}; }
    this._db.function(name, fn, { deterministic: Boolean(options && options.deterministic) });
    return this;
  }
  aggregate() { throw new Error("aggregate() is not supported in the WASM driver"); }
  loadExtension() { throw new Error("loadExtension() is not supported in the WASM driver"); }
  transaction(fn) {
    const db = this;
    const make = (begin) => function (...args) {
      const nested = db._db.inTransaction;
      const sp = `gtct_sp_${++db._depth}`;
      withBusyRetry(db, () => db._db.exec(nested ? `SAVEPOINT ${sp}` : begin));
      try {
        const out = fn.apply(this, args);
        if (out && typeof out.then === "function") throw new TypeError("Transaction function cannot return a promise");
        withBusyRetry(db, () => db._db.exec(nested ? `RELEASE ${sp}` : "COMMIT"));
        return out;
      } catch (e) {
        if (db._db.inTransaction) {
          try { db._db.exec(nested ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : "ROLLBACK"); } catch { /* ignore */ }
        }
        throw e;
      } finally {
        db._depth -= 1;
      }
    };
    const t = make("BEGIN");
    t.deferred = make("BEGIN DEFERRED");
    t.immediate = make("BEGIN IMMEDIATE");
    t.exclusive = make("BEGIN EXCLUSIVE");
    t.default = t;
    return t;
  }
  async backup(destination) {
    const dest = path.resolve(String(destination));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    this._db.run("VACUUM INTO ?", [dest]);
    const pages = Number(this.pragma("page_count", { simple: true })) || 0;
    return { totalPages: pages, remainingPages: 0 };
  }
  serialize() { throw new Error("serialize() is not supported in the WASM driver"); }
  close() {
    for (const s of this._cache.values()) { try { s.finalize(); } catch { /* ignore */ } }
    this._cache.clear();
    if (this._db.isOpen) {
      this._db.close();
      if (this._key) openFiles.set(this._key, Math.max(0, (openFiles.get(this._key) || 1) - 1));
    }
    return this;
  }
  defaultSafeIntegers() { return this; }
  unsafeMode() { return this; }
}

Database.Database = Database;
Database.SqliteError = Error;
module.exports = Database;
