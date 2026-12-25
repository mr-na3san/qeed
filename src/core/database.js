'use strict';

const fs = require('node:fs');
const BetterSqlite3 = require('better-sqlite3');
const { migrate, verify, SCHEMA_VERSION } = require('./schema');
const { QeedError, ValidationError, translateError } = require('./errors');
const { retrySqliteBusy } = require('./retry');

const PRESETS = {
  fast: { journalMode: 'wal', synchronous: 'off', sqliteCacheSize: -8000, busyTimeout: 5000 },
  balanced: { journalMode: 'wal', synchronous: 'normal', sqliteCacheSize: -2000, busyTimeout: 5000 },
  durable: { journalMode: 'wal', synchronous: 'full', sqliteCacheSize: -4000, busyTimeout: 10_000 }
};

const DEFAULTS = {
  namespace: 'default',
  maxValueSize: 1024 * 1024,
  cacheEntries: 1000,
  cacheEnabled: true,
  cacheMaxBytes: 0,
  cacheConsistency: 'process',
  busyTimeout: 5000,
  sqliteCacheSize: -2000,
  mmapSize: 0,
  metricsStore: false,
  journalMode: 'wal',
  synchronous: 'normal',
  sweeperInterval: 60_000,
  autoSweep: true,
  quickCheck: false,
  maxNamespaceBytes: 0,
  busyRetries: 0,
  busyRetryBudget: 2000,
  walAutocheckpoint: 1000,
  readonly: false,
  fileMustExist: false,
  preset: 'balanced',
  maxKeys: 0,
  maxFileBytes: 0,
  onQuery: null,
  slowQueryMs: 0,
  slowOpMs: 0,
  slidingTtl: 0,
  allowKeys: null,
  keyPolicy: null,
  writeBudget: null,
  allowPaths: null,
  openRecord: false,
  tempStore: 'default',
  negativeCacheMs: 0,
  statementCacheEntries: 100,
  clockGuard: 'report',
  clockToleranceMs: 1000,
  debug: false,
  history: false,
  historyMaxVersions: 50,
  changeLog: false,
  audit: false,
  fts: false,
  jsonb: false,
  compression: 'off',
  compressAbove: 1024,
  encryptionKey: null
};

const PREPARED_LIMIT = 100;

function readText(file) {
  try {
    return require('node:fs').readFileSync(file, 'utf8').trim();
  } catch (error) {
    return null;
  }
}

function containerLimits(options = {}) {
  const root = options.root === undefined ? '/sys/fs/cgroup' : String(options.root);
  const memoryV2 = readText(`${root}/memory.max`);
  const cpuV2 = readText(`${root}/cpu.max`);
  if (memoryV2 !== null || cpuV2 !== null) {
    const memoryBytes = memoryV2 === null || memoryV2 === 'max' ? null : Number(memoryV2);
    let cpus = null;
    if (cpuV2 !== null && cpuV2 !== 'max') {
      const [quota, period] = cpuV2.split(/\s+/).map(Number);
      if (Number.isFinite(quota) && Number.isFinite(period) && period > 0 && quota > 0) cpus = quota / period;
    }
    return {
      source: 'cgroup2',
      memoryBytes: Number.isFinite(memoryBytes) && memoryBytes > 0 ? memoryBytes : null,
      cpus: cpus !== null && Number.isFinite(cpus) && cpus > 0 ? cpus : null
    };
  }
  const memoryV1 = readText(`${root}/memory/memory.limit_in_bytes`);
  const quotaV1 = readText(`${root}/cpu/cpu.cfs_quota_us`);
  const periodV1 = readText(`${root}/cpu/cpu.cfs_period_us`);
  if (memoryV1 !== null || quotaV1 !== null) {
    const limit = memoryV1 === null ? null : Number(memoryV1);
    const quota = quotaV1 === null ? null : Number(quotaV1);
    const period = periodV1 === null ? null : Number(periodV1);
    const memoryBytes = Number.isFinite(limit) && limit > 0 && limit < Number.MAX_SAFE_INTEGER ? limit : null;
    const cpus = Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0 ? quota / period : null;
    return { source: 'cgroup1', memoryBytes, cpus };
  }
  return { source: 'none', memoryBytes: null, cpus: null };
}

function deriveDefaults(limits) {
  if (limits === null || limits === undefined || limits.source === 'none' || limits.memoryBytes === null) return {};
  const megabytes = Math.floor(limits.memoryBytes / (1024 * 1024));
  const cacheEntries = Math.min(10_000, Math.max(100, megabytes));
  const pages = Math.min(20_000, Math.max(500, Math.floor(megabytes / 2)));
  return { cacheEntries, sqliteCacheSize: -pages };
}

function escapeGlob(value) {
  return value.replace(/[*?[]/g, (char) => `[${char}]`);
}

const OPEN_REASONS = {
  SQLITE_BUSY: 'busy',
  SQLITE_LOCKED: 'busy',
  SQLITE_NOTADB: 'not-a-database',
  SQLITE_CANTOPEN: 'unavailable',
  SQLITE_READONLY: 'readonly',
  SQLITE_READONLY_DIRECTORY: 'readonly',
  SQLITE_READONLY_CANTINIT: 'readonly',
  SQLITE_CORRUPT: 'corrupt',
  SQLITE_IOERR: 'io-error'
};

function openReason(error) {
  const code = error && error.code ? String(error.code) : '';
  return OPEN_REASONS[code] || 'unknown';
}

function openError(error) {
  const reason = openReason(error);
  if (reason === 'busy') return new QeedError('Database is busy; another process holds a lock', 'QEED_BUSY', { reason: 'busy' });
  if (reason === 'corrupt') return new QeedError('Database file is corrupt or not a database', 'QEED_CORRUPT', { reason: 'corrupt' });
  return new QeedError('Database file could not be opened', 'QEED_OPEN', { reason });
}

const TEMP_STORE = { default: 0, file: 1, memory: 2 };

class Database {
  constructor(file, options, hooks = {}) {
    this.file = file;
    this.options = options;
    this.hooks = hooks;
    this.sweeper = null;
    this.statements = null;
    this.features = null;
    this.maxPages = 0;
    this.prepared = new Map();
    this.statementHits = 0;
    this.statementMisses = 0;
    this.statementEvictions = 0;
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
      this.checkpoints = 0;
      this.lastCheckpointAt = null;
    } catch (error) {
      throw openError(error);
    }
    try {
      retrySqliteBusy(() => this.applyPragmas());
      if (readonly) {
        const table = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'").get();
        if (!table) {
          this.db.close();
          throw new QeedError('Database file does not contain a Qeed schema', 'QEED_SCHEMA');
        }
        verify(this.db);
      } else {
        retrySqliteBusy(() => migrate(this.db));
      }
      this.applyFileBudget();
      this.features = this.detectFeatures();
      this.statements = this.prepareStatements();
      if (this.options.quickCheck) this.quickCheck();
    } catch (error) {
      if (this.db && this.db.open) this.db.close();
      this.db = null;
      if (error instanceof QeedError) throw error;
      const message = String(error && error.message ? error.message : '');
      if (/no such (column|table)/i.test(message)) {
        throw new QeedError('Database file has an incompatible schema', 'QEED_SCHEMA');
      }
      throw openError(error);
    }
    this.startSweeper();
  }

  guard(fn) {
    const retries = this.options.busyRetries;
    const run = () => {
      try {
        return fn();
      } catch (error) {
        let translated = translateError(error);
        if (this.maxPages > 0 && translated && translated.code === 'QEED_DISK_FULL') {
          translated = new QeedError(`The database file would go past its ${Number(this.options.maxFileBytes)} byte budget`, 'QEED_DISK_FULL', { reason: 'file-size', budget: Number(this.options.maxFileBytes) });
        }
        this.hooks.countError?.(translated && translated.code ? translated.code : 'QEED_ERROR');
        throw translated;
      }
    };
    if (!retries) return run();
    return retrySqliteBusy(run, { attempts: retries + 1, wait: 25, budget: this.options.busyRetryBudget });
  }

  quickCheck() {
    let result = '';
    try {
      const rows = this.db.pragma('quick_check');
      result = rows && rows.length > 0 ? String(Object.values(rows[0])[0]) : '';
    } catch {
      throw new QeedError('The database failed the quick check', 'QEED_CORRUPT', { reason: 'quick-check' });
    }
    if (result.toLowerCase() !== 'ok') {
      throw new QeedError('The database failed the quick check', 'QEED_CORRUPT', { reason: 'quick-check' });
    }
    return true;
  }

  space() {
    const pragma = (name) => {
      const rows = this.db.pragma(name);
      return rows && rows.length > 0 ? Number(Object.values(rows[0])[0]) : 0;
    };
    const pageSize = pragma('page_size');
    const pages = pragma('page_count');
    const freePages = pragma('freelist_count');
    return {
      pageSize,
      pages,
      freePages,
      fragmentation: pages > 0 ? Number((freePages / pages).toFixed(4)) : 0
    };
  }

  tableNames() {
    return new Set(this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
  }

  columnNames(table) {
    return this.db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  }

  detectFeatures() {
    const tables = this.tableNames();
    const columns = this.columnNames('qeed');
    return {
      codec: columns.includes('codec'),
      history: tables.has('qeed_history'),
      change: tables.has('qeed_change'),
      audit: tables.has('qeed_audit'),
      locks: tables.has('qeed_locks'),
      quarantine: tables.has('qeed_quarantine'),
      tombstones: tables.has('qeed_tombstones'),
      fts: tables.has('qeed_fts')
    };
  }

  applyPragmas() {
    const { journalMode, synchronous, busyTimeout, sqliteCacheSize, walAutocheckpoint, tempStore, readonly } = this.options;
    this.db.pragma(`busy_timeout = ${Number(busyTimeout)}`);
    this.db.pragma(`cache_size = ${Number(sqliteCacheSize)}`);
    const temp = TEMP_STORE[String(tempStore)];
    if (temp !== undefined) this.db.pragma(`temp_store = ${temp}`);
    if (readonly) return;
    if (this.file !== ':memory:' && journalMode) {
      this.db.pragma(`journal_mode = ${String(journalMode).toUpperCase()}`);
      if (String(journalMode).toLowerCase() === 'wal') {
        this.db.pragma(`wal_autocheckpoint = ${Number(walAutocheckpoint)}`);
      }
    }
    this.db.pragma(`synchronous = ${String(synchronous).toUpperCase()}`);
    if (Number.isInteger(this.options.mmapSize) && this.options.mmapSize > 0) {
      this.db.pragma(`mmap_size = ${Number(this.options.mmapSize)}`);
    }
  }

  mmap() {
    const requested = Number.isInteger(this.options.mmapSize) ? this.options.mmapSize : 0;
    const row = this.db.pragma('mmap_size');
    const actual = Array.isArray(row) && row.length > 0 ? Number(row[0].mmap_size) : 0;
    return { requested, actual, active: actual > 0 };
  }

  applyFileBudget() {
    const limit = Number(this.options.maxFileBytes);
    this.maxPages = 0;
    if (!Number.isFinite(limit) || limit <= 0) return;
    const pageSize = Number(this.db.pragma('page_size', { simple: true }));
    const used = Number(this.db.pragma('page_count', { simple: true }));
    const floor = used * pageSize;
    if (limit < floor) {
      throw new ValidationError(`maxFileBytes must be at least ${floor} bytes, the size this database already occupies; a smaller ceiling leaves no room for the schema`, { maxFileBytes: limit, floor });
    }
    const pages = Math.floor(limit / pageSize);
    this.maxPages = Number(this.db.pragma(`max_page_count = ${pages}`, { simple: true }));
  }

  prepareStatements() {
    const db = this.db;
    const live = 'namespace = ? AND (expires_at IS NULL OR expires_at > ?)';
    const codecColumn = this.features.codec ? 'codec' : 'NULL AS codec';
    const codecInsert = this.features.codec;
    const columns = 'namespace, key, value, type, meta, expires_at, created_at, updated_at';
    const selectColumns = codecInsert
      ? 'namespace, key, value, type, codec, meta, expires_at, created_at, updated_at'
      : `namespace, key, value, type, ${codecColumn}, meta, expires_at, created_at, updated_at`;
    const insertPrefix = codecInsert
      ? 'INSERT INTO qeed (namespace, key, value, type, codec, meta, expires_at, created_at, updated_at)'
      : 'INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at)';
    const insertValues = codecInsert ? '(?, ?, ?, ?, ?, ?, ?, ?, ?)' : '(?, ?, ?, ?, ?, ?, ?, ?)';
    const statements = {
      selectRow: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE namespace = ? AND key = ?`),
      insertRow: db.prepare(`${insertPrefix} VALUES ${insertValues}`),
      updateRow: db.prepare('UPDATE qeed SET value = ?, type = ?, meta = ?, expires_at = ?, updated_at = ? WHERE namespace = ? AND key = ?'),
      upsertRow: db.prepare(codecInsert
        ? `${insertPrefix} VALUES ${insertValues} ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, type = excluded.type, codec = excluded.codec, meta = excluded.meta, expires_at = excluded.expires_at, updated_at = excluded.updated_at`
        : `${insertPrefix} VALUES ${insertValues} ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, type = excluded.type, meta = excluded.meta, expires_at = excluded.expires_at, updated_at = excluded.updated_at`),
      insertIgnoreRow: db.prepare(codecInsert
        ? `${insertPrefix} VALUES ${insertValues} ON CONFLICT(namespace, key) DO NOTHING`
        : `${insertPrefix} VALUES ${insertValues} ON CONFLICT(namespace, key) DO NOTHING`),
      deleteRow: db.prepare('DELETE FROM qeed WHERE namespace = ? AND key = ?'),
      selectLiveSizes: db.prepare('SELECT key, LENGTH(value) AS bytes FROM qeed WHERE (expires_at IS NULL OR expires_at > ?) AND namespace = ?'),
      slideExpiry: db.prepare('UPDATE qeed SET expires_at = ? WHERE namespace = ? AND key = ? AND expires_at IS NOT NULL'),
      deleteNamespace: db.prepare('DELETE FROM qeed WHERE namespace = ?'),
      deleteAll: db.prepare('DELETE FROM qeed'),
      deleteExpired: db.prepare('DELETE FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ?'),
      listExpired: db.prepare('SELECT namespace, key FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT ?'),
      selectLive: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key GLOB ? ORDER BY key LIMIT ? OFFSET ?`),
      selectLiveAll: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} ORDER BY key LIMIT ? OFFSET ?`),
      selectLiveDesc: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key GLOB ? ORDER BY key DESC LIMIT ? OFFSET ?`),
      selectLiveAllDesc: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} ORDER BY key DESC LIMIT ? OFFSET ?`),
      countLivePattern: db.prepare(`SELECT COUNT(*) AS count FROM qeed WHERE ${live} AND key GLOB ?`),
      selectAfter: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key > ? ORDER BY key LIMIT ?`),
      selectAfterDesc: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key < ? ORDER BY key DESC LIMIT ?`),
      selectAfterMatch: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key GLOB ? AND key > ? ORDER BY key LIMIT ?`),
      selectAfterMatchDesc: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key GLOB ? AND key < ? ORDER BY key DESC LIMIT ?`),
      countLive: db.prepare(`SELECT COUNT(*) AS count FROM qeed WHERE ${live}`),
      countAll: db.prepare('SELECT COUNT(*) AS count FROM qeed'),
      countLiveAll: db.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NULL OR expires_at > ?'),
      countExpired: db.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ?'),
      bytes: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE namespace = ?'),
      bytesLive: db.prepare(`SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE ${live}`),
      bytesAll: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed'),
      bytesLiveNamespace: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE namespace = ? AND (expires_at IS NULL OR expires_at > ?)'),
      bytesLiveAll: db.prepare('SELECT COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed WHERE expires_at IS NULL OR expires_at > ?'),
      namespaces: db.prepare('SELECT namespace, COUNT(*) AS count FROM qeed WHERE expires_at IS NULL OR expires_at > ? GROUP BY namespace ORDER BY namespace'),
      randomRow: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} ORDER BY RANDOM() LIMIT 1`),
      oldest: db.prepare('SELECT MIN(created_at) AS created FROM qeed WHERE namespace = ?'),
      newest: db.prepare('SELECT MAX(updated_at) AS updated FROM qeed WHERE namespace = ?'),
      schemaVersion: db.prepare("SELECT value FROM qeed_meta WHERE name = 'schema_version'"),
      expiringAll: db.prepare('SELECT namespace, key, expires_at FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ? AND expires_at > ? ORDER BY expires_at ASC LIMIT ?'),
      expiringNs: db.prepare('SELECT namespace, key, expires_at FROM qeed WHERE namespace = ? AND expires_at IS NOT NULL AND expires_at <= ? AND expires_at > ? ORDER BY expires_at ASC LIMIT ?'),
      metaGet: db.prepare('SELECT value FROM qeed_meta WHERE name = ?'),
      jsonbText: db.prepare('SELECT json(?) AS text'),
      jsonbFromText: db.prepare('SELECT jsonb(?) AS blob'),
      metaPrefix: db.prepare('SELECT value FROM qeed_meta WHERE name LIKE ? || \'%\''),
      metaDelete: db.prepare('DELETE FROM qeed_meta WHERE name = ?'),
      metaSet: db.prepare('INSERT INTO qeed_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value'),
      countNamespace: db.prepare('SELECT COUNT(*) AS count FROM qeed WHERE namespace = ?'),
      scanAfter: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key > ? ORDER BY key LIMIT ?`),
      scanBefore: db.prepare(`SELECT ${selectColumns} FROM qeed WHERE ${live} AND key < ? ORDER BY key DESC LIMIT ?`)
    };
    if (this.features.history) {
      statements.historyInsert = db.prepare('INSERT INTO qeed_history (namespace, key, seq, value, type, codec, meta, expires_at, op, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      statements.historyMax = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM qeed_history WHERE namespace = ? AND key = ?');
      statements.historyList = db.prepare('SELECT seq, value, type, codec, meta, expires_at, op, recorded_at FROM qeed_history WHERE namespace = ? AND key = ? ORDER BY seq DESC LIMIT ?');
      statements.historyGet = db.prepare('SELECT seq, value, type, codec, meta, expires_at, op, recorded_at FROM qeed_history WHERE namespace = ? AND key = ? AND seq = ?');
      statements.historyPrune = db.prepare('DELETE FROM qeed_history WHERE namespace = ? AND key = ? AND seq < ?');
      statements.historyCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_history WHERE namespace = ?');
      statements.historyDeleteKey = db.prepare('DELETE FROM qeed_history WHERE namespace = ? AND key = ?');
      statements.historyDeleteNamespace = db.prepare('DELETE FROM qeed_history WHERE namespace = ?');
      statements.historyAt = db.prepare('SELECT seq, value, type, codec, meta, expires_at, op, recorded_at FROM qeed_history WHERE namespace = ? AND key = ? AND recorded_at > ? ORDER BY recorded_at ASC, seq ASC LIMIT 1');
      statements.historyKeysAt = db.prepare('SELECT DISTINCT key FROM qeed_history WHERE namespace = ? AND recorded_at > ? ORDER BY key');
      statements.historyAll = db.prepare('SELECT namespace, key, seq, value, type, codec, meta, expires_at, op, recorded_at FROM qeed_history ORDER BY namespace, key, seq');
      statements.historyBroken = db.prepare("SELECT COUNT(*) AS count FROM qeed_history WHERE op NOT IN ('set', 'delete', 'revert')");
    }
    if (this.features.change) {
      statements.changeInsert = db.prepare('INSERT INTO qeed_change (namespace, key, op, ts) VALUES (?, ?, ?, ?)');
      statements.changeMax = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM qeed_change');
      statements.changeSince = db.prepare('SELECT seq, namespace, key, op, ts FROM qeed_change WHERE seq > ? ORDER BY seq ASC LIMIT ?');
      statements.changePrune = db.prepare('DELETE FROM qeed_change WHERE seq <= ?');
    }
    if (this.features.audit) {
      statements.auditInsert = db.prepare('INSERT INTO qeed_audit (ts, op, namespace, key, hash, prev) VALUES (?, ?, ?, ?, ?, ?)');
      statements.auditLast = db.prepare('SELECT seq, ts, op, namespace, key, hash, prev FROM qeed_audit ORDER BY seq DESC LIMIT 1');
      statements.auditAll = db.prepare('SELECT seq, ts, op, namespace, key, hash, prev FROM qeed_audit ORDER BY seq ASC LIMIT ?');
      statements.auditCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_audit');
      statements.auditRange = db.prepare('SELECT seq, ts, op, namespace, key, hash, prev FROM qeed_audit WHERE seq > ? ORDER BY seq ASC LIMIT ?');
    }
    if (this.features.locks) {
      statements.lockAcquire = db.prepare(`INSERT INTO qeed_locks (name, token, owner, expires_at, acquired_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET token = excluded.token, owner = excluded.owner, expires_at = excluded.expires_at, acquired_at = excluded.acquired_at
        WHERE qeed_locks.expires_at <= excluded.acquired_at`);
      statements.lockGet = db.prepare('SELECT name, token, owner, expires_at, acquired_at FROM qeed_locks WHERE name = ?');
      statements.lockRelease = db.prepare('DELETE FROM qeed_locks WHERE name = ? AND token = ?');
      statements.lockRenew = db.prepare('UPDATE qeed_locks SET expires_at = ? WHERE name = ? AND token = ?');
      statements.lockPurge = db.prepare('DELETE FROM qeed_locks WHERE expires_at <= ?');
      statements.lockCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_locks');
      statements.lockList = db.prepare('SELECT name, token, owner, expires_at, acquired_at FROM qeed_locks ORDER BY name');
    }
    if (this.features.quarantine) {
      statements.quarantineInsert = db.prepare('INSERT INTO qeed_quarantine (namespace, key, value, reason, moved_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, reason = excluded.reason, moved_at = excluded.moved_at');
      statements.quarantineList = db.prepare('SELECT namespace, key, reason, moved_at FROM qeed_quarantine ORDER BY namespace, key');
      statements.quarantineCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_quarantine');
    }
    if (this.features.tombstones) {
      statements.tombstoneSet = db.prepare('INSERT INTO qeed_tombstones (namespace, key, deleted_at) VALUES (?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET deleted_at = excluded.deleted_at');
      statements.tombstoneClear = db.prepare('DELETE FROM qeed_tombstones WHERE namespace = ? AND key = ?');
      statements.tombstoneList = db.prepare('SELECT namespace, key, deleted_at FROM qeed_tombstones ORDER BY namespace, key');
      statements.tombstoneCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_tombstones');
    }
    if (this.features.fts) {
      statements.ftsDelete = db.prepare('DELETE FROM qeed_fts WHERE namespace = ? AND key = ?');
      statements.ftsInsert = db.prepare('INSERT INTO qeed_fts (namespace, key, body) VALUES (?, ?, ?)');
      statements.ftsClear = db.prepare('DELETE FROM qeed_fts');
      statements.ftsCount = db.prepare('SELECT COUNT(*) AS count FROM qeed_fts');
    }
    if (this.features.codec) {
      statements.selectAllForRepair = db.prepare(`SELECT ${selectColumns} FROM qeed`);
    }
    return statements;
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

    const remove = this.db.transaction((rows) => {
      let changes = 0;
      for (const row of rows) {
        changes += this.statements.deleteRow.run(row.namespace, row.key).changes;
        if (this.features && this.features.fts && this.statements.ftsDelete) {
          this.statements.ftsDelete.run(row.namespace, row.key);
        }
      }
      return changes;
    });
    const removed = this.guard(() => remove(expired));
    this.hooks.emit?.('expire', { keys: expired, count: expired.length, swept: removed });
    return removed;
  }

  dataVersion() {
    const rows = this.db.pragma('data_version');
    return rows && rows.length > 0 ? Number(rows[0].data_version) : 0;
  }

  close() {
    this.stopSweeper();
    this.statements = null;
    this.prepared = new Map();
    if (this.db && this.db.open) this.db.close();
  }

  prepareCached(sql) {
    const cached = this.prepared.get(sql);
    if (cached !== undefined) {
      this.statementHits += 1;
      return cached;
    }
    const statement = this.db.prepare(sql);
    this.statementMisses += 1;
    const limit = this.options.statementCacheEntries;
    if (this.prepared.size >= limit) {
      const oldest = this.prepared.keys().next().value;
      this.prepared.delete(oldest);
      this.statementEvictions += 1;
    }
    this.prepared.set(sql, statement);
    return statement;
  }

  statementCache() {
    const total = this.statementHits + this.statementMisses;
    return {
      limit: this.options.statementCacheEntries,
      size: this.prepared.size,
      hits: this.statementHits,
      misses: this.statementMisses,
      evictions: this.statementEvictions,
      hitRate: total === 0 ? 0 : Number((this.statementHits / total).toFixed(4))
    };
  }

  reopen(file) {
    this.close();
    this.open(file || this.file);
  }

  checkpoint() {
    if (this.file === ':memory:') return;
    this.db.pragma('wal_checkpoint(TRUNCATE)');
    this.checkpoints += 1;
    this.lastCheckpointAt = Date.now();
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
}

module.exports = { Database, DEFAULTS, PRESETS, escapeGlob, containerLimits, deriveDefaults, SCHEMA_VERSION };
