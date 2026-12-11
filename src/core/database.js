'use strict';

const fs = require('node:fs');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const { migrate, verify } = require('./schema');
const { QeedError, translateError } = require('./errors');

const DEFAULTS = {
  namespace: 'default',
  maxValueSize: 1024 * 1024,
  cacheEntries: 1000,
  cacheEnabled: true,
  busyTimeout: 5000,
  sqliteCacheSize: -2000,
  journalMode: 'wal',
  synchronous: 'normal',
  sweeperInterval: 60_000,
  autoSweep: true,
  readonly: false,
  fileMustExist: false
};

// Escapes the characters GLOB treats as wildcards so a prefix is matched literally.
// GLOB is case sensitive, unlike LIKE, so prefix scans return exactly the keys that
// start with the prefix.
function escapeGlob(value) {
  return value.replace(/[*?[]/g, (char) => `[${char}]`);
}

const OPEN_REASONS = {
  SQLITE_NOTADB: 'not-a-database',
  SQLITE_CANTOPEN: 'unavailable',
  SQLITE_READONLY: 'readonly',
  SQLITE_READONLY_DIRECTORY: 'readonly',
  SQLITE_READONLY_CANTINIT: 'readonly',
  SQLITE_CORRUPT: 'corrupt',
  SQLITE_IOERR: 'io-error'
};

// Maps a driver error to a stable reason so no SQLite internals or paths escape.
function openReason(error) {
  const code = error && error.code ? String(error.code) : '';
  return OPEN_REASONS[code] || 'unknown';
}

class Database {
  constructor(file, options, hooks = {}) {
    this.file = file;
    this.options = options;
    this.hooks = hooks;
    this.sweeper = null;
    this.statements = null;
    this.open(file);
  }

  open(file) {
    this.file = file;
    const { readonly, fileMustExist } = this.options;
    if (readonly && !fs.existsSync(file)) {
      throw new QeedError('Database file does not exist and readonly mode was requested', 'QEED_OPEN');
    }
    try {
      this.db = new BetterSqlite3(file, { readonly, fileMustExist });
    } catch (error) {
      throw new QeedError('Database file could not be opened', 'QEED_OPEN', { reason: openReason(error) });
    }
    try {
      this.applyPragmas();
      if (readonly) {
        const table = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'").get();
        if (!table) {
          this.db.close();
          throw new QeedError('Database file does not contain a Qeed schema', 'QEED_SCHEMA');
        }
        verify(this.db);
      } else {
        migrate(this.db);
      }
      this.statements = this.prepareStatements();
    } catch (error) {
      if (this.db && this.db.open) this.db.close();
      this.db = null;
      if (error instanceof QeedError) throw error;
      const message = String(error && error.message ? error.message : '');
      if (/no such (column|table)/i.test(message)) {
        throw new QeedError('Database file has an incompatible schema', 'QEED_SCHEMA');
      }
      throw new QeedError('Database file could not be opened', 'QEED_OPEN', { reason: openReason(error) });
    }
    this.startSweeper();
  }

  // Runs a statement and translates driver failures into QeedErrors.
  guard(fn) {
    try {
      return fn();
    } catch (error) {
      throw translateError(error);
    }
  }

  applyPragmas() {
    const { journalMode, synchronous, busyTimeout, sqliteCacheSize, readonly } = this.options;
    this.db.pragma(`busy_timeout = ${Number(busyTimeout)}`);
    this.db.pragma(`cache_size = ${Number(sqliteCacheSize)}`);
    if (readonly) return;
    if (this.file !== ':memory:' && journalMode) {
      this.db.pragma(`journal_mode = ${String(journalMode).toUpperCase()}`);
    }
    this.db.pragma(`synchronous = ${String(synchronous).toUpperCase()}`);
  }

  prepareStatements() {
    const db = this.db;
    const live = 'namespace = ? AND (expires_at IS NULL OR expires_at > ?)';
    return {
      selectRow: db.prepare('SELECT namespace, key, value, type, meta, expires_at, created_at, updated_at FROM qeed WHERE namespace = ? AND key = ?'),
      insertRow: db.prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
      updateRow: db.prepare('UPDATE qeed SET value = ?, type = ?, meta = ?, expires_at = ?, updated_at = ? WHERE namespace = ? AND key = ?'),
      upsertRow: db.prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, type = excluded.type, meta = excluded.meta, expires_at = excluded.expires_at, updated_at = excluded.updated_at'),
      insertIgnoreRow: db.prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(namespace, key) DO NOTHING'),
      deleteRow: db.prepare('DELETE FROM qeed WHERE namespace = ? AND key = ?'),
      deleteNamespace: db.prepare('DELETE FROM qeed WHERE namespace = ?'),
      deleteAll: db.prepare('DELETE FROM qeed'),
      deleteExpired: db.prepare('DELETE FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ?'),
      listExpired: db.prepare('SELECT namespace, key FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT ?'),
      selectLive: db.prepare(`SELECT namespace, key, value, type, meta, expires_at, created_at, updated_at FROM qeed WHERE ${live} AND key GLOB ? ORDER BY key LIMIT ? OFFSET ?`),
      selectLiveAll: db.prepare(`SELECT namespace, key, value, type, meta, expires_at, created_at, updated_at FROM qeed WHERE ${live} ORDER BY key LIMIT ? OFFSET ?`),
      countLive: db.prepare(`SELECT COUNT(*) AS count FROM qeed WHERE ${live}`),
      countAll: db.prepare('SELECT COUNT(*) AS count FROM qeed'),
      countLiveAll: db.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NULL OR expires_at > ?'),
      countExpired: db.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ?'),
      bytes: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE namespace = ?'),
      bytesLive: db.prepare(`SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE ${live}`),
      bytesAll: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed'),
      bytesLiveAll: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE expires_at IS NULL OR expires_at > ?'),
      namespaces: db.prepare('SELECT namespace, COUNT(*) AS count FROM qeed WHERE expires_at IS NULL OR expires_at > ? GROUP BY namespace ORDER BY namespace'),
      randomRow: db.prepare(`SELECT namespace, key, value, type, meta, expires_at, created_at, updated_at FROM qeed WHERE ${live} ORDER BY RANDOM() LIMIT 1`),
      oldest: db.prepare('SELECT MIN(created_at) AS created FROM qeed WHERE namespace = ?'),
      newest: db.prepare('SELECT MAX(updated_at) AS updated FROM qeed WHERE namespace = ?'),
      schemaVersion: db.prepare("SELECT value FROM qeed_meta WHERE name = 'schema_version'")
    };
  }

  startSweeper() {
    this.stopSweeper();
    const { autoSweep, sweeperInterval, readonly } = this.options;
    if (!autoSweep || readonly || !sweeperInterval) return;
    this.sweeper = setInterval(() => {
      try {
        this.sweep();
      } catch (error) {
        this.hooks.emit?.('error', error);
      }
    }, sweeperInterval);
    if (typeof this.sweeper.unref === 'function') this.sweeper.unref();
  }

  stopSweeper() {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  sweep(limit = 500) {
    if (!this.db || !this.db.open || this.statements === null) {
      throw new QeedError('Database is closed', 'QEED_CLOSED');
    }
    const now = Date.now();
    const expired = this.statements.listExpired.all(now, limit);
    if (expired.length === 0) return 0;
    // Delete exactly the rows that are about to be announced, so the expire event
    // reports every key that left the file and no cache entry is left behind.
    const remove = this.db.transaction((rows) => {
      let changes = 0;
      for (const row of rows) changes += this.statements.deleteRow.run(row.namespace, row.key).changes;
      return changes;
    });
    const removed = this.guard(() => remove(expired));
    this.hooks.emit?.('expire', { keys: expired, count: expired.length, swept: removed });
    return removed;
  }

  close() {
    this.stopSweeper();
    if (this.db && this.db.open) this.db.close();
    this.statements = null;
  }

  reopen(file) {
    this.close();
    this.open(file || this.file);
  }

  checkpoint() {
    if (this.file === ':memory:') return;
    this.db.pragma('wal_checkpoint(TRUNCATE)');
  }

  optimize() {
    this.db.pragma('optimize');
  }

  vacuum() {
    try {
      this.db.exec('VACUUM');
    } catch (error) {
      throw new QeedError('VACUUM could not run; it cannot run inside a transaction', 'QEED_ERROR');
    }
  }

  get schemaVersion() {
    const row = this.statements.schemaVersion.get();
    return row ? Number(row.value) : 0;
  }

  resolveFile(file) {
    return path.resolve(file);
  }
}

module.exports = { Database, DEFAULTS, escapeGlob };
