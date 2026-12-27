'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const BetterSqlite3 = require('better-sqlite3');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { Database, DEFAULTS, PRESETS, escapeGlob, containerLimits, deriveDefaults } = require('./core/database');
const { createKeyTemplate } = require('./core/key-template');
const { createScope } = require('./core/scope');
const { deprecate, deprecations, clearDeprecations } = require('./core/deprecation');
const { Codec } = require('./core/codec');
const { History } = require('./managers/history');
const { Audit } = require('./managers/audit');
const { Search } = require('./managers/search');
const { Locks } = require('./managers/locks');
const { Schema, validators } = require('./managers/validation');
const { Integrity } = require('./managers/integrity');
const { Cache } = require('./managers/cache');
const { Transactions } = require('./managers/transactions');
const { Backup } = require('./managers/backup');
const { Metrics, formatPrometheus } = require('./managers/metrics');
const { Events, matchGlob } = require('./managers/events');
const { QueryBuilder, jsonPath } = require('./query/builder');
const { serialize, deserialize } = require('./core/serializer');
const { retryWithinBudget, waitSync } = require('./core/retry');
const { assertSafe, sanitize, deepMerge, deepEqual, FORBIDDEN_KEYS } = require('./core/values');
const {
  QeedError,
  InvalidKeyError,
  InvalidValueError,
  ValidationError,
  TransactionError,
  QueryError,
  BackupError,
  CacheError,
  DecryptionError,
  LockError,
  QueueError,
  ClusterError,
  NotLeaderError,
  SearchError,
  IntegrityError,
  ServerError
} = require('./core/errors');
const fileLock = require('./core/filelock');
const { assertSupportedNode } = require('./core/engine');
const { normalizeOptions: optionsObject } = require('./core/validator');
const { Views } = require('./managers/views');
const { Redactor } = require('./core/redact');
const { METHOD_OPTIONS } = require('./core/options-table');
const {
  validateKey,
  validateNamespace,
  validateReferenceType,
  validateTtl,
  validateInteger,
  validatePattern,
  validateField,
  isAsyncFunction
} = require('./core/validator');

const SLOW_QUERY_KEEP = 100;
const STATS_HISTORY_KEEP = 100;

const DEFAULT_OPTIONS = { allowKeys: null, keyPolicy: null };

const OPTION_KEYS = new Set([
  'namespace',
  'maxValueSize',
  'cacheEntries',
  'cacheEnabled',
  'cacheMaxBytes',
  'cacheConsistency',
  'busyTimeout',
  'sqliteCacheSize',
  'mmapSize',
  'metricsStore',
  'journalMode',
  'synchronous',
  'sweeperInterval',
  'autoSweep',
  'quickCheck',
  'jsonb',
  'redactKeys',
  'redactPatterns',
  'redactReplacement',
  'maxNamespaceBytes',
  'busyRetries',
  'busyRetryBudget',
  'walAutocheckpoint',
  'readonly',
  'fileMustExist',
  'preset',
  'maxKeys',
  'maxFileBytes',
  'onQuery',
  'onSpan',
  'slowQueryMs',
  'slowOpMs',
  'now',
  'clockGuard',
  'clockToleranceMs',
  'tempStore',
  'negativeCacheMs',
  'statementCacheEntries',
  'slidingTtl',
  'allowKeys',
  'keyPolicy',
  'writeBudget',
  'allowPaths',
  'openRecord',
  'debug',
  'history',
  'historyMaxVersions',
  'changeLog',
  'audit',
  'fts',
  'compression',
  'compressAbove',
  'encryptionKey'
]);

const CACHE_REGISTRY = new Map();

const MISSING = Symbol.for('qeed.missing');

function parseEntries(entries, label) {
  const list = [];
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (Array.isArray(entry)) {
        if (entry.length !== 2) throw new ValidationError(`${label} pairs must be [key, value]`);
        list.push({ key: entry[0], value: entry[1], options: {} });
      } else if (entry !== null && typeof entry === 'object') {
        if (entry.key === undefined) throw new ValidationError(`${label} records need a key`);
        list.push({ key: entry.key, value: entry.value, options: entry.options || {} });
      } else {
        throw new ValidationError(`${label} entries must be [key, value] pairs or records with a key`);
      }
    }
    return list;
  }
  if (entries !== null && typeof entries === 'object' && !Buffer.isBuffer(entries)) {
    for (const [key, value] of Object.entries(entries)) list.push({ key, value, options: {} });
    return list;
  }
  throw new ValidationError(`${label} needs an array of entries or a plain object`);
}

function cachesFor(file, options) {
  const config = { enabled: options.cacheEnabled, maxEntries: options.cacheEntries, maxBytes: options.cacheMaxBytes };
  const cache = new Cache(config);
  if (file === ':memory:') return { cache, group: [cache], id: null };
  const id = path.resolve(file);
  let group = CACHE_REGISTRY.get(id);
  if (!group) {
    group = [];
    CACHE_REGISTRY.set(id, group);
  }
  group.push(cache);
  return { cache, group, id };
}

function releaseCache(id, cache, group) {
  cache.clear();
  if (id === null) return;
  const index = group.indexOf(cache);
  if (index !== -1) group.splice(index, 1);
  if (group.length === 0) CACHE_REGISTRY.delete(id);
}

function normalizeOptions(options) {
  if (options === undefined || options === null) options = {};
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new ValidationError('Options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) throw new ValidationError(`Unknown option "${key}"`);
  }
  const preset = options.preset === undefined ? DEFAULTS.preset : String(options.preset).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(PRESETS, preset)) {
    throw new ValidationError('preset must be fast, balanced or durable');
  }
  const merged = { ...DEFAULTS, ...PRESETS[preset], ...options, preset };
  const detected = containerLimits();
  Object.defineProperty(merged, 'containerLimits', { value: detected, enumerable: false });
  if (detected.source !== 'none') {
    const derived = deriveDefaults(detected);
    if (options.cacheEntries === undefined && derived.cacheEntries !== undefined) merged.cacheEntries = derived.cacheEntries;
    if (options.sqliteCacheSize === undefined && derived.sqliteCacheSize !== undefined) merged.sqliteCacheSize = derived.sqliteCacheSize;
  }
  if (options.debug === undefined && process.env.QEED_DEBUG !== undefined) {
    merged.debug = !['0', 'false', 'no', 'off', ''].includes(String(process.env.QEED_DEBUG).toLowerCase());
  }
  validateNamespace(merged.namespace);
  validateInteger(merged.maxValueSize, 'maxValueSize', { min: 1 });
  validateInteger(merged.cacheEntries, 'cacheEntries', { min: 0 });
  validateInteger(merged.busyTimeout, 'busyTimeout', { min: 0 });
  validateInteger(merged.walAutocheckpoint, 'walAutocheckpoint', { min: 0 });
  validateInteger(merged.maxNamespaceBytes, 'maxNamespaceBytes', { min: 0 });
  validateInteger(merged.busyRetries, 'busyRetries', { min: 0, max: 100 });
  validateInteger(merged.busyRetryBudget, 'busyRetryBudget', { min: 1, max: 60_000 });
  if (typeof merged.quickCheck !== 'boolean') {
    throw new ValidationError('quickCheck must be true or false');
  }
  if (merged.sweeperInterval !== 0) {
    validateInteger(merged.sweeperInterval, 'sweeperInterval', { min: 1000 });
  }
  if (!['wal', 'delete', 'truncate', 'persist'].includes(String(merged.journalMode).toLowerCase())) {
    throw new ValidationError('journalMode must be wal, delete, truncate or persist');
  }
  if (!['off', 'normal', 'full', 'extra'].includes(String(merged.synchronous).toLowerCase())) {
    throw new ValidationError('synchronous must be off, normal, full or extra');
  }
  validateInteger(merged.cacheMaxBytes, 'cacheMaxBytes', { min: 0 });
  if (!['process', 'file'].includes(String(merged.cacheConsistency))) {
    throw new ValidationError('cacheConsistency must be process or file');
  }
  validateInteger(merged.maxKeys, 'maxKeys', { min: 0 });
  validateInteger(merged.maxFileBytes, 'maxFileBytes', { min: 0 });
  if (merged.onQuery !== null && merged.onQuery !== undefined && typeof merged.onQuery !== 'function') {
    throw new ValidationError('onQuery must be a function');
  }
  if (merged.onSpan !== null && merged.onSpan !== undefined && typeof merged.onSpan !== 'function') {
    throw new ValidationError('onSpan must be a function');
  }
  validateInteger(merged.slowQueryMs, 'slowQueryMs', { min: 0 });
  validateInteger(merged.slowOpMs, 'slowOpMs', { min: 0 });
  if (merged.now !== null && merged.now !== undefined && typeof merged.now !== 'function') {
    throw new ValidationError('now must be a function returning epoch milliseconds');
  }
  if (!['off', 'report', 'strict'].includes(merged.clockGuard)) {
    throw new ValidationError('clockGuard must be off, report or strict');
  }
  validateInteger(merged.clockToleranceMs, 'clockToleranceMs', { min: 0 });
  validateInteger(merged.negativeCacheMs, 'negativeCacheMs', { min: 0 });
  validateInteger(merged.statementCacheEntries, 'statementCacheEntries', { min: 1, max: 10_000 });
  validateInteger(merged.mmapSize, 'mmapSize', { min: 0 });
  if (!['default', 'file', 'memory'].includes(merged.tempStore)) {
    throw new ValidationError('tempStore must be default, file or memory');
  }
  validateInteger(merged.slidingTtl, 'slidingTtl', { min: 0 });
  if (merged.allowKeys !== null && merged.allowKeys !== undefined) {
    if (!Array.isArray(merged.allowKeys) || merged.allowKeys.length === 0) {
      throw new ValidationError('allowKeys must be a non-empty array of patterns');
    }
    for (const pattern of merged.allowKeys) {
      if (typeof pattern !== 'string' || pattern.length === 0) throw new ValidationError('allowKeys patterns must be non-empty strings');
    }
  }
  if (merged.keyPolicy !== null && merged.keyPolicy !== undefined && typeof merged.keyPolicy !== 'function') {
    throw new ValidationError('keyPolicy must be a function');
  }
  if (merged.writeBudget !== null && merged.writeBudget !== undefined) {
    if (typeof merged.writeBudget !== 'object' || Array.isArray(merged.writeBudget)) {
      throw new ValidationError('writeBudget must be an object of { writes, perMs }');
    }
    validateInteger(merged.writeBudget.writes, 'writeBudget.writes', { min: 1 });
    validateInteger(merged.writeBudget.perMs, 'writeBudget.perMs', { min: 1 });
  }
  if (merged.openRecord !== undefined && typeof merged.openRecord !== 'boolean') {
    throw new ValidationError('openRecord must be true or false');
  }
  if (merged.allowPaths !== null && merged.allowPaths !== undefined) {
    if (!Array.isArray(merged.allowPaths) || merged.allowPaths.length === 0) {
      throw new ValidationError('allowPaths must be a non-empty array of directories');
    }
    for (const entry of merged.allowPaths) {
      if (typeof entry !== 'string' || entry.length === 0) throw new ValidationError('allowPaths entries must be non-empty strings');
    }
  }
  if (typeof merged.debug !== 'boolean') {
    throw new ValidationError('debug must be true or false');
  }
  validateInteger(merged.compressAbove, 'compressAbove', { min: 0 });
  if (merged.historyMaxVersions !== 0) {
    validateInteger(merged.historyMaxVersions, 'historyMaxVersions', { min: 1, max: 10000 });
  }
  if (!['off', 'auto'].includes(String(merged.compression).toLowerCase())) {
    throw new ValidationError('compression must be off or auto');
  }
  merged.compression = String(merged.compression).toLowerCase();
  return merged;
}

class Qeed {

  constructor(file = ':memory:', options = {}) {
    assertSupportedNode();
    options = optionsObject(options, 'constructor');
    if (file !== null && typeof file === 'object') {
      options = file;
      file = ':memory:';
    }
    if (typeof file !== 'string' || file.length === 0) {
      throw new ValidationError('Database file must be a non-empty string');
    }
    this.options = normalizeOptions(options);
    this.namespace = this.options.namespace;
    this.events = new Events();
    this.metrics = new Metrics();
    this.slowLog = [];
    this.slowOpLog = [];
    this.lastNow = null;
    this.statsSamples = [];
    this.negative = new Map();
    this.traces = [];
    this.slowOpDepth = 0;
    this.shutdownHandlers = [];
    this.writeWindow = [];
    const { cache, group, id } = cachesFor(file, this.options);
    this.cache = cache;
    this.caches = group;
    this.cacheId = id;
    this.database = new Database(file, this.options, {
      emit: (name, payload) => this.events.emit(name, payload),
      countError: (code) => this.metrics.increment(`error.${code}`),
      query: (entry) => {
        this.metrics.increment('query');
        this.#slowQuery(entry);
        const hook = this.options.onQuery;
        if (typeof hook !== 'function') return;
        try {
          hook(entry);
        } catch (error) {
          this.metrics.increment('error.QEED_HOOK');
          this.events.emit('hookError', { hook: 'onQuery', message: error && error.message ? error.message : String(error) });
        }
      }
    });
    this.fileLock = null;
    this.fileIdentity = null;
    if (this.database.file !== ':memory:') {
      this.fileLock = fileLock.acquire(this.database.file);
      this.fileIdentity = fileLock.identity(this.database.file);
    }
    this.refreshVersion = this.database.dataVersion();
    this.transactions = new Transactions(this.database, { rollback: () => {
      this.#invalidateNamespace();
      this.#debug('transaction', 'rolled back', {});
    } });
    this.backups = new Backup(this.database);
    this.codec = new Codec(this.database, this.options);
    this.historyManager = new History(this.database, this.options, (type, codec, payload) => this.#decode(type, codec, payload));
    this.viewManager = new Views(this);
    this.redactor = new Redactor(this.options);
    this.audit = new Audit(this.database, this.options);
    this.searchIndex = new Search(this.database, this.options);
    this.lockManager = new Locks(this.database, this.options);
    this.schema = new Schema();
    this.pluginNames = new Set();
    this.integrity = new Integrity(this);
    this.events.tap((event, payload) => {
      if (event !== 'expire' || !Array.isArray(payload.keys)) return;
      for (const row of payload.keys) this.#invalidate(row.namespace, row.key);
    });
    if (this.options.openRecord === true && this.options.readonly !== true) this.#recordOpen();
  }

  #invalidate(ns, key) {
    for (const cache of this.caches) cache.delete(ns, key);
  }

  #invalidateNamespace(ns) {
    for (const cache of this.caches) cache.clear(ns);
  }

  #assertOpen() {
    if (!this.database.db || !this.database.db.open) {
      throw new QeedError('Database is closed', 'QEED_CLOSED');
    }
  }

  #now() {
    const value = this.options.now === null || this.options.now === undefined ? Date.now() : this.options.now();
    const previous = this.lastNow;
    this.lastNow = value;
    if (previous === null || this.options.clockGuard === 'off') return value;
    const backwardsByMs = previous - value;
    if (backwardsByMs <= this.options.clockToleranceMs) return value;
    this.metrics.increment('clock.skew');
    this.events.emit('clockSkew', { previous, current: value, backwardsByMs });
    if (this.options.clockGuard === 'strict') {
      throw new ValidationError(`The clock moved backwards by ${backwardsByMs} ms`, { reason: 'clock-skew', previous, current: value });
    }
    return value;
  }

  #assertWritable() {
    if (this.options.readonly) throw new QeedError('Database is read-only', 'QEED_READONLY');
    if (this.fileIdentity !== null) {
      const current = fileLock.identity(this.database.file);
      if (current === null || current.dev !== this.fileIdentity.dev || current.ino !== this.fileIdentity.ino) {
        throw new QeedError(
          `The database file at ${this.database.file} was replaced by another process after this handle opened, so this write would go to the old file and be lost; close this handle and reopen it`,
          'QEED_FILE_REPLACED'
        );
      }
    }
  }

  #ns(options) {
    if (options && options.namespace !== undefined) return validateNamespace(options.namespace);
    return this.namespace;
  }

  #metaText(meta) {
    if (meta === undefined || meta === null) return null;
    return JSON.stringify(sanitize(meta));
  }

  #encode(value, options = {}) {
    const encoded = serialize(assertSafe(value));
    if (encoded.payload.length > this.options.maxValueSize) {
      throw new InvalidValueError(`Value exceeds the maximum size of ${this.options.maxValueSize} bytes`);
    }
    if (this.options.jsonb === true && encoded.type === 'json') {
      const stored = this.codec.jsonbFromText(encoded.payload.toString('utf8'));
      const sealedJsonb = this.codec.encode(stored, options.compress === true);
      return { type: 'jsonb', payload: sealedJsonb.payload, codec: sealedJsonb.codec };
    }
    const sealed = this.codec.encode(encoded.payload, options.compress === true);
    return { type: encoded.type, payload: sealed.payload, codec: sealed.codec };
  }

  #decode(type, codec, payload) {
    const bytes = this.codec.decode(codec, Buffer.isBuffer(payload) ? payload : Buffer.from(payload));
    if (type === 'jsonb') {
      const text = this.codec.jsonbText(bytes);
      if (text === null) throw new InvalidValueError('Stored value is not valid JSONB');
      return deserialize('json', Buffer.from(text, 'utf8'));
    }
    return deserialize(type, bytes);
  }

  #value(row) {
    return this.#decode(row.type, row.codec, row.payload);
  }

  #redactKey(key) {
    return this.redactor === undefined ? key : this.redactor.key(key);
  }

  #checkFreshness() {
    if (this.options.cacheConsistency !== 'file') return;
    const version = this.database.dataVersion();
    if (this.cacheVersion === undefined) {
      this.cacheVersion = version;
      return;
    }
    if (version === this.cacheVersion) return;
    this.cacheVersion = version;
    this.#invalidateNamespace();
  }

  #mutate(fn) {
    this.#assertOpen();
    if (this.transactions.depth > 0) return fn();
    return this.transactions.run(fn);
  }

  #debug(area, message, data) {
    if (this.options.debug !== true) return;
    this.events.emit('debug', { area, message, data, at: this.#now() });
  }

  #log(namespace, key, op, now) {
    if (this.negative.size > 0) this.negative.delete(`${namespace}\u0000${key}`);
    if (this.options.changeLog && this.database.features.change) {
      this.database.statements.changeInsert.run(namespace, key, op, now);
    }
    if (this.options.audit) this.audit.record(op, namespace, key, now);
  }

  #recordHistory(namespace, key, row, op, now) {
    if (!this.options.history) return;
    this.historyManager.record(namespace, key, row, op, now);
  }

  #index(namespace, key, value, type, codec) {
    if (!this.options.fts) return;
    if ((type !== 'json' && type !== 'jsonb') || (codec !== null && codec !== undefined && String(codec).includes('aes'))) {
      this.searchIndex.remove(namespace, key);
      return;
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    this.searchIndex.index(namespace, key, text);
  }

  #evict(namespace, keepKey) {
    const max = this.options.maxKeys;
    if (max <= 0) return [];
    const statements = this.database.statements;
    const now = this.#now();
    const count = statements.countLive.get(namespace, now).count;
    if (count <= max) return [];
    const excess = count - max;
    const victims = this.database.guard(() => this.database.db
      .prepare('SELECT key FROM qeed WHERE namespace = ? AND key <> ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at ASC, key ASC LIMIT ?')
      .all(namespace, keepKey, now, excess));
    const evicted = [];
    for (const victim of victims) {
      const info = this.database.guard(() => statements.deleteRow.run(namespace, victim.key));
      if (info.changes === 0) continue;
      this.#invalidate(namespace, victim.key);
      this.searchIndex.remove(namespace, victim.key);
      this.metrics.increment('evict');
      evicted.push(victim.key);
      this.events.emit('evict', { namespace, key: victim.key });
    }
    return evicted;
  }

  #row(ns, key, options = {}) {
    this.#checkFreshness();
    const negativeMs = this.options.negativeCacheMs;
    const negativeKey = `${ns}\u0000${key}`;
    if (negativeMs > 0 && options.fresh !== true) {
      const known = this.negative.get(negativeKey);
      if (known !== undefined) {
        if (known > this.#now()) {
          this.metrics.increment('cache.negativeHits');
          return null;
        }
        this.negative.delete(negativeKey);
      }
    }
    const cached = options.fresh === true ? undefined : this.cache.get(ns, key);
    if (cached !== undefined) {
      this.metrics.increment('cache.hits');

      const payload = cached.type === 'buffer' && Buffer.isBuffer(cached.payload) ? Buffer.from(cached.payload) : cached.payload;
      return { ...cached, payload, key, namespace: ns };
    }
    this.metrics.increment('cache.misses');
    const row = this.database.statements.selectRow.get(ns, key);
    if (!row) {
      if (negativeMs > 0) this.negative.set(negativeKey, this.#now() + negativeMs);
      return null;
    }
    if (row.expires_at !== null && row.expires_at <= this.#now()) {

      if (!this.options.readonly) this.#expireRow(row.namespace, row.key);
      return null;
    }
    const entry = {
      type: row.type,
      payload: row.value,
      codec: row.codec ?? null,
      meta: row.meta,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
    this.cache.set(ns, key, entry);

    const payload = entry.type === 'buffer' ? Buffer.from(entry.payload) : entry.payload;
    return { ...entry, payload, key: this.#redactKey(row.key), namespace: row.namespace };
  }

  #expireRow(ns, key) {
    this.database.guard(() => this.database.statements.deleteRow.run(ns, key));
    if (this.searchIndex.available) this.searchIndex.remove(ns, key);
    this.#invalidate(ns, key);
    this.metrics.increment('expired');
    this.events.emit('expire', { keys: [{ namespace: ns, key }], count: 1, swept: 1 });
  }

  set(key, value, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'set', METHOD_OPTIONS.set);
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    const ttl = validateTtl(options.ttl);
    this.schema.check(key, value, ns);
    const encoded = this.#encode(value, options);
    const metaText = this.#metaText(options.meta);
    const now = this.#now();
    const expiresAt = ttl === null ? null : now + ttl;
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      const result = this.#persist(ns, key, encoded, expiresAt, metaText, existing, value);
      if (options.previous !== true) return result;
      return { ...result, previous: existing ? this.#value(existing) : undefined };
    });
  }

  get(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'get', METHOD_OPTIONS.get);
    validateKey(key);
    const ns = this.#ns(options);
    const found = this.#row(ns, key);
    if (!found) {
      this.metrics.increment('miss');
      return undefined;
    }
    const row = this.#slide(ns, key, found);
    this.metrics.increment('get');
    this.metrics.increment('hit');
    return this.#value(row);
  }

  getRaw(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'getRaw', METHOD_OPTIONS.getRaw);
    validateKey(key);
    const ns = this.#ns(options);
    const found = this.#row(ns, key);
    if (!found) {
      this.metrics.increment('miss');
      return undefined;
    }
    const row = this.#slide(ns, key, found);
    this.metrics.increment('get');
    this.metrics.increment('hit');
    const bytes = Buffer.isBuffer(row.payload) ? Buffer.from(row.payload) : Buffer.from(String(row.payload));
    return { type: row.type, codec: row.codec ?? null, bytes };
  }

  has(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'has', METHOD_OPTIONS.has);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#row(ns, key);
    return row !== null;
  }

  delete(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'delete', METHOD_OPTIONS.delete);
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    if (options.cascade === true) {
      const doomed = [];
      const seen = new Set();
      const queue = [key];
      while (queue.length > 0) {
        const current = queue.shift();
        if (seen.has(current)) continue;
        seen.add(current);
        doomed.push(current);
        for (const child of this.referencedBy(current, { namespace: ns })) queue.push(child);
      }
      let removed = 0;
      for (const target of doomed) {
        if (this.delete(target, { ...options, cascade: false })) removed += 1;
        this.database.statements.metaDelete.run(this.#refKey(ns, target));
      }
      return { removed, keys: doomed };
    }
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      if (this.options.history && existing) this.#recordHistory(ns, key, existing, 'delete', this.#now());
      if (options.secure === true && existing) {
        const length = Buffer.isBuffer(existing.payload) ? existing.payload.length : Buffer.byteLength(String(existing.payload));
        this.database.guard(() => this.database.db.prepare('UPDATE qeed SET value = ?, meta = NULL, codec = NULL WHERE namespace = ? AND key = ?')
          .run(crypto.randomBytes(Math.max(1, length)), ns, key));
      }
      const result = this.database.guard(() => this.database.statements.deleteRow.run(ns, key));
      this.database.statements.metaDelete.run(this.#refKey(ns, key));
      this.#invalidate(ns, key);
      if (result.changes === 0) return false;
      this.#tombstone(ns, key, this.#now());
      this.metrics.increment('delete');
      this.#log(ns, key, 'delete', this.#now());
      this.searchIndex.remove(ns, key);
      this.events.emit('delete', { namespace: ns, key });
      return true;
    });
  }

  clear(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'clear', METHOD_OPTIONS.clear);
    const all = options.all === true;
    const ns = all ? null : this.#ns(options);
    const result = this.database.guard(() => (all
      ? this.database.statements.deleteAll.run()
      : this.database.statements.deleteNamespace.run(ns)));
    this.#invalidateNamespace(all ? undefined : ns);
    if (this.options.fts && this.searchIndex.available) {
      if (all) this.searchIndex.clear();
      else this.database.guard(() => this.database.db.prepare('DELETE FROM qeed_fts WHERE namespace = ?').run(ns));
    }
    this.#log(all ? '*' : ns, '*', 'clear', this.#now());
    this.metrics.increment('clear');
    this.metrics.increment('cleared', result.changes);
    this.events.emit('clear', { namespace: ns, all, count: result.changes });
    return result.changes;
  }

  ensure(key, defaultValue, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'ensure', METHOD_OPTIONS.ensure);
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    this.schema.check(key, defaultValue, ns);
    const ttl = validateTtl(options.ttl);
    const encoded = this.#encode(defaultValue, options);
    const metaText = this.#metaText(options.meta);
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      if (existing) return this.#value(existing);
      const expiresAt = ttl === null ? null : this.#now() + ttl;
      this.#persist(ns, key, encoded, expiresAt, metaText, null, defaultValue);
      return this.#decode(encoded.type, encoded.codec, encoded.payload);
    });
  }

  update(key, value, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'update', METHOD_OPTIONS.update);
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    this.schema.check(key, value, ns);
    const encoded = this.#encode(value, options);
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      if (!existing) return false;
      const expiresAt = options.ttl === undefined
        ? existing.expiresAt ?? null
        : this.#expiry(options.ttl);
      this.#persist(ns, key, encoded, expiresAt, existing.meta, existing, value);
      return true;
    });
  }

  merge(key, partial, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'merge', METHOD_OPTIONS.merge);
    validateKey(key);
    const ns = this.#ns(options);
    if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
      throw new InvalidValueError('merge requires a plain object');
    }
    this.#assertWritable();
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      const current = existing ? this.#value(existing) : {};
      if (existing && (current === null || typeof current !== 'object' || Array.isArray(current))) {
        throw new InvalidValueError('merge requires the existing value to be an object');
      }
      const merged = deepMerge(current, partial);
      this.schema.check(key, merged, ns);
      const encoded = this.#encode(merged, options);
      const expiresAt = options.ttl !== undefined
        ? this.#expiry(options.ttl)
        : existing
          ? existing.expiresAt ?? null
          : null;
      this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing, merged);
      return merged;
    });
  }

  #carry(row) {
    const write = { namespace: row.namespace };
    if (row.expires_at !== null && row.expires_at !== undefined) write.ttl = Math.max(1, row.expires_at - this.#now());
    if (row.meta !== null && row.meta !== undefined) write.meta = JSON.parse(row.meta);
    return write;
  }

  #writeFile(destination, body) {
    try {
      this.database.guard(() => fs.writeFileSync(destination, body, 'utf8'));
    } catch {
      throw new QeedError('The file could not be written', 'QEED_IO');
    }
  }

  #slide(ns, key, row) {
    const window = this.options.slidingTtl;
    if (!window || this.options.readonly) return row;
    const current = row.expires_at === undefined ? row.expiresAt : row.expires_at;
    if (current === null || current === undefined) return row;
    const now = this.#now();
    const next = now + window;
    if (next <= current) return row;
    this.database.guard(() => this.database.statements.slideExpiry.run(next, ns, key));
    this.#invalidate(ns, key);
    return row.expires_at === undefined ? { ...row, expiresAt: next } : { ...row, expires_at: next };
  }

  #liveRow(ns, key) {
    const row = this.database.statements.selectRow.get(ns, key);
    if (!row) return null;
    if (row.expires_at !== null && row.expires_at !== undefined && row.expires_at <= this.#now()) {
      if (!this.options.readonly) this.#expireRow(row.namespace, row.key);
      return null;
    }
    return row;
  }

  #tombstone(ns, key, at) {
    const statements = this.database.statements;
    if (!statements.tombstoneSet) return;
    this.database.guard(() => statements.tombstoneSet.run(ns, key, at));
  }

  #clearTombstone(ns, key) {
    const statements = this.database.statements;
    if (!statements.tombstoneClear) return;
    this.database.guard(() => statements.tombstoneClear.run(ns, key));
  }

  tombstones(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'tombstones', METHOD_OPTIONS.tombstones);
    const statements = this.database.statements;
    if (!statements.tombstoneList) return [];
    const rows = this.database.guard(() => statements.tombstoneList.all());
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    return rows
      .filter((row) => ns === null || row.namespace === ns)
      .map((row) => ({ namespace: row.namespace, key: this.#redactKey(row.key), deletedAt: row.deleted_at }));
  }

  #expiry(ttl) {
    const value = validateTtl(ttl);
    return value === null ? null : this.#now() + value;
  }

  #chargeWrite() {
    const budget = this.options.writeBudget;
    if (!budget) return;
    const now = this.#now();
    while (this.writeWindow.length > 0 && now - this.writeWindow[0] >= budget.perMs) this.writeWindow.shift();
    if (this.writeWindow.length >= budget.writes) {
      const resetAt = this.writeWindow[0] + budget.perMs;
      this.metrics.increment('write.refused');
      throw new QeedError(`Write budget of ${budget.writes} per ${budget.perMs} ms is spent; the next one is allowed at ${new Date(resetAt).toISOString()}`, 'QEED_WRITE', { reason: 'budget', writes: budget.writes, perMs: budget.perMs, resetAt });
    }
    this.writeWindow.push(now);
    this.metrics.increment('write.charged');
  }

  writeBudget() {
    this.#assertOpen();
    const budget = this.options.writeBudget;
    if (!budget) return null;
    const now = this.#now();
    while (this.writeWindow.length > 0 && now - this.writeWindow[0] >= budget.perMs) this.writeWindow.shift();
    return {
      writes: budget.writes,
      perMs: budget.perMs,
      used: this.writeWindow.length,
      remaining: Math.max(0, budget.writes - this.writeWindow.length),
      resetAt: this.writeWindow.length === 0 ? null : this.writeWindow[0] + budget.perMs
    };
  }

  #realPath(target) {
    let current = path.resolve(target);
    const missing = [];
    for (;;) {
      try {
        const real = fs.realpathSync(current);
        return missing.length === 0 ? real : path.join(real, ...missing.reverse());
      } catch (error) {
        const parent = path.dirname(current);
        if (parent === current) return path.resolve(target);
        missing.push(path.basename(current));
        current = parent;
      }
    }
  }

  #confine(destination) {
    const allowed = this.options.allowPaths;
    if (!Array.isArray(allowed) || allowed.length === 0) return destination;
    const target = this.#realPath(String(destination));
    for (const directory of allowed) {
      const root = this.#realPath(directory);
      const relative = path.relative(root, target);
      if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) return destination;
    }
    throw new QeedError(`"${destination}" is outside the directories this handle may write to`, 'QEED_WRITE', { reason: 'path', destination, allowPaths: [...allowed] });
  }

  #enforcePolicy(ns, key) {
    const allow = this.options.allowKeys;
    if (Array.isArray(allow) && allow.length > 0) {
      let matched = false;
      for (const pattern of allow) {
        if (matchGlob(pattern, key)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        throw new QeedError(`Key "${key}" is not in the allowlist`, 'QEED_WRITE', { reason: 'policy', namespace: ns, key, policy: 'allowKeys' });
      }
    }
    const policy = this.options.keyPolicy;
    if (typeof policy === 'function') {
      const verdict = policy(key, { namespace: ns });
      if (verdict !== true && verdict !== undefined && verdict !== null && verdict !== '') {
        const message = typeof verdict === 'string' ? verdict : 'Key refused by keyPolicy';
        throw new QeedError(message, 'QEED_WRITE', { reason: 'policy', namespace: ns, key, policy: 'keyPolicy' });
      }
    }
  }

  #persist(ns, key, encoded, expiresAt, metaText, existing, value, op = 'set') {
    this.#assertWritable();
    this.#enforcePolicy(ns, key);
    this.#chargeWrite();
    const now = this.#now();
    if (this.options.maxNamespaceBytes > 0) {
      const used = this.database.statements.bytesLiveNamespace.get(ns, now).bytes;
      const previous = existing && Buffer.isBuffer(existing.payload) ? existing.payload.length : 0;
      const incoming = Buffer.isBuffer(encoded.payload) ? encoded.payload.length : 0;
      if (used - previous + incoming > this.options.maxNamespaceBytes) {
        throw new QeedError(`Namespace "${ns}" would go past its ${this.options.maxNamespaceBytes} byte budget`, 'QEED_WRITE', { reason: 'budget', namespace: ns, budget: this.options.maxNamespaceBytes });
      }
    }
    const statements = this.database.statements;
    if (existing) this.#recordHistory(ns, key, existing, op, now);
    this.database.guard(() => {
      const args = [ns, key, encoded.payload, encoded.type];
      if (this.database.features.codec) args.push(encoded.codec);
      args.push(metaText, expiresAt, now, now);
      if (existing) {

        statements.upsertRow.run(...args);
      } else {
        statements.insertRow.run(...args);
      }
    });
    this.#invalidate(ns, key);
    this.#clearTombstone(ns, key);
    this.cache.set(ns, key, {
      type: encoded.type,
      payload: encoded.payload,
      codec: encoded.codec,
      meta: metaText,
      expiresAt,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now
    });
    this.metrics.increment('set');
    this.#log(ns, key, 'set', now);
    this.#index(ns, key, value, encoded.type, encoded.codec);
    this.events.emit('set', {
      namespace: ns,
      key,
      value,
      type: encoded.type,
      created: !existing,
      expiresAt
    });
    this.#evict(ns, key);
    return { key, namespace: ns, created: !existing, expiresAt, updatedAt: now };
  }

  #recordOpen() {
    const statements = this.database.statements;
    const now = this.#now();
    const read = (name) => {
      const row = statements.metaGet.get(`open.${name}`);
      return row === undefined || row === null ? null : row.value;
    };
    const finite = (name) => {
      const stored = read(name);
      if (stored === null) return null;
      const value = Number(stored);
      return Number.isFinite(value) ? value : null;
    };
    const previous = finite('count');
    const count = (previous === null ? 0 : previous) + 1;
    const first = finite('firstAt') === null ? now : finite('firstAt');
    try {
      this.database.guard(() => {
        statements.metaSet.run('open.count', String(count));
        statements.metaSet.run('open.firstAt', String(first));
        statements.metaSet.run('open.lastAt', String(now));
        statements.metaSet.run('open.lastPid', String(process.pid));
        statements.metaSet.run('open.lastVersion', Qeed.version);
        statements.metaSet.run('open.lastNode', process.version);
      });
    } catch {

    }
  }

  openRecord() {
    this.#assertOpen();
    const statements = this.database.statements;
    const read = (name) => {
      const row = statements.metaGet.get(`open.${name}`);
      return row === undefined || row === null ? null : row.value;
    };
    const number = (name) => {
      const stored = read(name);
      if (stored === null) return null;
      const value = Number(stored);
      return Number.isFinite(value) ? value : null;
    };
    const count = number('count');
    if (count === null || count === 0) return null;
    return {
      count,
      firstOpenedAt: number('firstAt'),
      lastOpenedAt: number('lastAt'),
      lastOpenedBy: {
        pid: number('lastPid'),
        version: read('lastVersion'),
        node: read('lastNode')
      }
    };
  }

  #slowQuery(entry) {
    const threshold = this.options.slowQueryMs;
    if (!threshold || entry.durationMs < threshold) return;
    const record = {
      sql: entry.sql,
      namespaces: entry.namespaces === null || entry.namespaces === undefined
        ? (entry.namespace ? [entry.namespace] : [])
        : entry.namespaces,
      rows: entry.rows,
      kind: entry.kind,
      durationMs: entry.durationMs,
      at: this.#now()
    };
    this.metrics.increment('slowQuery');
    this.slowLog.push(record);
    if (this.slowLog.length > SLOW_QUERY_KEEP) this.slowLog.shift();
    this.events.emit('slowQuery', record);
  }

  #traceId() {
    return this.traces.length === 0 ? null : this.traces[this.traces.length - 1];
  }

  withTrace(traceId, callback) {
    this.#assertOpen();
    if (typeof callback !== 'function') throw new ValidationError('withTrace needs a function');
    if (typeof traceId !== 'string' || traceId.length === 0 || traceId.length > 128) {
      throw new ValidationError('A trace id must be 1-128 characters');
    }
    this.traces.push(traceId);
    try {
      return callback(this);
    } finally {
      this.traces.pop();
    }
  }

  traceId() {
    return this.#traceId();
  }

  _span(hook, op, startedAt, durationMs, failure) {
    const record = {
      name: `qeed.${op}`,
      op,
      traceId: this.#traceId(),
      startedAt,
      endedAt: startedAt + durationMs,
      durationMs,
      error: failure === null || failure === undefined
        ? null
        : { code: typeof failure.code === 'string' ? failure.code : 'QEED_ERROR', message: failure.message === undefined ? String(failure) : failure.message }
    };
    try {
      hook(record);
    } catch (error) {
      this.metrics.increment('error.QEED_HOOK');
      this.events.emit('hookError', { hook: 'onSpan', message: error && error.message ? error.message : String(error) });
    }
  }

  _slowOp(op, durationMs) {
    const threshold = this.options.slowOpMs;
    if (!threshold || durationMs < threshold) return;
    const record = { op, durationMs, at: this.#now(), traceId: this.#traceId() };
    try {
      this.metrics.increment('slowOp');
      this.slowOpLog.push(record);
      if (this.slowOpLog.length > SLOW_QUERY_KEEP) this.slowOpLog.shift();
      this.events.emit('slowOp', record);
    } catch (error) {
      return;
    }
  }

  slowOps() {
    this.#assertOpen();
    return this.slowOpLog.map((record) => ({ ...record }));
  }

  clearSlowOps() {
    this.#assertOpen();
    const count = this.slowOpLog.length;
    this.slowOpLog = [];
    return count;
  }

  slowQueries() {
    this.#assertOpen();
    return this.slowLog.map((record) => ({ ...record, namespaces: [...record.namespaces] }));
  }

  clearSlowQueries() {
    this.#assertOpen();
    const count = this.slowLog.length;
    this.slowLog = [];
    return count;
  }

  topPrefixes(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'topPrefixes', METHOD_OPTIONS.topPrefixes);
    const ns = this.#ns(options);
    const limit = options.limit === undefined ? 10 : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    const depth = options.depth === undefined ? 1 : validateInteger(options.depth, 'depth', { min: 1, max: 16 });
    const delimiter = options.delimiter === undefined ? ':' : String(options.delimiter);
    if (delimiter.length !== 1) throw new ValidationError('delimiter must be one character');
    const rows = this.database.guard(() => this.database.statements.selectLiveSizes.all(this.#now(), ns));
    const groups = new Map();
    for (const row of rows) {
      const parts = row.key.split(delimiter);
      const prefix = parts.length > depth ? parts.slice(0, depth).join(delimiter) + delimiter : row.key;
      const bucket = groups.get(prefix);
      if (bucket === undefined) groups.set(prefix, { prefix: this.#redactKey(prefix), keys: 1, bytes: row.bytes || 0 });
      else {
        bucket.keys += 1;
        bucket.bytes += row.bytes || 0;
      }
    }
    return [...groups.values()]
      .sort((a, b) => b.keys - a.keys || b.bytes - a.bytes || a.prefix.localeCompare(b.prefix))
      .slice(0, limit);
  }

  hotKeys(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'hotKeys', METHOD_OPTIONS.hotKeys);
    const limit = options.limit === undefined ? 20 : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    return this.cache.hotKeys(limit).map((entry) => ({ ...entry, key: this.#redactKey(entry.key) }));
  }

  sizeHistogram(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'sizeHistogram', METHOD_OPTIONS.sizeHistogram);
    const ns = this.#ns(options);
    const edges = options.buckets === undefined
      ? [128, 1024, 10_240, 102_400, 1_048_576]
      : options.buckets;
    if (!Array.isArray(edges) || edges.length === 0) throw new ValidationError('buckets must be a non-empty array of byte sizes');
    const sorted = edges.map((edge) => validateInteger(edge, 'bucket', { min: 1, max: 1_073_741_824 })).sort((a, b) => a - b);
    const rows = this.database.guard(() => this.database.statements.selectLiveSizes.all(this.#now(), ns));
    const buckets = sorted.map((upTo) => ({ upTo, count: 0 }));
    const over = { upTo: null, count: 0 };
    let largest = 0;
    let total = 0;
    for (const row of rows) {
      const bytes = row.bytes || 0;
      total += bytes;
      if (bytes > largest) largest = bytes;
      const bucket = buckets.find((candidate) => bytes <= candidate.upTo);
      if (bucket === undefined) over.count += 1;
      else bucket.count += 1;
    }
    return { keys: rows.length, bytes: total, largest, buckets: [...buckets, over] };
  }

  listeners() {
    this.#assertOpen();
    return this.events.summary();
  }

  eventCounts() {
    this.#assertOpen();
    return this.events.countsByEvent();
  }

  closeOnExit(signals = ['SIGINT', 'SIGTERM']) {
    this.#assertOpen();
    if (!Array.isArray(signals) || signals.length === 0) {
      throw new ValidationError('closeOnExit needs a non-empty array of signal names');
    }
    const handlers = [];
    const closeQuietly = () => {
      try {
        if (this.database && this.database.db && this.database.db.open) this.close();
      } catch {

      }
    };
    for (const signal of signals) {
      const handler = () => {
        closeQuietly();
        process.removeListener(signal, handler);
        process.kill(process.pid, signal);
      };
      process.on(signal, handler);
      handlers.push([signal, handler]);
    }
    const onExit = () => closeQuietly();
    process.on('exit', onExit);
    const remove = () => {
      for (const [signal, handler] of handlers) process.removeListener(signal, handler);
      process.removeListener('exit', onExit);
    };
    this.shutdownHandlers.push(remove);
    return remove;
  }

  record(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'record', METHOD_OPTIONS.record);
    const max = options.max === undefined ? 500 : validateInteger(options.max, 'max', { min: 1, max: 100_000 });
    let types = null;
    if (options.types !== undefined) {
      if (!Array.isArray(options.types) || options.types.length === 0) throw new ValidationError('record types must be a non-empty array of event names');
      types = new Set(options.types.map((name) => {
        if (typeof name !== 'string' || name === '') throw new ValidationError('record types must be non-empty strings');
        return name;
      }));
    }
    const entries = [];
    const counts = Object.create(null);
    const startedAt = this.#now();
    const stopTap = this.events.tap((type, payload) => {
      if (types !== null && !types.has(type)) return;
      counts[type] = (counts[type] ?? 0) + 1;
      entries.push({ type, at: this.#now(), payload });
      if (entries.length > max) entries.shift();
    });
    return {
      startedAt,
      entries: () => entries.slice(),
      counts: () => ({ ...counts }),
      clear: () => {
        entries.length = 0;
        for (const name of Object.keys(counts)) delete counts[name];
      },
      stop: () => {
        stopTap();
      }
    };
  }

  prepareQuery(build) {
    this.#assertOpen();
    if (typeof build !== 'function') throw new ValidationError('prepareQuery needs a function that builds a query');
    const handle = this;
    const run = (params = {}) => {
      const builder = build(handle.query(), params);
      if (!builder || typeof builder.get !== 'function' || typeof builder.toSQL !== 'function') {
        throw new QueryError('prepareQuery must return a query builder');
      }
      return builder;
    };
    return {
      all: (params) => run(params).get(),
      get: (params) => run(params).get(),
      first: (params) => run(params).first(),
      count: (params) => run(params).count(),
      sql: (params) => run(params).toSQL()
    };
  }

  preparedStatements() {
    this.#assertOpen();
    return this.database.prepared.size;
  }

  fileBudget() {
    this.#assertOpen();
    const space = this.database.space();
    const limit = Number(this.options.maxFileBytes);
    if (!(limit > 0)) return null;
    const maxPages = this.database.maxPages > 0 ? this.database.maxPages : Math.floor(limit / space.pageSize);
    const bytes = space.pages * space.pageSize;
    return {
      limit,
      bytes,
      remaining: Math.max(0, maxPages * space.pageSize - bytes),
      pages: space.pages,
      maxPages
    };
  }

  inspect(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'inspect', METHOD_OPTIONS.inspect);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return undefined;
    const expiresAt = row.expires_at === null ? null : row.expires_at;
    return {
      key: this.#redactKey(key),
      namespace: ns,
      type: row.type,
      value: this.#decode(row.type, row.codec, row.value),
      meta: this.#parseMeta(row.meta),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt,
      ttl: expiresAt === null ? null : Math.max(0, expiresAt - this.#now())
    };
  }

  #parseMeta(raw) {
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }

  forEach(callback, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'forEach', METHOD_OPTIONS.forEach);
    if (typeof callback !== 'function') throw new ValidationError('forEach needs a function');
    let seen = 0;
    for (const [key, value] of this.entries(options)) {
      callback(value, key);
      seen += 1;
    }
    return seen;
  }

  rename(key, newKey, options = {}) {
    options = optionsObject(options, 'rename', METHOD_OPTIONS.rename);
    return this.#transfer(key, newKey, options, true);
  }

  copy(key, newKey, options = {}) {
    options = optionsObject(options, 'copy', METHOD_OPTIONS.copy);
    return this.#transfer(key, newKey, options, false);
  }

  #transfer(key, newKey, options, removeSource) {
    this.#assertOpen();
    this.#assertWritable();
    validateKey(key);
    validateKey(newKey);
    const from = this.#ns(options);
    const to = options.to === undefined ? from : validateNamespace(options.to);
    if (removeSource && from === to && key === newKey) return false;
    return this.transaction(() => {
      const row = this.#liveRow(from, key);
      if (!row) return false;
      if (options.overwrite !== true && this.has(newKey, { namespace: to })) {
        throw new QeedError('The destination key already exists', 'QEED_EXISTS', { key: newKey, namespace: to });
      }
      const value = this.#decode(row.type, row.codec, row.value);
      const write = { namespace: to };
      if (row.expires_at !== null) write.ttl = Math.max(1, row.expires_at - this.#now());
      if (row.meta !== null && row.meta !== undefined) write.meta = JSON.parse(row.meta);
      this.set(newKey, value, write);
      if (removeSource) this.delete(key, { namespace: from });
      return true;
    });
  }

  move(key, namespace, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'move', METHOD_OPTIONS.move);
    const to = validateNamespace(namespace);
    return this.#transfer(key, key, { ...options, to }, true);
  }

  touch(key, ttl, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'touch', METHOD_OPTIONS.touch);
    validateKey(key);
    if (!Number.isInteger(ttl) || ttl < 1) throw new ValidationError('touch needs a positive integer ttl');
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return false;
    const value = this.#decode(row.type, row.codec, row.value);
    const write = { namespace: ns, ttl };
    if (row.meta !== null && row.meta !== undefined) write.meta = JSON.parse(row.meta);
    this.set(key, value, write);
    return true;
  }

  expire(key, ttl, options = {}) {
    options = optionsObject(options, 'expire', METHOD_OPTIONS.expire);
    return this.touch(key, ttl, options);
  }

  persist(key, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'persist', METHOD_OPTIONS.persist);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return false;
    if (row.expires_at === null) return true;
    const value = this.#decode(row.type, row.codec, row.value);
    const write = { namespace: ns, ttl: null };
    if (row.meta !== null && row.meta !== undefined) write.meta = JSON.parse(row.meta);
    this.set(key, value, write);
    return true;
  }

  deleteMany(keys, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'deleteMany', METHOD_OPTIONS.deleteMany);
    if (!Array.isArray(keys)) throw new ValidationError('deleteMany needs an array of keys');
    const ns = this.#ns(options);
    return this.transaction(() => {
      let removed = 0;
      for (const key of keys) if (this.delete(key, { namespace: ns })) removed += 1;
      return removed;
    });
  }

  deletePrefix(prefix, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'deletePrefix', METHOD_OPTIONS.deletePrefix);
    if (typeof prefix !== 'string' || prefix === '') throw new ValidationError('deletePrefix needs a non-empty prefix');
    const ns = this.#ns(options);
    return this.transaction(() => {
      const keys = this._rawKeys({ namespace: ns, prefix });
      let removed = 0;
      for (const key of keys) if (this.delete(key, { namespace: ns })) removed += 1;
      return removed;
    });
  }

  setPath(key, path, value, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'setPath', METHOD_OPTIONS.setPath);
    validateKey(key);
    if (typeof path !== 'string' || path === '') throw new ValidationError('setPath needs a non-empty path');
    const parts = path.split('.').filter((part) => part !== '');
    if (parts.length === 0) throw new ValidationError('setPath needs a non-empty path');
    for (const part of parts) {
      if (FORBIDDEN_KEYS.has(part)) {
        throw new ValidationError(`setPath does not accept "${part}" as a path segment`);
      }
    }
    const ns = this.#ns(options);
    const current = this.get(key, { namespace: ns });
    const root = current === undefined || current === null || typeof current !== 'object' || Array.isArray(current) ? {} : { ...current };
    let cursor = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index];
      const next = cursor[part];
      if (next === undefined || next === null || typeof next !== 'object' || Array.isArray(next)) cursor[part] = {};
      else cursor[part] = { ...next };
      cursor = cursor[part];
    }
    cursor[parts[parts.length - 1]] = value;
    const write = { namespace: ns };
    if (options.ttl !== undefined) write.ttl = options.ttl;
    this.set(key, root, write);
    return root;
  }

  swap(keyA, keyB, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'swap', METHOD_OPTIONS.swap);
    validateKey(keyA);
    validateKey(keyB);
    const ns = this.#ns(options);
    return this.transaction(() => {
      const rowA = this.#liveRow(ns, keyA);
      const rowB = this.#liveRow(ns, keyB);
      const first = rowA ? this.#decode(rowA.type, rowA.codec, rowA.value) : undefined;
      const second = rowB ? this.#decode(rowB.type, rowB.codec, rowB.value) : undefined;
      if (first === undefined && second === undefined) return false;
      if (first === undefined) {
        this.delete(keyB, { namespace: ns });
        this.set(keyA, second, this.#carry(rowB));
        return true;
      }
      if (second === undefined) {
        this.delete(keyA, { namespace: ns });
        this.set(keyB, first, this.#carry(rowA));
        return true;
      }
      this.set(keyA, second, this.#carry(rowB));
      this.set(keyB, first, this.#carry(rowA));
      return true;
    });
  }

  inc(key, amount = 1, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'inc', METHOD_OPTIONS.inc);
    validateKey(key);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new InvalidValueError('inc amount must be a finite number');
    }
    const ns = this.#ns(options);
    this.#assertWritable();
    const ttl = options.ttl === undefined ? undefined : validateTtl(options.ttl);
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      const current = existing ? this.#value(existing) : 0;
      if (typeof current !== 'number' || !Number.isFinite(current)) {
        throw new InvalidValueError('inc requires the existing value to be a number');
      }
      const lower = options.min === undefined ? null : Number(options.min);
      const upper = options.max === undefined ? null : Number(options.max);
      if (lower !== null && !Number.isFinite(lower)) throw new InvalidValueError('inc min must be a finite number');
      if (upper !== null && !Number.isFinite(upper)) throw new InvalidValueError('inc max must be a finite number');
      if (lower !== null && upper !== null && lower > upper) throw new InvalidValueError('inc min must not be greater than max');
      let next = current + amount;
      if (lower !== null && next < lower) next = lower;
      if (upper !== null && next > upper) next = upper;
      if (!Number.isFinite(next)) throw new InvalidValueError('inc result is not a finite number');
      if (Number.isInteger(next) && !Number.isSafeInteger(next)) {
        throw new InvalidValueError('inc result is outside the safe integer range');
      }
      this.schema.check(key, next, ns);
      const encoded = this.#encode(next, options);
      const expiresAt = ttl !== undefined
        ? (ttl === null ? null : this.#now() + ttl)
        : existing
          ? existing.expiresAt
          : null;
      this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing, next);
      return next;
    });
  }

  dec(key, amount = 1, options = {}) {
    options = optionsObject(options, 'dec', METHOD_OPTIONS.dec);
    return this.inc(key, -amount, options);
  }

  push(key, values, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'push', METHOD_OPTIONS.push);
    validateKey(key);
    const ns = this.#ns(options);
    this.#assertWritable();
    const ttl = options.ttl === undefined ? undefined : validateTtl(options.ttl);
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      const current = existing ? this.#value(existing) : [];
      if (!Array.isArray(current)) throw new InvalidValueError('push requires the existing value to be an array');
      const additions = Array.isArray(values) ? values : [values];
      const next = current.concat(sanitize(additions));
      this.schema.check(key, next, ns);
      const encoded = this.#encode(next, options);
      const expiresAt = ttl !== undefined
        ? (ttl === null ? null : this.#now() + ttl)
        : existing
          ? existing.expiresAt
          : null;
      this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing, next);
      return next.length;
    });
  }

  pull(key, target, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'pull', METHOD_OPTIONS.pull);
    validateKey(key);
    const ns = this.#ns(options);
    this.#assertWritable();
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      if (!existing) return 0;
      const current = this.#value(existing);
      if (!Array.isArray(current)) throw new InvalidValueError('pull requires the existing value to be an array');
      const matches = typeof target === 'function'
        ? (item) => target(item) === true
        : (item) => deepEqual(item, target);
      const next = current.filter((item) => !matches(item));
      if (next.length === current.length) return current.length;
      this.schema.check(key, next, ns);
      const encoded = this.#encode(next, options);
      this.#persist(ns, key, encoded, existing.expiresAt, existing.meta, existing, next);
      return next.length;
    });
  }

  #scan(ns, options) {
    this.#checkFreshness();
    const limit = options.limit === undefined ? -1 : validateInteger(options.limit, 'limit', { min: 1 });
    const offset = options.offset === undefined ? 0 : validateInteger(options.offset, 'offset', { min: 0 });
    const prefix = options.prefix === undefined ? null : validatePattern(options.prefix);
    const match = options.match === undefined ? null : validatePattern(options.match);
    if (prefix !== null && match !== null) throw new ValidationError('Use prefix or match, not both');
    const pattern = match !== null ? match : (prefix === null ? null : `${escapeGlob(prefix)}*`);
    const reverse = options.reverse === true;
    const now = this.#now();
    const statements = this.database.statements;
    if (pattern === null) {
      const statement = reverse ? statements.selectLiveAllDesc : statements.selectLiveAll;
      return this.database.guard(() => statement.all(ns, now, limit, offset));
    }
    const statement = reverse ? statements.selectLiveDesc : statements.selectLive;
    return this.database.guard(() => statement.all(ns, now, pattern, limit, offset));
  }

  find(spec, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'find', METHOD_OPTIONS.find);
    const builder = this.query();
    if (spec !== undefined && spec !== null && !(typeof spec === 'object' && Object.keys(spec).length === 0)) builder.filter(spec);
    if (options.namespace !== undefined) builder.namespaces([this.#ns(options)]);
    if (options.limit !== undefined) builder.limit(options.limit);
    if (options.offset !== undefined) builder.offset(options.offset);
    if (options.sort !== undefined) {
      for (const [field, direction] of Object.entries(options.sort)) builder.sort(field, direction);
    }
    return builder.get();
  }

  count(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'count', METHOD_OPTIONS.count);
    const ns = this.#ns(options);
    const prefix = options.prefix === undefined ? null : validatePattern(options.prefix);
    const match = options.match === undefined ? null : validatePattern(options.match);
    if (prefix !== null && match !== null) throw new ValidationError('Use prefix or match, not both');
    const pattern = match !== null ? match : (prefix === null ? null : `${escapeGlob(prefix)}*`);
    const now = this.#now();
    const statements = this.database.statements;
    if (pattern === null) {
      return this.database.guard(() => statements.countLive.get(ns, now).count);
    }
    return this.database.guard(() => statements.countLivePattern.get(ns, now, pattern).count);
  }

  page(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'page', METHOD_OPTIONS.page);
    const size = options.limit === undefined ? 100 : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    const ns = this.#ns(options);
    const query = { namespace: ns, limit: size + 1 };
    if (options.prefix !== undefined) query.prefix = options.prefix;
    if (options.match !== undefined) query.match = options.match;
    if (options.reverse === true) query.reverse = true;
    let rows;
    if (options.after !== undefined) {
      if (typeof options.after !== 'string' || options.after === '') throw new ValidationError('page needs a key to start after');
      const statements = this.database.statements;
      const pattern = query.match !== undefined
        ? validatePattern(query.match)
        : query.prefix !== undefined
          ? `${escapeGlob(validatePattern(query.prefix))}*`
          : null;
      const reverse = options.reverse === true;
      const statement = pattern === null
        ? (reverse ? statements.selectAfterDesc : statements.selectAfter)
        : (reverse ? statements.selectAfterMatchDesc : statements.selectAfterMatch);
      rows = pattern === null
        ? this.database.guard(() => statement.all(ns, this.#now(), options.after, size + 1))
        : this.database.guard(() => statement.all(ns, this.#now(), pattern, options.after, size + 1));
    } else {
      rows = this.#scan(ns, query);
    }
    const hasMore = rows.length > size;
    const kept = hasMore ? rows.slice(0, size) : rows;
    return {
      entries: kept.map((row) => [this.#redactKey(row.key), this.#decode(row.type, row.codec, row.value)]),
      cursor: kept.length === 0 ? null : this.#redactKey(kept[kept.length - 1].key),
      hasMore
    };
  }

  stat(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'stat', METHOD_OPTIONS.stat);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return undefined;
    const expiresAt = row.expires_at === null || row.expires_at === undefined ? null : row.expires_at;
    if (expiresAt !== null && expiresAt <= this.#now()) return undefined;
    const bytes = row.value === null || row.value === undefined ? 0 : Buffer.byteLength(row.value);
    return {
      key: this.#redactKey(key),
      namespace: ns,
      type: row.type,
      bytes,
      metaBytes: row.meta === null || row.meta === undefined ? 0 : Buffer.byteLength(row.meta),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt,
      ttl: expiresAt === null ? null : Math.max(0, expiresAt - this.#now())
    };
  }

  getMeta(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'getMeta', METHOD_OPTIONS.getMeta);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return undefined;
    if (row.meta === null || row.meta === undefined) return null;
    try {
      return JSON.parse(row.meta);
    } catch {
      throw new InvalidValueError('Stored meta is not valid JSON');
    }
  }

  setMeta(key, meta, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'setMeta', METHOD_OPTIONS.setMeta);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#liveRow(ns, key);
    if (!row) return false;
    const write = { namespace: ns, meta };
    if (row.expires_at !== null && row.expires_at !== undefined) write.ttl = Math.max(1, row.expires_at - this.#now());
    this.set(key, this.#decode(row.type, row.codec, row.value), write);
    return true;
  }

  keys(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'keys', METHOD_OPTIONS.keys);
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => this.#redactKey(row.key));
  }

  _rawKeys(scope = {}) {
    const ns = scope.namespace === undefined ? this.namespace : scope.namespace;
    return this.#scan(ns, scope).map((row) => row.key);
  }

  _rawEntries(scope = {}) {
    const ns = scope.namespace === undefined ? this.namespace : scope.namespace;
    return this.#scan(ns, scope).map((row) => [row.key, this.#decode(row.type, row.codec, row.value)]);
  }

  values(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'values', METHOD_OPTIONS.values);
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => this.#decode(row.type, row.codec, row.value));
  }

  entries(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'entries', METHOD_OPTIONS.entries);
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => [this.#redactKey(row.key), this.#decode(row.type, row.codec, row.value)]);
  }

  random(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'random', METHOD_OPTIONS.random);
    const ns = this.#ns(options);
    const row = this.database.guard(() => this.database.statements.randomRow.get(ns, this.#now()));
    if (!row) return undefined;
    return { key: this.#redactKey(row.key), value: this.#decode(row.type, row.codec, row.value) };
  }

  collection(name, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'collection', METHOD_OPTIONS.collection);
    const namespace = validateNamespace(name);
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new ValidationError('A collection takes an options object');
    }
    let check = null;
    if (options.validate !== undefined) {
      if (typeof options.validate !== 'function') throw new ValidationError('collection validate must be a function');
      check = options.validate;
    } else if (options.shape !== undefined) {
      const validator = Qeed.shape(options.shape);
      check = (value) => {
        const problem = validator(value);
        if (problem !== null && problem !== undefined) {
          throw new ValidationError(`Value does not match the collection shape: ${problem}`);
        }
      };
    }
    const guard = (value) => {
      if (check !== null) check(value);
      return value;
    };
    const scope = { namespace };
    const store = this;
    return {
      namespace,
      get(key) {
        return store.get(key, scope);
      },
      set(key, value) {
        guard(value);
        store.set(key, value, scope);
        return value;
      },
      has(key) {
        return store.get(key, scope) !== undefined;
      },
      delete(key) {
        return store.delete(key, scope);
      },
      keys(options2 = {}) {
        const { namespace: ignoredNamespace, ...rest } = options2 === null ? {} : options2;
        return store.keys({ ...scope, ...rest });
      },
      all(options2 = {}) {
        const { namespace: ignoredNamespace, ...rest } = options2 === null ? {} : options2;
        return store.entries({ ...scope, ...rest }).map(([key, value]) => ({ key, value }));
      },
      count() {
        return store.count(scope);
      }
    };
  }

  flushMetrics(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'flushMetrics', METHOD_OPTIONS.flushMetrics);
    const namespace = options.namespace === undefined ? 'metrics' : validateNamespace(options.namespace);
    const snapshot = { at: this.#now(), metrics: this.metrics.snapshot() };
    this.set('snapshot', snapshot, { namespace });
    return snapshot;
  }

  storedMetrics(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'storedMetrics', METHOD_OPTIONS.storedMetrics);
    const namespace = options.namespace === undefined ? 'metrics' : validateNamespace(options.namespace);
    const found = this.get('snapshot', { namespace });
    return found === undefined ? null : found;
  }

  mmap() {
    this.#assertOpen();
    return this.database.mmap();
  }

  containerLimits() {
    this.#assertOpen();
    return { ...this.options.containerLimits };
  }

  stats(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'stats', METHOD_OPTIONS.stats);
    return this.database.guard(() => this.#statsBody(options));
  }

  #queryKey(name) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(name)) {
      throw new ValidationError('Query name must be 1-64 characters of letters, digits, dot, colon, underscore or hyphen');
    }
    return `query.${name}`;
  }

  #refKey(ns, key) {
    return `refs.${ns}\u0000${key}`;
  }

  #refGroups(stored) {
    if (Array.isArray(stored.groups)) return stored.groups;
    if (Array.isArray(stored.targets)) return [{ type: stored.type === undefined ? null : stored.type, targets: stored.targets }];
    return [];
  }

  setReferences(key, targets, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'setReferences', METHOD_OPTIONS.setReferences);
    validateKey(key);
    const ns = this.#ns(options);
    if (!Array.isArray(targets)) throw new ValidationError('references must be an array of keys');
    const clean = [];
    for (const target of targets) {
      if (typeof target !== 'string' || target.length === 0) throw new ValidationError('a reference must be a non-empty key');
      validateKey(target);
      if (!clean.includes(target)) clean.push(target);
    }
    if (clean.includes(key)) throw new ValidationError('a key cannot reference itself');
    const type = options.type === undefined || options.type === null ? null : validateReferenceType(options.type);
    const row = this.database.statements.metaGet.get(this.#refKey(ns, key));
    const previous = row === undefined || row === null ? [] : this.#refGroups(JSON.parse(row.value));
    const groups = previous.filter((group) => group.type !== type);
    if (clean.length > 0) groups.push({ type, targets: clean });
    if (groups.length === 0) {
      this.database.statements.metaDelete.run(this.#refKey(ns, key));
      return { key, namespace: ns, type, references: [] };
    }
    const stored = { key, namespace: ns, groups, at: this.#now() };
    this.database.statements.metaSet.run(this.#refKey(ns, key), JSON.stringify(stored));
    return { key, namespace: ns, type, references: [...clean] };
  }

  references(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'references', METHOD_OPTIONS.references);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.database.statements.metaGet.get(this.#refKey(ns, key));
    if (row === undefined || row === null) return [];
    const groups = this.#refGroups(JSON.parse(row.value));
    const found = [];
    for (const group of groups) {
      if (options.type !== undefined && options.type !== null && group.type !== options.type) continue;
      for (const target of group.targets) if (!found.includes(target)) found.push(target);
    }
    return found;
  }

  referencedBy(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'referencedBy', METHOD_OPTIONS.referencedBy);
    validateKey(key);
    const ns = this.#ns(options);
    const rows = this.database.guard(() => this.database.statements.metaPrefix.all('refs.'));
    const found = [];
    for (const row of rows) {
      let parsed;
      try {
        parsed = JSON.parse(row.value);
      } catch (error) {
        continue;
      }
      if (parsed.namespace !== ns) continue;
      const groups = this.#refGroups(parsed);
      const hit = groups.some((group) => {
        if (options.type !== undefined && options.type !== null && group.type !== options.type) return false;
        return group.targets.includes(key);
      });
      if (hit) found.push(parsed.key);
    }
    return found.sort();
  }

  unresolvedReferences(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'unresolvedReferences', METHOD_OPTIONS.unresolvedReferences);
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const rows = this.database.guard(() => this.database.statements.metaPrefix.all('refs.'));
    const dangling = [];
    for (const row of rows) {
      let parsed;
      try {
        parsed = JSON.parse(row.value);
      } catch (error) {
        continue;
      }
      if (ns !== null && parsed.namespace !== ns) continue;
      for (const group of this.#refGroups(parsed)) {
        for (const target of group.targets) {
          if (this.#row(parsed.namespace, target) !== null) continue;
          dangling.push({ key: parsed.key, namespace: parsed.namespace, missing: target });
        }
      }
    }
    return dangling;
  }

  related(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'related', METHOD_OPTIONS.related);
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.database.statements.metaGet.get(this.#refKey(ns, key));
    if (row === undefined || row === null) return [];
    const groups = this.#refGroups(JSON.parse(row.value));
    const items = [];
    for (const group of groups) {
      if (options.type !== undefined && options.type !== null && group.type !== options.type) continue;
      for (const target of group.targets) {
        const found = this.#row(ns, target);
        items.push({
          key: target,
          type: group.type,
          value: found === null ? null : this.get(target, { namespace: ns }),
          missing: found === null
        });
      }
    }
    return items;
  }

  derive(target, sources, compute, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'derive', METHOD_OPTIONS.derive);
    validateKey(target);
    const ns = this.#ns(options);
    if (!Array.isArray(sources) || sources.length === 0) throw new ValidationError('derive needs at least one source key');
    for (const source of sources) {
      if (typeof source !== 'string' || source.length === 0) throw new ValidationError('a source must be a non-empty key');
      validateKey(source);
    }
    if (sources.includes(target)) throw new ValidationError('a derived key cannot use itself as a source');
    if (typeof compute !== 'function') throw new ValidationError('compute must be a function');
    if (this.#row(ns, target) !== null) throw new ValidationError('a key already exists at the derived name');
    const existing = this.database.statements.metaGet.get(this.#derivedKey(ns, target));
    if (existing !== undefined && existing !== null) throw new ValidationError('a derived key is already registered at that name');
    const values = sources.map((source) => {
      const value = this.get(source, { namespace: ns });
      return value === undefined ? null : value;
    });
    const value = this.#computeDerived(compute, values, sources, ns);
    const registration = { target, namespace: ns, sources: [...sources], at: this.#now(), fingerprint: this.#sourceFingerprint(ns, sources), value: value === undefined ? null : value, refreshedAt: this.#now() };
    this.database.statements.metaSet.run(this.#derivedKey(ns, target), JSON.stringify(registration));
    return registration.value;
  }

  #computeDerived(compute, values, sources, ns) {
    const value = compute(values, { sources: [...sources], namespace: ns });
    if (value !== null && typeof value === 'object' && typeof value.then === 'function') {
      throw new ValidationError('compute must be synchronous; a promise would be cached before it resolved');
    }
    return value;
  }

  derived(target, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'derived', METHOD_OPTIONS.derived);
    validateKey(target);
    const ns = this.#ns(options);
    const row = this.database.statements.metaGet.get(this.#derivedKey(ns, target));
    if (row === undefined || row === null) throw new ValidationError(`no derived key: ${target}`);
    if (this.#row(ns, target) !== null) throw new ValidationError('a key now exists at the derived name, so the derived value is ambiguous');
    const registration = JSON.parse(row.value);
    if (registration.fingerprint === this.#sourceFingerprint(ns, registration.sources)) return registration.value;
    if (typeof options.compute !== 'function') {
      throw new ValidationError(
        `derived('${target}') is out of date and needs the compute function passed to it, because the library stores the value but not the function`
      );
    }
    return this.refreshDerived(target, { namespace: ns, compute: options.compute });
  }

  refreshDerived(target, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'refreshDerived', METHOD_OPTIONS.refreshDerived);
    validateKey(target);
    const ns = this.#ns(options);
    const row = this.database.statements.metaGet.get(this.#derivedKey(ns, target));
    if (row === undefined || row === null) throw new ValidationError(`no derived key: ${target}`);
    const registration = JSON.parse(row.value);
    const compute = options.compute;
    if (typeof compute !== 'function') throw new ValidationError('refreshDerived needs the compute function again');
    const values = registration.sources.map((source) => {
      const value = this.get(source, { namespace: ns });
      return value === undefined ? null : value;
    });
    const value = this.#computeDerived(compute, values, registration.sources, ns);
    const next = { ...registration, fingerprint: this.#sourceFingerprint(ns, registration.sources), value: value === undefined ? null : value, refreshedAt: this.#now() };
    this.database.statements.metaSet.run(this.#derivedKey(ns, target), JSON.stringify(next));
    return next.value;
  }

  derivedKeys(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'derivedKeys', METHOD_OPTIONS.derivedKeys);
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const rows = this.database.guard(() => this.database.statements.metaPrefix.all('derived.'));
    const found = [];
    for (const row of rows) {
      let parsed;
      try {
        parsed = JSON.parse(row.value);
      } catch (error) {
        continue;
      }
      if (ns !== null && parsed.namespace !== ns) continue;
      found.push(parsed.target);
    }
    return found.sort();
  }

  removeDerived(target, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'removeDerived', METHOD_OPTIONS.removeDerived);
    validateKey(target);
    const ns = this.#ns(options);
    const result = this.database.statements.metaDelete.run(this.#derivedKey(ns, target));
    return result.changes > 0;
  }

  #derivedKey(ns, target) {
    return `derived.${ns}\u0000${target}`;
  }

  #sourceFingerprint(ns, sources) {
    const parts = [];
    for (const source of sources) {
      const found = this.#row(ns, source);
      if (found === null) {
        parts.push(`${source}:missing`);
        continue;
      }
      const value = this.get(source, { namespace: ns });
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value === undefined ? null : value));
      parts.push(`${source}:${crypto.createHash('sha1').update(bytes).digest('hex')}`);
    }
    return parts.join('|');
  }

  saveQuery(name, spec) {
    this.#assertOpen();
    this.#assertWritable();
    const key = this.#queryKey(name);
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new ValidationError('A saved query needs an object spec');
    }
    const allowed = ['filter', 'sort', 'limit', 'offset', 'pluck', 'select', 'namespaces'];
    for (const field of Object.keys(spec)) {
      if (!allowed.includes(field)) throw new ValidationError(`A saved query cannot hold "${field}"`);
    }
    const stored = { name, spec, savedAt: this.#now() };
    this.database.statements.metaSet.run(key, JSON.stringify(stored));
    return { name, spec: { ...spec }, savedAt: stored.savedAt };
  }

  savedQuery(name) {
    this.#assertOpen();
    const row = this.database.statements.metaGet.get(this.#queryKey(name));
    if (row === undefined || row === null) return null;
    const parsed = JSON.parse(row.value);
    return { name: parsed.name, spec: { ...parsed.spec }, savedAt: parsed.savedAt };
  }

  savedQueries() {
    this.#assertOpen();
    const rows = this.database.guard(() => this.database.statements.metaPrefix.all('query.'));
    return rows
      .map((row) => JSON.parse(row.value))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((entry) => ({ name: entry.name, spec: { ...entry.spec }, savedAt: entry.savedAt }));
  }

  deleteQuery(name) {
    this.#assertOpen();
    this.#assertWritable();
    const key = this.#queryKey(name);
    const row = this.database.statements.metaGet.get(key);
    if (row === undefined || row === null) return false;
    this.database.statements.metaDelete.run(key);
    return true;
  }

  runSavedQuery(name) {
    this.#assertOpen();
    const saved = this.savedQuery(name);
    if (saved === null) throw new QeedError(`No saved query named "${name}"`, 'QEED_QUERY', { reason: 'unknown-query', name });
    const builder = this.query();
    if (Array.isArray(saved.spec.namespaces)) builder.namespaces(saved.spec.namespaces);
    if (saved.spec.filter !== undefined) builder.filter(saved.spec.filter);
    if (saved.spec.sort !== undefined) {
      if (typeof saved.spec.sort === 'string') builder.sort(saved.spec.sort);
      else builder.sort(saved.spec.sort.field, saved.spec.sort.direction === undefined ? 'asc' : saved.spec.sort.direction);
    }
    if (saved.spec.limit !== undefined) builder.limit(saved.spec.limit);
    if (saved.spec.offset !== undefined) builder.offset(saved.spec.offset);
    if (saved.spec.pluck !== undefined) builder.pluck(saved.spec.pluck);
    if (Array.isArray(saved.spec.select)) builder.select(...saved.spec.select);
    return builder.get();
  }

  statementCache() {
    this.#assertOpen();
    return this.database.statementCache();
  }

  adaptCache(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'adaptCache', METHOD_OPTIONS.adaptCache);
    const target = options.targetHitRate === undefined ? 0.8 : Number(options.targetHitRate);
    if (!Number.isFinite(target) || target <= 0 || target > 1) throw new ValidationError('targetHitRate must be a number above 0 and at most 1');
    const ceiling = options.maxEntries === undefined ? 100_000 : validateInteger(options.maxEntries, 'maxEntries', { min: 1, max: 1_000_000 });
    const floor = options.minEntries === undefined
      ? Math.min(16, ceiling)
      : validateInteger(options.minEntries, 'minEntries', { min: 1, max: 1_000_000 });
    if (floor > ceiling) throw new ValidationError('minEntries must not be greater than maxEntries');
    const before = this.cache.stats();
    const from = before.maxEntries;
    let to = from;
    let reason = 'inside the target';
    if (before.hits + before.misses === 0) {
      reason = 'no reads to judge by';
    } else if (before.hitRate < target && before.entries >= from) {
      to = Math.min(ceiling, Math.max(floor, from * 2));
      reason = 'hit rate under target and the cache is full';
    } else if (before.hitRate >= target && before.entries <= Math.floor(from / 4) && from > floor) {
      to = Math.max(floor, Math.floor(from / 2));
      reason = 'hit rate over target and the cache is mostly empty';
    }
    if (to !== from) this.cache.resize(to);
    return { from, to, hitRate: before.hitRate, entries: before.entries, targetHitRate: target, changed: to !== from, reason };
  }

  warmCache(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'warmCache', METHOD_OPTIONS.warmCache);
    const limit = options.limit === undefined ? 1000 : validateInteger(options.limit, 'limit', { min: 1, max: 100_000 });
    const ns = options.namespace === undefined ? this.namespace : validateNamespace(options.namespace);
    const prefix = options.prefix === undefined ? null : String(options.prefix);
    const keys = this._rawKeys({ namespace: ns, limit, ...(prefix === null ? {} : { prefix }) });
    let warmed = 0;
    let skipped = 0;
    for (const key of keys) {
      if (this.#row(ns, key) === null) skipped += 1;
      else warmed += 1;
    }
    return { warmed, skipped, keys: keys.length };
  }

  sampleStats(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'sampleStats', METHOD_OPTIONS.sampleStats);
    const stats = this.database.guard(() => this.#statsBody(options));
    const sample = {
      at: this.#now(),
      namespace: stats.namespace,
      keys: stats.keys,
      bytes: stats.bytes,
      expired: stats.expired,
      freePages: stats.space.freePages,
      fragmentation: stats.space.fragmentation,
      cacheEntries: stats.cache.entries,
      hitRate: stats.cache.hitRate
    };
    this.statsSamples.push(sample);
    if (this.statsSamples.length > STATS_HISTORY_KEEP) this.statsSamples.shift();
    return { ...sample };
  }

  statsHistory(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'statsHistory', METHOD_OPTIONS.statsHistory);
    const limit = options.limit === undefined
      ? this.statsSamples.length
      : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    return this.statsSamples.slice(-limit).map((sample) => ({ ...sample }));
  }

  growthProjection(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'growthProjection', METHOD_OPTIONS.growthProjection);
    const horizonMs = options.horizonMs === undefined
      ? 7 * 24 * 60 * 60 * 1000
      : validateInteger(options.horizonMs, 'horizonMs', { min: 1, max: 10 * 365 * 24 * 60 * 60 * 1000 });
    const samples = this.statsSamples;
    const note = `a projection from ${samples.length} sample${samples.length === 1 ? '' : 's'}, linear extrapolation of what was sampled, not a promise`;
    if (samples.length < 2) {
      return { samples: samples.length, horizonMs, bytesPerDay: null, projectedBytes: null, from: samples.length === 1 ? samples[0].at : null, to: samples.length === 1 ? samples[0].at : null, note: `needs at least two sampleStats() samples; ${note}` };
    }
    const first = samples[0];
    const last = samples[samples.length - 1];
    const spanMs = last.at - first.at;
    if (spanMs <= 0) {
      return { samples: samples.length, horizonMs, bytesPerDay: null, projectedBytes: null, from: first.at, to: last.at, note: `the samples share one timestamp, so there is no slope to measure; ${note}` };
    }
    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;
    for (const sample of samples) {
      const x = sample.at - first.at;
      sumX += x;
      sumY += sample.bytes;
      sumXY += x * sample.bytes;
      sumXX += x * x;
    }
    const count = samples.length;
    const denominator = count * sumXX - sumX * sumX;
    const slopePerMs = denominator === 0 ? 0 : (count * sumXY - sumX * sumY) / denominator;
    const projected = last.bytes + slopePerMs * horizonMs;
    return {
      samples: count,
      horizonMs,
      bytesPerDay: Number((slopePerMs * 24 * 60 * 60 * 1000).toFixed(2)),
      projectedBytes: Math.max(0, Math.round(projected)),
      from: first.at,
      to: last.at,
      note
    };
  }

  clearStatsHistory() {
    this.#assertOpen();
    const count = this.statsSamples.length;
    this.statsSamples = [];
    return count;
  }

  prometheus(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'prometheus', METHOD_OPTIONS.prometheus);
    const stats = this.database.guard(() => this.#statsBody({}));
    const snapshot = this.metrics.snapshot();
    const samples = [];
    const gauge = (name, help, value, labels) => samples.push({ name, help, type: 'gauge', value, labels });
    const since = 'since the handle opened or metrics.reset() was called';
    gauge('keys', 'Keys stored in this handle, unexpired.', stats.keys);
    gauge('bytes', 'Stored bytes in this handle, unexpired.', stats.bytes);
    gauge('expired', 'Rows past their expiry that the sweeper has not removed.', stats.expired);
    gauge('pages', 'Pages in the file.', stats.space.pages);
    gauge('free_pages', 'Pages on the freelist.', stats.space.freePages);
    gauge('fragmentation_ratio', 'Free pages divided by all pages, 0 to 1.', stats.space.fragmentation);
    gauge('cache_entries', 'Entries in the read cache.', stats.cache.entries);
    gauge('cache_hit_rate', 'Cache hits divided by lookups, 0 to 1.', stats.cache.hitRate);
    gauge('uptime_milliseconds', `Milliseconds ${since}.`, snapshot.uptimeMs);
    for (const row of stats.namespaces) {
      gauge('namespace_keys', 'Keys in one namespace, unexpired.', row.keys, { namespace: row.namespace });
    }
    for (const [name, value] of Object.entries(snapshot.counters)) {
      if (name.startsWith('error.')) {
        gauge('errors', `Errors by code ${since}.`, value, { code: name.slice('error.'.length) });
        continue;
      }
      gauge('operations', `Operations by name ${since}. A gauge rather than a counter, because reset() can zero it.`, value, { op: name });
    }
    for (const [name, timing] of Object.entries(snapshot.timings)) {
      gauge('operation_count', 'Timed operations recorded under this name.', timing.count, { op: name });
      gauge('operation_duration_milliseconds', 'Operation duration under this name, in milliseconds.', timing.avgMs, { op: name, stat: 'avg' });
      gauge('operation_duration_milliseconds', 'Operation duration under this name, in milliseconds.', timing.minMs, { op: name, stat: 'min' });
      gauge('operation_duration_milliseconds', 'Operation duration under this name, in milliseconds.', timing.maxMs, { op: name, stat: 'max' });
    }
    for (const [name, histogram] of Object.entries(snapshot.histograms)) {
      const help = 'Distribution recorded under this name.';
      for (const bucket of histogram.buckets) {
        samples.push({ family: name, name: `${name}_bucket`, help, type: 'histogram', value: bucket.count, labels: { le: bucket.le } });
      }
      samples.push({ family: name, name: `${name}_bucket`, help, type: 'histogram', value: histogram.count, labels: { le: '+Inf' } });
      samples.push({ family: name, name: `${name}_sum`, help, type: 'histogram', value: histogram.sum });
      samples.push({ family: name, name: `${name}_count`, help, type: 'histogram', value: histogram.count });
    }
    if (options.prefix !== undefined && (typeof options.prefix !== 'string' || (options.prefix !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.prefix)))) {
      throw new ValidationError('prefix must be a metric name: letters, digits and underscores, not starting with a digit');
    }
    const prefix = options.prefix === undefined ? 'qeed' : options.prefix;
    return formatPrometheus(samples, { prefix });
  }

  wal() {
    this.#assertOpen();
    const pragma = (name) => {
      const rows = this.database.db.pragma(name);
      return rows && rows.length > 0 ? Object.values(rows[0])[0] : null;
    };
    const inMemory = this.database.file === ':memory:';
    let walBytes = 0;
    if (!inMemory) {
      try {
        walBytes = fs.statSync(`${this.database.file}-wal`).size;
      } catch (error) {
        walBytes = 0;
      }
    }
    return {
      mode: pragma('journal_mode'),
      pageSize: Number(pragma('page_size')),
      pages: Number(pragma('page_count')),
      autoCheckpointPages: Number(pragma('wal_autocheckpoint')),
      walBytes,
      checkpoints: this.database.checkpoints,
      lastCheckpointAt: this.database.lastCheckpointAt
    };
  }

  #statsBody(options) {
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const redact = options.redact === true;
    const now = this.#now();
    const statements = this.database.statements;
    const keys = ns === null ? statements.countLiveAll.get(now).count : statements.countLive.get(ns, now).count;
    const bytes = ns === null ? statements.bytesLiveAll.get(now).bytes : statements.bytesLive.get(ns, now).bytes;
    const expired = statements.countExpired.get(now).count;
    const oldest = ns === null ? null : statements.oldest.get(ns).created;
    const newest = ns === null ? null : statements.newest.get(ns).updated;
    const namespaces = statements.namespaces.all(now).map((row) => ({ namespace: row.namespace, keys: row.count }));
    return {
      namespace: ns,
      keys,
      bytes,
      expired,
      oldestAt: oldest ?? null,
      newestAt: newest ?? null,
      namespaces,
      schemaVersion: this.database.schemaVersion,
      space: this.database.space(),
      file: redact && this.database.file !== ':memory:' ? path.basename(this.database.file) : this.database.file,
      inMemory: this.database.file === ':memory:',
      cache: this.cache.stats(),
      metrics: this.metrics.snapshot(),
      errors: this.#errorCounts()
    };
  }

  #errorCounts() {
    const counts = {};
    const counters = this.metrics.snapshot().counters || {};
    for (const [name, value] of Object.entries(counters)) {
      if (name.startsWith('error.')) counts[name.slice('error.'.length)] = value;
    }
    return counts;
  }

  optimize() {
    this.#assertOpen();
    this.#assertWritable();
    this.database.optimize();
    this.database.checkpoint();
    return true;
  }

  analyze(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    optionsObject(options, 'analyze', METHOD_OPTIONS.analyze);
    const started = this.#now();
    this.database.guard(() => this.database.db.exec('ANALYZE'));
    const at = this.#now();
    const rows = this.database.guard(() => this.database.db.prepare('SELECT count(*) AS count FROM sqlite_stat1').get());
    return { at, durationMs: at - started, statistics: rows === undefined || rows === null ? 0 : Number(rows.count) };
  }

  vacuum(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'vacuum', METHOD_OPTIONS.vacuum);
    if (options.incremental === true) {
      const mode = this.database.db.pragma('auto_vacuum', { simple: true });
      if (Number(mode) === 0) {
        throw new QeedError('Incremental vacuum needs auto_vacuum, which this file does not use', 'QEED_UNSUPPORTED', { reason: 'auto-vacuum' });
      }
      this.database.db.pragma('incremental_vacuum');
      return true;
    }
    this.database.vacuum();
    return true;
  }

  runMaintenance(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'runMaintenance', METHOD_OPTIONS.runMaintenance);
    const task = options.vacuum === true ? 'vacuum' : 'optimize';
    const started = this.#now();
    if (task === 'vacuum') this.vacuum({ incremental: options.incremental === true });
    else this.optimize();
    const at = this.#now();
    const statements = this.database.statements;
    const read = (name) => {
      const row = statements.metaGet.get(`maintenance.${name}`);
      return row === undefined || row === null ? null : row.value;
    };
    const stored = read('count');
    const count = (stored !== null && Number.isFinite(Number(stored)) ? Number(stored) : 0) + 1;
    try {
      statements.metaSet.run('maintenance.lastAt', String(at));
      statements.metaSet.run('maintenance.count', String(count));
      statements.metaSet.run('maintenance.lastTask', task);
    } catch {

    }
    return { task, at, count, durationMs: at - started };
  }

  maintenanceDue(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'maintenanceDue', METHOD_OPTIONS.maintenanceDue);
    const everyMs = options.everyMs;
    if (!Number.isFinite(everyMs) || everyMs <= 0) {
      throw new ValidationError('everyMs must be a positive number of milliseconds');
    }
    const statements = this.database.statements;
    const read = (name) => {
      const row = statements.metaGet.get(`maintenance.${name}`);
      return row === undefined || row === null ? null : row.value;
    };
    const lastAt = read('lastAt');
    const count = Number(read('count'));
    const last = lastAt === null || !Number.isFinite(Number(lastAt)) ? null : Number(lastAt);
    return {
      due: last === null || this.#now() - last >= everyMs,
      lastAt: last,
      count: Number.isFinite(count) ? count : 0,
      everyMs
    };
  }

  #diagnostics(options = {}) {
    const stats = this.database.guard(() => this.#statsBody({}));
    const snapshot = this.metrics.snapshot();
    const options2 = {};
    for (const [name, value] of Object.entries(this.options)) {
      if (typeof value === 'function') options2[name] = '<function>';
      else if (name === 'encryptionKey') options2[name] = value === null || value === undefined ? null : '<set>';
      else options2[name] = value;
    }
    const bundle = {
      qeed: Qeed.version,
      generatedAt: this.#now(),
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        uptimeMs: Math.round(process.uptime() * 1000)
      },
      file: {
        name: options.paths === true || stats.inMemory ? stats.file : path.basename(stats.file),
        inMemory: stats.inMemory,
        schemaVersion: stats.schemaVersion
      },
      options: options2,
      stats: {
        keys: stats.keys,
        bytes: stats.bytes,
        expired: stats.expired,
        namespaces: stats.namespaces,
        space: stats.space,
        cache: stats.cache,
        errors: stats.errors
      },
      metrics: snapshot,
      wal: this.wal(),
      health: this.health(),
      slowQueries: this.slowQueries(),
      slowOps: this.slowOps(),
      maintenance: this.maintenanceDue({ everyMs: 1 })
    };
    if (options.paths !== true && !stats.inMemory) bundle.health.file = path.basename(bundle.health.file);
    return bundle;
  }

  supportBundle(destination, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'supportBundle', METHOD_OPTIONS.supportBundle);
    if (typeof destination !== 'string' || destination.trim() === '') throw new ValidationError('supportBundle needs a file path');
    const target = this.#confine(destination);
    const bundle = this.#diagnostics(options);
    const text = `${JSON.stringify(bundle, null, 2)}\n`;
    fs.writeFileSync(target, text, 'utf8');
    return { file: target, bytes: Buffer.byteLength(text), sections: Object.keys(bundle) };
  }

  htmlReport(destination, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'htmlReport', METHOD_OPTIONS.htmlReport);
    if (typeof destination !== 'string' || destination.trim() === '') throw new ValidationError('htmlReport needs a file path');
    const target = this.#confine(destination);
    const bundle = this.#diagnostics(options);
    const escape = (value) => String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    const rows = [];
    const row = (label, value) => rows.push(`<tr><th>${escape(label)}</th><td>${escape(value)}</td></tr>`);
    row('Qeed version', bundle.qeed);
    row('Generated', new Date(bundle.generatedAt).toISOString());
    row('Node', `${bundle.runtime.node} on ${bundle.runtime.platform} ${bundle.runtime.arch}`);
    row('File', bundle.file.name);
    row('Schema version', bundle.file.schemaVersion);
    row('Keys', bundle.stats.keys);
    row('Bytes', bundle.stats.bytes);
    row('Expired rows', bundle.stats.expired);
    row('Pages', bundle.stats.space.pages);
    row('Free pages', bundle.stats.space.freePages);
    row('Cache entries', bundle.stats.cache.entries);
    row('Cache hit rate', bundle.stats.cache.hitRate);
    row('Health', bundle.health.ok ? 'ok' : `failed: ${bundle.health.checks.filter((check) => !check.ok).map((check) => check.name).join(', ')}`);
    row('WAL bytes', bundle.wal.walBytes);
    row('Checkpoints', bundle.wal.checkpoints);
    row('Slow queries kept', bundle.slowQueries.length);
    row('Slow operations kept', bundle.slowOps.length);
    const namespaces = bundle.stats.namespaces.map((entry) => `<tr><td>${escape(entry.namespace)}</td><td>${escape(entry.keys)}</td></tr>`).join('');
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Qeed report for ${escape(bundle.file.name)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:2rem;color:#111}
table{border-collapse:collapse;margin:0 0 1.5rem}
th,td{border:1px solid #ccc;padding:.3rem .6rem;text-align:left}
th{background:#f4f4f4;font-weight:600}
</style>
</head>
<body>
<h1>Qeed report</h1>
<table>${rows.join('')}</table>
<h2>Namespaces</h2>
<table><thead><tr><th>Namespace</th><th>Keys</th></tr></thead><tbody>${namespaces}</tbody></table>
<p>Generated by Qeed ${escape(bundle.qeed)}. Counts only: this report does not contain key names or values.</p>
</body>
</html>
`;
    fs.writeFileSync(target, html, 'utf8');
    return { file: target, bytes: Buffer.byteLength(html) };
  }

  health() {
    this.#assertOpen();
    const started = this.#now();
    const checks = [];
    let ok = true;
    try {
      this.database.quickCheck();
      checks.push({ name: 'quick_check', ok: true, detail: 'ok' });
    } catch (error) {
      ok = false;
      checks.push({ name: 'quick_check', ok: false, detail: error.message });
    }
    try {
      const stats = this.stats();
      checks.push({ name: 'readable', ok: true, detail: `${stats.keys} keys` });
    } catch (error) {
      ok = false;
      checks.push({ name: 'readable', ok: false, detail: error.message });
    }
    const space = this.database.space();
    return {
      ok,
      version: Qeed.version,
      namespace: this.namespace,
      file: this.database.file,
      space,
      checks,
      durationMs: this.#now() - started
    };
  }

  advice() {
    this.#assertOpen();
    const pragma = (name) => {
      const rows = this.database.db.pragma(name);
      return rows && rows.length > 0 ? Number(Object.values(rows[0])[0]) : 0;
    };
    const pageCount = pragma('page_count');
    const freePages = pragma('freelist_count');
    const pageSize = pragma('page_size');
    const expired = this.database.statements.countExpired.get(this.#now()).count;
    const live = this.database.statements.countLiveAll.get(this.#now()).count;
    const recommendations = [];
    const freeRatio = pageCount === 0 ? 0 : freePages / pageCount;
    if (freeRatio > 0.1 && freePages * pageSize > 1024 * 1024) {
      recommendations.push({
        action: 'vacuum',
        reason: `${freePages} free pages hold ${freePages * pageSize} bytes`,
        freePages,
        freeBytes: freePages * pageSize
      });
    }
    if (expired > 0) {
      recommendations.push({ action: 'sweep', reason: `${expired} expired rows are still stored`, expired });
    }
    if (recommendations.length === 0) {
      recommendations.push({ action: 'none', reason: 'the file has little reclaimable space', freePages, expired });
    }
    return {
      pageCount,
      pageSize,
      freePages,
      freeBytes: freePages * pageSize,
      fileBytes: pageCount * pageSize,
      liveKeys: live,
      expiredKeys: expired,
      recommendations
    };
  }

  exportCSV(destination, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'exportCSV', METHOD_OPTIONS.exportCSV);
    if (typeof destination !== 'string' || destination === '') throw new ValidationError('exportCSV needs a destination path');
    this.#confine(destination);
    const only = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const namespaces = only === null
      ? this.stats().namespaces.map((entry) => entry.namespace)
      : [only];
    if (namespaces.length === 0) namespaces.push(this.namespace);
    const escape = (value) => {
      const text = String(value);
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = ['key,namespace,type,updated_at,expires_at,value'];
    let count = 0;
    for (const ns of namespaces) for (const [key, value] of this._rawEntries({ namespace: ns })) {
      const row = this.#liveRow(ns, key);
      if (!row) continue;
      lines.push([
        escape(this.#redactKey(key)),
        escape(ns),
        escape(row.type),
        row.updated_at,
        row.expires_at === null || row.expires_at === undefined ? '' : row.expires_at,
        escape(JSON.stringify(value === undefined ? null : value))
      ].join(','));
      count += 1;
    }
    const body = `${lines.join('\n')}\n`;
    this.#writeFile(destination, body);
    return { path: destination, rows: count, bytes: Buffer.byteLength(body) };
  }

  dump(destination, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'dump', METHOD_OPTIONS.dump);
    if (typeof destination === 'string' && destination !== '') this.#confine(destination);
    if (typeof destination !== 'string' || destination === '') throw new ValidationError('dump needs a destination path');
    const quote = (value) => (value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);
    const schema = this.database.db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'qeed_fts_%' ORDER BY type DESC, name").all();
    const lines = ['BEGIN;'];
    for (const entry of schema) lines.push(`${entry.sql};`);
    for (const row of this.database.db.prepare('SELECT name, value FROM qeed_meta ORDER BY name').all()) {
      lines.push(`INSERT INTO qeed_meta (name, value) VALUES ('${String(row.name).replace(/'/g, "''")}', '${String(row.value).replace(/'/g, "''")}');`);
    }
    const rows = this.database.db.prepare('SELECT namespace, key, value, type, codec, meta, expires_at, created_at, updated_at FROM qeed ORDER BY namespace, key').all();
    for (const row of rows) {
      const values = [
        quote(row.namespace),
        quote(row.key),
        `X'${Buffer.from(row.value).toString('hex')}'`,
        quote(row.type),
        quote(row.codec),
        quote(row.meta),
        row.expires_at === null ? 'NULL' : row.expires_at,
        row.created_at,
        row.updated_at
      ];
      lines.push(`INSERT INTO qeed (namespace, key, value, type, codec, meta, expires_at, created_at, updated_at) VALUES (${values.join(', ')});`);
    }
    if (this.database.features.tombstones) {
      const tombstones = this.database.db.prepare('SELECT namespace, key, deleted_at FROM qeed_tombstones ORDER BY namespace, key').all();
      for (const row of tombstones) {
        lines.push(`INSERT INTO qeed_tombstones (namespace, key, deleted_at) VALUES (${quote(row.namespace)}, ${quote(row.key)}, ${row.deleted_at});`);
      }
    }
    lines.push('COMMIT;');
    const body = `${lines.join('\n')}\n`;
    this.#writeFile(destination, body);
    return { path: destination, statements: schema.length, rows: rows.length, bytes: Buffer.byteLength(body) };
  }

  exportSchema(destination) {
    this.#assertOpen();
    if (typeof destination === 'string' && destination !== '') this.#confine(destination);
    if (typeof destination !== 'string' || destination === '') throw new ValidationError('exportSchema needs a destination path');
    const schema = this.database.db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'qeed_fts_%' ORDER BY type DESC, name").all();
    const lines = schema.map((entry) => `${entry.sql};`);
    const meta = this.database.db.prepare('SELECT name, value FROM qeed_meta ORDER BY name').all();
    for (const row of meta) {
      lines.push(`INSERT INTO qeed_meta (name, value) VALUES ('${String(row.name).replace(/'/g, "''")}', '${String(row.value).replace(/'/g, "''")}');`);
    }
    const body = `${lines.join('\n')}\n`;
    this.#writeFile(destination, body);
    return { path: destination, statements: lines.length, tables: schema.filter((entry) => entry.sql.startsWith('CREATE TABLE')).length, bytes: Buffer.byteLength(body) };
  }

  refresh() {
    this.#assertOpen();
    const version = this.database.dataVersion();
    const changed = version !== this.refreshVersion;
    this.refreshVersion = version;
    if (changed) {
      this.#invalidateNamespace();
      this.negative.clear();
    }
    return changed;
  }

  static restoreTo(source, target, options = {}) {
    options = optionsObject(options, 'restoreTo', METHOD_OPTIONS.restoreTo);
    if (typeof source !== 'string' || source.length === 0) throw new ValidationError('restoreTo needs a source file');
    if (typeof target !== 'string' || target.length === 0) throw new ValidationError('restoreTo needs a target file');
    if (!fs.existsSync(source)) throw new BackupError('No backup at that path');
    const remap = options.remap === undefined ? null : options.remap;
    if (remap !== null) {
      if (typeof remap !== 'object' || Array.isArray(remap)) throw new ValidationError('remap must be an object of namespace pairs');
      for (const [from, to] of Object.entries(remap)) {
        if (typeof from !== 'string' || from === '') throw new ValidationError('remap keys must be namespace names');
        if (typeof to !== 'string' || to === '') throw new ValidationError('remap values must be namespace names');
      }
    }
    const sourcePath = fs.realpathSync(source);
    const targetPath = fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target);
    if (sourcePath === targetPath) throw new ValidationError('restoreTo needs two different paths');
    if (options.dryRun === true) {
      let preview;
      try {
        preview = new BetterSqlite3(sourcePath, { readonly: true, fileMustExist: true });
      } catch (error) {
        throw new BackupError('The backup could not be opened as a database', { reason: 'not-a-database' });
      }
      try {
        const integrity = preview.pragma('integrity_check', { simple: true });
        const table = preview.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'").get();
        if (table === undefined) throw new BackupError('The backup does not contain a Qeed table', { reason: 'not-a-qeed-file' });
        const keys = preview.prepare('SELECT count(*) AS count FROM qeed').get().count;
        const namespaces = preview.prepare('SELECT namespace, count(*) AS count FROM qeed GROUP BY namespace ORDER BY namespace').all()
          .map((row) => ({ namespace: row.namespace, keys: row.count }));
        const version = preview.prepare("SELECT value FROM qeed_meta WHERE name = 'schema_version'").get();
        return {
          dryRun: true,
          ok: integrity === 'ok',
          source: sourcePath,
          target: targetPath,
          sourceBytes: fs.statSync(sourcePath).size,
          keys,
          namespaces: remap === null
            ? namespaces
            : namespaces.map((entry) => ({ namespace: Object.prototype.hasOwnProperty.call(remap, entry.namespace) ? remap[entry.namespace] : entry.namespace, keys: entry.keys })),
          schemaVersion: version === undefined ? null : Number(version.value),
          targetExists: fs.existsSync(targetPath),
          targetIsDirectory: fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory(),
          wouldOverwrite: fs.existsSync(targetPath),
          remap
        };
      } catch (error) {
        if (error instanceof BackupError) throw error;
        throw new BackupError('The backup could not be read as a Qeed database', { reason: 'not-a-database' });
      } finally {
        try {
          preview.close();
        } catch (error) {
          void error;
        }
      }
    }
    if (fs.existsSync(targetPath) && options.overwrite !== true) {
      throw new BackupError('The target already exists; pass overwrite: true to replace it', { target: path.basename(targetPath) });
    }
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      throw new BackupError('The target is a directory', { reason: 'target-is-directory' });
    }
    if (fs.existsSync(targetPath) && options.overwrite !== true) {
      throw new BackupError('The target already exists; pass overwrite: true to replace it', { target: path.basename(targetPath) });
    }
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
      throw new BackupError('The target is a directory', { reason: 'target-is-directory' });
    }
    const staging = `${targetPath}.restoring`;
    if (fs.existsSync(staging)) fs.rmSync(staging, { force: true });
    const copy = new BetterSqlite3(sourcePath, { readonly: true, fileMustExist: true });
    try {
      const integrity = copy.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new BackupError('The backup failed its integrity check');
      copy.prepare('VACUUM INTO ?').run(staging);
    } catch (error) {
      if (fs.existsSync(staging)) fs.rmSync(staging, { force: true });
      if (error instanceof BackupError) throw error;
      throw new BackupError('The backup could not be restored');
    } finally {
      copy.close();
    }
    const check = new BetterSqlite3(staging, { readonly: true });
    try {
      if (check.pragma('integrity_check', { simple: true }) !== 'ok') {
        try { fs.rmSync(staging, { force: true }); } catch {  }
        throw new BackupError('The restored copy failed its integrity check');
      }
    } finally {
      check.close();
    }
    const settle = new BetterSqlite3(staging);
    try {
      settle.pragma('journal_mode = DELETE');
    } finally {
      settle.close();
    }
    for (const suffix of ['-wal', '-shm']) {
      const leftover = `${staging}${suffix}`;
      if (fs.existsSync(leftover)) fs.rmSync(leftover, { force: true });
    }
    if (remap !== null) {
      const remapped = new BetterSqlite3(staging);
      try {
        const tables = ['qeed', 'qeed_history', 'qeed_audit', 'qeed_change'];
        for (const [from, to] of Object.entries(remap)) {
          for (const table of tables) {
            const exists = remapped.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
            if (!exists) continue;
            remapped.prepare(`UPDATE ${table} SET namespace = ? WHERE namespace = ?`).run(to, from);
          }
        }
      } finally {
        remapped.close();
      }
    }
    for (const suffix of ['-wal', '-shm']) {
      const stale = `${targetPath}${suffix}`;
      if (fs.existsSync(stale)) fs.rmSync(stale, { force: true });
    }
    if (fs.existsSync(targetPath)) {
      const aside = `${targetPath}.replaced`;
      if (fs.existsSync(aside)) fs.rmSync(aside, { force: true });
      fs.renameSync(targetPath, aside);
      try {
        fs.renameSync(staging, targetPath);
      } catch (error) {
        try { fs.renameSync(aside, targetPath); } catch {  }
        try { fs.rmSync(staging, { force: true }); } catch {  }
        throw new BackupError('The restored copy could not be moved into place');
      }
      fs.rmSync(aside, { force: true });
    } else {
      fs.renameSync(staging, targetPath);
    }
    return new Qeed(targetPath, options.open || {});
  }

  static containerLimits(options = {}) {
    return containerLimits(optionsObject(options, 'containerLimits', METHOD_OPTIONS.containerLimits));
  }

  static optionsFromEnv(env = process.env, prefix = 'QEED_') {
    const options = {};
    const read = (name) => env[`${prefix}${name}`];
    const flag = (name) => {
      const raw = read(name);
      if (raw === undefined) return undefined;
      return !['0', 'false', 'no', 'off', ''].includes(String(raw).toLowerCase());
    };
    if (read('NAMESPACE') !== undefined) options.namespace = read('NAMESPACE');
    if (read('PRESET') !== undefined) options.preset = read('PRESET');
    if (read('JOURNAL_MODE') !== undefined) options.journalMode = read('JOURNAL_MODE');
    if (read('SYNCHRONOUS') !== undefined) options.synchronous = read('SYNCHRONOUS');
    if (read('BUSY_TIMEOUT') !== undefined) options.busyTimeout = Number(read('BUSY_TIMEOUT'));
    if (read('CACHE_ENTRIES') !== undefined) options.cacheEntries = Number(read('CACHE_ENTRIES'));
    const history = flag('HISTORY');
    if (history !== undefined) options.history = history;
    const debug = flag('DEBUG');
    if (debug !== undefined) options.debug = debug;
    const fts = flag('FTS');
    if (fts !== undefined) options.fts = fts;
    const audit = flag('AUDIT');
    if (audit !== undefined) options.audit = audit;
    const changeLog = flag('CHANGE_LOG');
    if (changeLog !== undefined) options.changeLog = changeLog;
    const readonly = flag('READONLY');
    if (readonly !== undefined) options.readonly = readonly;
    if (read('COMPRESSION') !== undefined) options.compression = read('COMPRESSION');
    if (read('ENCRYPTION_KEY') !== undefined) options.encryptionKey = read('ENCRYPTION_KEY');
    return options;
  }

  static deprecate(name, message) {
    return deprecate(name, message);
  }

  static deprecations() {
    return deprecations();
  }

  static clearDeprecations() {
    return clearDeprecations();
  }

  scope(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'scope', METHOD_OPTIONS.scope);
    return createScope(this, options);
  }

  static shape(spec, options = {}) {
    return validators.shape(spec, optionsObject(options, 'shape', METHOD_OPTIONS.shape));
  }

  static keyTemplate(pattern, types) {
    return createKeyTemplate(pattern, types);
  }

  static reopen(handle, options = {}) {
    options = optionsObject(options, 'reopen', METHOD_OPTIONS.reopen);
    if (!handle || typeof handle !== 'object' || !handle.database) {
      throw new ValidationError('reopen needs an open handle');
    }
    const file = handle.database.file;
    if (file === ':memory:') {
      throw new QeedError('reopen does not apply to an in-memory database; there is no file to reopen', 'QEED_UNSUPPORTED');
    }
    const settings = { ...handle.options, ...options };
    const attemptsRaw = options.reopenAttempts !== undefined ? options.reopenAttempts : settings.reopenAttempts;
    const attempts = attemptsRaw === undefined ? 5 : validateInteger(attemptsRaw, 'reopenAttempts', { min: 1, max: 100 });
    delete settings.reopenAttempts;
    const waitRaw = options.reopenWait !== undefined ? options.reopenWait : settings.reopenWait;
    const wait = waitRaw === undefined ? 50 : validateInteger(waitRaw, 'reopenWait', { min: 1, max: 60_000 });
    delete settings.reopenWait;
    const budgetRaw = options.reopenBudget !== undefined ? options.reopenBudget : settings.reopenBudget;
    const budget = budgetRaw === undefined ? 5_000 : validateInteger(budgetRaw, 'reopenBudget', { min: 1, max: 600_000 });
    delete settings.reopenBudget;
    handle.close();
    return retryWithinBudget(() => new Qeed(file, settings), { attempts, wait, budget });
  }

  backupReport(source) {
    if (typeof source !== 'string' || source.length === 0) throw new ValidationError('backupReport needs a file path');
    if (!fs.existsSync(source)) throw new BackupError('No backup at that path');
    let copy;
    try {
      copy = new BetterSqlite3(source, { readonly: true, fileMustExist: true });
    } catch {
      throw new BackupError('The backup could not be opened as a Qeed database');
    }
    try {
      let integrity;
      try {
        integrity = copy.pragma('integrity_check', { simple: true });
      } catch {
        throw new BackupError('The backup could not be read as a Qeed database');
      }
      try {
        copy.prepare('SELECT COUNT(*) AS count FROM qeed').get();
      } catch {
        throw new BackupError('The backup has no Qeed table');
      }
      if (integrity !== 'ok') throw new BackupError('The backup failed its integrity check');
      const now = this.#now();
      const total = copy.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(value)), 0) AS bytes FROM qeed').get();
      const live = copy.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NULL OR expires_at > ?').get(now);
      const expired = copy.prepare('SELECT COUNT(*) AS count FROM qeed WHERE expires_at IS NOT NULL AND expires_at <= ?').get(now);
      const namespaces = copy.prepare('SELECT namespace, COUNT(*) AS count FROM qeed GROUP BY namespace ORDER BY namespace').all();
      const newest = copy.prepare('SELECT COALESCE(MAX(updated_at), 0) AS ts FROM qeed').get();
      const schema = copy.prepare("SELECT value FROM qeed_meta WHERE name = 'schema_version'").get();
      return {
        path: source,
        integrity,
        keys: total.count,
        liveKeys: live.count,
        expiredKeys: expired.count,
        bytes: total.bytes,
        namespaces,
        newestWrite: newest.ts === 0 ? null : newest.ts,
        schemaVersion: schema ? Number(schema.value) : null
      };
    } finally {
      copy.close();
    }
  }

  backup(destination, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'backup', METHOD_OPTIONS.backup);
    if (typeof destination === 'string' && destination !== '') this.#confine(destination);
    const result = this.backups.create(destination, options);
    this.metrics.increment('backup');
    this.events.emit('backup', result);
    return result;
  }

  restore(source) {
    this.#assertOpen();
    if (this.options.readonly) throw new QeedError('Database is read-only', 'QEED_READONLY');
    this.fileIdentity = fileLock.identity(this.database.file);
    const open = this.cacheId === null ? 0 : (CACHE_REGISTRY.get(this.cacheId) || []).length - 1;
    if (open > 0) {
      throw new QeedError(
        `Cannot restore while ${open} other handle${open === 1 ? '' : 's'} on this file ${open === 1 ? 'is' : 'are'} open: the replace detaches the file under them, so their writes would report success and be lost. Close every other handle first.`,
        'QEED_RESTORE_IN_USE',
        { openHandles: open }
      );
    }
    const result = this.database.file === ':memory:'
      ? this.backups.restore(source)
      : fileLock.withExclusive(
        this.database.file,
        this.fileLock === null ? null : this.fileLock.name,
        () => this.backups.restore(source)
      );
    this.fileIdentity = fileLock.identity(this.database.file);
    this.#invalidateNamespace();
    this.metrics.increment('restore');
    this.events.emit('restore', result);
    return result;
  }

  #exportRows(options) {
    const batchSize = 500;
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const prefix = options.prefix === undefined ? null : validatePattern(options.prefix);
    const db = this.database.db;
    const filters = [];
    const params = [];
    if (ns !== null) {
      filters.push('namespace = ?');
      params.push(ns);
    }
    if (prefix !== null) {
      filters.push('key GLOB ?');
      params.push(`${escapeGlob(prefix)}*`);
    }
    const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const codec = this.database.features.codec ? 'codec' : 'NULL AS codec';
    const sql = `SELECT namespace, key, value, type, ${codec}, meta, expires_at, created_at, updated_at FROM qeed ${where} ${where ? 'AND' : 'WHERE'} (namespace, key) > (?, ?) ORDER BY namespace ASC, key ASC LIMIT ?`;
    const statement = db.prepare(sql);
    let lastNamespace = '';
    let lastKey = '';
    return {
      batches: () => {
        const rows = statement.all(...params, lastNamespace, lastKey, batchSize);
        if (rows.length > 0) {
          lastNamespace = rows[rows.length - 1].namespace;
          lastKey = rows[rows.length - 1].key;
        }
        return rows;
      },
      done: (rows) => rows.length < batchSize
    };
  }

  export(destination, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'export', METHOD_OPTIONS.export);
    if (typeof destination === 'string' && destination !== '') this.#confine(destination);
    if (typeof destination !== 'string' || destination.length === 0) {
      throw new ValidationError('Export destination must be a file path');
    }
    const target = path.resolve(destination);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) {
        if (fs.statSync(target).isDirectory()) throw new ValidationError('Export destination is a directory');
        if (!options.overwrite) throw new ValidationError('Export destination already exists');
        fs.rmSync(target, { force: true });
      }
    } catch (error) {
      if (error instanceof QeedError) throw error;
      throw new ValidationError('Export destination could not be prepared');
    }
    const started = this.#now();
    const reader = this.#exportRows(options);
    let fd;
    try {
      fd = fs.openSync(target, 'w');
    } catch {
      throw new ValidationError('Export destination could not be opened for writing');
    }
    let count = 0;
    let bytes = 0;
    const digest = crypto.createHash('sha256');
    try {
      for (;;) {
        const rows = reader.batches();
        if (rows.length === 0) break;
        let chunk = '';
        for (const row of rows) {
          chunk += `${JSON.stringify(this.#exportRecord(row))}\n`;
          count += 1;
        }
        digest.update(chunk);
        bytes += fs.writeSync(fd, chunk);
        if (reader.done(rows)) break;
      }
      const footer = `${JSON.stringify({ $qeed: 'footer', format: 1, rows: count, sha256: digest.digest('hex') })}\n`;
      bytes += fs.writeSync(fd, footer);
    } catch (error) {
      try { fs.closeSync(fd); } catch {  }
      fd = null;
      fs.rmSync(target, { force: true });
      if (error instanceof QeedError) throw error;
      throw new ValidationError('Export could not be completed');
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    const result = { path: target, count, bytes, durationMs: this.#now() - started };
    this.metrics.increment('export', count);
    this.#debug('export', 'rows exported', { count, bytes });
    this.events.emit('export', result);
    return result;
  }

  #exportRecord(row) {
    let meta = null;
    if (row.meta !== null && row.meta !== undefined) {
      try {
        meta = JSON.parse(row.meta);
      } catch {
        throw new InvalidValueError('Stored meta is not valid JSON');
      }
    }
    const plain = this.codec.decode(row.codec, row.value);
    return {
      namespace: row.namespace,
      key: this.#redactKey(row.key),
      type: row.type === 'jsonb' ? 'json' : row.type,
      value: row.type === 'buffer' ? plain.toString('base64') : this.#decode(row.type, row.codec, row.value),
      meta,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  #jsonRecords(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ValidationError('Import source is not valid JSON');
    }
    if (Array.isArray(parsed)) {
      const records = [];
      for (const item of parsed) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          throw new ValidationError('Import JSON array must hold objects');
        }
        records.push(item);
      }
      return records;
    }
    if (parsed === null || typeof parsed !== 'object') {
      throw new ValidationError('Import JSON must be an object of keys or an array of records');
    }
    if (Object.prototype.hasOwnProperty.call(parsed, 'key') && Object.prototype.hasOwnProperty.call(parsed, 'value')) return [parsed];
    const records = [];
    for (const [key, value] of Object.entries(parsed)) records.push({ key, value });
    return records;
  }

  #csvRecords(text) {
    const rows = parseCsv(text);
    if (rows.length === 0) return [];
    const header = rows[0].map((cell) => cell.trim());
    const column = (name) => header.indexOf(name);
    const keyAt = column('key');
    const valueAt = column('value');
    if (keyAt === -1 || valueAt === -1) {
      throw new ValidationError('Import CSV needs a header row with key and value columns');
    }
    const namespaceAt = column('namespace');
    const ttlAt = column('ttl');
    const expiresAt = column('expires_at');
    const metaAt = column('meta');
    const records = [];
    for (let index = 1; index < rows.length; index += 1) {
      const row = rows[index];
      if (row.length === 1 && row[0].trim() === '') continue;
      const record = { key: row[keyAt] === undefined ? '' : row[keyAt], value: parseCsvValue(row[valueAt]) };
      if (namespaceAt !== -1 && row[namespaceAt] !== undefined && row[namespaceAt] !== '') record.namespace = row[namespaceAt];
      if (ttlAt !== -1 && row[ttlAt] !== undefined && row[ttlAt] !== '') record.ttl = Number(row[ttlAt]);
      if (expiresAt !== -1 && row[expiresAt] !== undefined && row[expiresAt] !== '') record.expiresAt = Number(row[expiresAt]);
      if (metaAt !== -1 && row[metaAt] !== undefined && row[metaAt] !== '') record.meta = parseCsvValue(row[metaAt]);
      records.push(record);
    }
    return records;
  }

  #readLines(file, onLine) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      throw new ValidationError('Import source could not be opened');
    }
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder('utf8');
    let remainder = '';
    let lineNumber = 0;
    try {
      for (;;) {
        let read;
        try {
          read = fs.readSync(fd, buffer, 0, buffer.length, null);
        } catch {
          throw new ValidationError('Import source could not be read');
        }
        if (read === 0) break;
        remainder += decoder.write(buffer.subarray(0, read));
        let index = remainder.indexOf('\n');
        while (index !== -1) {
          const line = remainder.slice(0, index);
          remainder = remainder.slice(index + 1);
          lineNumber += 1;
          if (line.trim().length > 0) onLine(line, lineNumber);
          index = remainder.indexOf('\n');
        }
      }
      remainder += decoder.end();
      if (remainder.trim().length > 0) {
        lineNumber += 1;
        onLine(remainder, lineNumber);
      }
    } finally {
      fs.closeSync(fd);
    }
    return lineNumber;
  }

  import(source, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'import', METHOD_OPTIONS.import);
    if (typeof source !== 'string' || source.length === 0) {
      throw new ValidationError('Import source must be a file path');
    }
    const from = path.resolve(source);
    if (!fs.existsSync(from) || fs.statSync(from).isDirectory()) {
      throw new ValidationError('Import source file was not found');
    }
    this.#assertWritable();
    const forcedNamespace = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const policy = options.policy === undefined ? null : options.policy;
    if (policy !== null && !['skip', 'overwrite', 'newer'].includes(policy)) {
      throw new ValidationError("policy must be 'skip', 'overwrite' or 'newer'");
    }
    const overwrite = policy === null ? options.overwrite !== false : policy !== 'skip';
    const format = options.format === undefined ? 'ndjson' : options.format;
    if (!['ndjson', 'json', 'jsonl', 'csv'].includes(format)) {
      throw new ValidationError("format must be 'ndjson', 'json', 'jsonl' or 'csv'");
    }
    const lenient = format !== 'ndjson';
    const digest = crypto.createHash('sha256');
    let footer = null;
    let bodyRows = 0;
    const started = this.#now();
    const statements = this.database.statements;
    const now = this.#now();
    let count = 0;
    let skipped = 0;
    const apply = this.database.db.transaction(() => {
      const feed = (line, lineNumber) => {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          throw new ValidationError(`Import line ${lineNumber} is not valid JSON`);
        }
        if (record !== null && typeof record === 'object' && record.$qeed === 'footer') {
          footer = record;
          return;
        }
        digest.update(`${line}\n`);
        bodyRows += 1;
        if (record === null || typeof record !== 'object' || Array.isArray(record)) {
          throw new ValidationError(`Import line ${lineNumber} is not an object`);
        }
        const ns = forcedNamespace ?? (lenient && record.namespace === undefined ? 'default' : validateNamespace(record.namespace));
        const key = validateKey(record.key);
        const declared = record.type === undefined || record.type === null ? 'json' : record.type;
        if (declared !== 'json' && declared !== 'jsonb' && declared !== 'buffer') {
          throw new ValidationError(`Import line ${lineNumber} has an unknown type`);
        }
        const type = declared === 'jsonb' ? 'json' : declared;
        let expiresAt = record.expiresAt === undefined || record.expiresAt === null ? null : record.expiresAt;
        if (expiresAt === null && lenient && record.ttl !== undefined && record.ttl !== null) {
          const ttl = Number(record.ttl);
          if (!Number.isFinite(ttl) || ttl <= 0) {
            throw new ValidationError(`Import line ${lineNumber} has an invalid ttl`);
          }
          expiresAt = now + ttl;
        }
        if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt))) {
          throw new ValidationError(`Import line ${lineNumber} has an invalid expiresAt`);
        }
        if (expiresAt !== null && expiresAt <= now) {
          skipped += 1;
          return;
        }
        let payload;
        if (type === 'buffer') {
          const text = record.value === undefined || record.value === null ? '' : String(record.value);
          if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
            throw new ValidationError(`Import line ${lineNumber} has an invalid base64 value`);
          }
          payload = Buffer.from(text, 'base64');
        } else {
          let text;
          try {
            text = JSON.stringify(record.value === undefined ? null : record.value);
          } catch {
            throw new ValidationError(`Import line ${lineNumber} has a value that cannot be stored`);
          }
          if (typeof text !== 'string') {
            throw new ValidationError(`Import line ${lineNumber} has a value that cannot be stored`);
          }
          payload = Buffer.from(text, 'utf8');
        }
        if (payload.length > this.options.maxValueSize) {
          throw new ValidationError(`Import line ${lineNumber} exceeds the maximum value size`);
        }
        try {
          const checkable = type === 'buffer' ? payload : (record.value === undefined ? null : record.value);
          this.schema.check(key, checkable, ns);
        } catch (error) {
          throw new ValidationError(`Import line ${lineNumber} breaks a schema: ${error.message}`, { line: lineNumber, cause: error.code });
        }
        try {
          this.#enforcePolicy(ns, key);
        } catch (error) {
          throw new QeedError(`Import line ${lineNumber} was refused by the key policy: ${error.message}`, 'QEED_WRITE', { reason: 'policy', line: lineNumber });
        }
        try {
          this.#chargeWrite();
        } catch (error) {
          const details = Object.assign({}, error.details || {}, { line: lineNumber });
          if (!details.reason) details.reason = 'budget';
          throw new QeedError(`Import line ${lineNumber} was refused by the write budget: ${error.message}`, error.code || 'QEED_WRITE', details);
        }
        let storedType = type;
        let storedPayload = payload;
        if (this.options.jsonb === true && type === 'json') {
          storedPayload = this.codec.jsonbFromText(payload.toString('utf8'));
          storedType = 'jsonb';
        }
        const meta = record.meta === undefined || record.meta === null ? null : JSON.stringify(record.meta);
        const createdAt = typeof record.createdAt === 'number' ? record.createdAt : now;
        const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : now;
        const sealed = this.codec.encode(storedPayload);
        const args = [ns, key, sealed.payload, storedType];
        if (this.database.features.codec) args.push(sealed.codec);
        args.push(meta, expiresAt, createdAt, updatedAt);
        if (policy === 'newer') {
          const current = statements.selectRow.get(ns, key);
          if (current && current.updated_at >= updatedAt) {
            skipped += 1;
            return;
          }
        }
        const result = overwrite
          ? statements.upsertRow.run(...args)
          : statements.insertIgnoreRow.run(...args);
        if (result.changes > 0) {
          count += 1;
          if (this.options.fts) {
            this.#index(ns, key, type === 'buffer' ? undefined : JSON.parse(payload.toString('utf8')), type, sealed.codec);
          }
        } else {
          skipped += 1;
        }
      };
      if (format === 'ndjson' || format === 'jsonl') {
        this.#readLines(from, feed);
      } else {
        const text = fs.readFileSync(from, 'utf8');
        const records = format === 'json' ? this.#jsonRecords(text) : this.#csvRecords(text);
        records.forEach((record, index) => {
          bodyRows += 1;
          feed(JSON.stringify(record), index + 1);
        });
      }
      if (footer !== null) {
        const rows = digest.digest('hex');
        if (Number(footer.rows) !== bodyRows || String(footer.sha256) !== rows) {
          throw new QeedError('The export file does not match its checksum', 'QEED_INTEGRITY', { reason: 'checksum', rows: bodyRows });
        }
      }
    });
    this.database.guard(apply);
    this.#invalidateNamespace(forcedNamespace ?? undefined);
    const report = { count, skipped, verified: footer !== null, durationMs: this.#now() - started };
    this.#debug('import', 'rows imported', { count: report.count, skipped: report.skipped, verified: report.verified });
    this.metrics.increment('import', count);
    this.events.emit('import', report);
    return report;
  }

  transaction(callback) {
    this.#assertOpen();
    const result = this.transactions.run(callback);
    this.metrics.increment('transaction');
    return result;
  }

  query(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'query', METHOD_OPTIONS.query);
    return new QueryBuilder(this.database, this.#ns(options), {
      ...options,
      redact: (key) => this.#redactKey(key),
      opaque: this.codec.opaque,
      handle: this,
      now: () => this.#now(),
      decode: (type, codec, payload) => this.#decode(type, codec, payload)
    });
  }

  view(name, predicate, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'view', METHOD_OPTIONS.view);
    return this.viewManager.create(name, predicate, options);
  }

  views() {
    this.#assertOpen();
    return this.viewManager.list();
  }

  dropView(name) {
    this.#assertOpen();
    return this.viewManager.drop(name);
  }

  on(event, listener) {
    this.events.on(event, listener);
    return this;
  }

  off(event, listener) {
    this.events.off(event, listener);
    return this;
  }

  once(event, listener) {
    this.events.once(event, listener);
    return this;
  }

  watch(pattern, listener, options = {}) {
    options = optionsObject(options, 'watch', METHOD_OPTIONS.watch);
    const namespace = options.namespace === undefined ? null : validateNamespace(options.namespace);
    return this.events.watch(pattern, listener, { namespace });
  }

  setIf(key, expected, value, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'setIf', METHOD_OPTIONS.setIf);
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    this.schema.check(key, value, ns);
    const ttl = validateTtl(options.ttl);
    const encoded = this.#encode(value, options);
    const metaText = this.#metaText(options.meta);
    const check = typeof expected === 'function'
      ? (current) => expected(current) === true
      : expected === undefined || expected === MISSING
        ? (current) => current === undefined
        : (current) => deepEqual(current, expected);
    return this.#mutate(() => {
      const existing = this.#row(ns, key, { fresh: true });
      const current = existing ? this.#value(existing) : undefined;
      if (!check(current)) return false;
      const expiresAt = ttl === null ? null : this.#now() + ttl;
      this.#persist(ns, key, encoded, expiresAt, metaText, existing, value);
      return true;
    });
  }

  mget(keys, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'mget', METHOD_OPTIONS.mget);
    if (!Array.isArray(keys)) throw new ValidationError('mget needs an array of keys');
    if (keys.length > 100_000) throw new ValidationError('mget accepts at most 100000 keys');
    const ns = this.#ns(options);
    const out = new Array(keys.length).fill(undefined);
    const now = this.#now();
    const chunk = 400;
    for (let start = 0; start < keys.length; start += chunk) {
      const slice = keys.slice(start, start + chunk);
      for (const key of slice) validateKey(key);
      const placeholders = slice.map(() => '?').join(', ');
      const sql = `SELECT key, value, type, codec, meta, expires_at, created_at, updated_at FROM qeed WHERE namespace = ? AND key IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ?)`;
      const columns = this.database.features.codec ? sql : sql.replace('type, codec,', 'type, NULL AS codec,');
      const rows = this.database.guard(() => this.database.db.prepare(columns).all(ns, ...slice, now));
      const found = new Map(rows.map((row) => [row.key, row]));
      for (let index = 0; index < slice.length; index += 1) {
        const row = found.get(slice[index]);
        if (!row) continue;
        out[start + index] = this.#decode(row.type, row.codec, row.value);
        this.cache.set(ns, row.key, {
          type: row.type,
          payload: row.value,
          codec: row.codec ?? null,
          meta: row.meta,
          expiresAt: row.expires_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        });
      }
    }
    this.metrics.increment('mget', keys.length);
    return out;
  }

  mset(entries, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'mset', METHOD_OPTIONS.mset);
    const list = parseEntries(entries, 'mset');
    const chunkSize = options.chunkSize === undefined
      ? null
      : validateInteger(options.chunkSize, 'chunkSize', { min: 1, max: 1_000_000 });
    const perEntry = { ...options };
    delete perEntry.chunkSize;
    const results = [];
    if (chunkSize === null) {
      this.#mutate(() => {
        for (const entry of list) {
          results.push(this.set(entry.key, entry.value, { ...perEntry, ...entry.options }));
        }
      });
      return results;
    }
    for (let start = 0; start < list.length; start += chunkSize) {
      const chunk = list.slice(start, start + chunkSize);
      this.#mutate(() => {
        for (const entry of chunk) {
          results.push(this.set(entry.key, entry.value, { ...perEntry, ...entry.options }));
        }
      }, 'mset');
    }
    return results;
  }

  expiring(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'expiring', METHOD_OPTIONS.expiring);
    const withinMs = options.withinMs === undefined
      ? Number.MAX_SAFE_INTEGER
      : validateInteger(options.withinMs, 'withinMs', { min: 0, max: 10 * 365 * 24 * 60 * 60 * 1000 });
    const limit = options.limit === undefined ? 100 : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const now = this.#now();
    const cutoff = now + withinMs;
    const rows = this.database.guard(() => (ns === null
      ? this.database.statements.expiringAll.all(cutoff, now, limit)
      : this.database.statements.expiringNs.all(ns, cutoff, now, limit)));
    return rows.map((row) => ({
      key: row.key,
      namespace: row.namespace,
      expiresAt: row.expires_at,
      inMs: row.expires_at - now
    }));
  }

  migrate(name, run) {
    this.#assertOpen();
    this.#assertWritable();
    if (typeof name !== 'string' || name.length === 0) throw new ValidationError('migrate needs a name');
    if (typeof run !== 'function') throw new ValidationError('migrate needs a function to run');
    if (isAsyncFunction(run)) throw new ValidationError('migrate needs a synchronous function; an async one would write after the transaction closed');
    const namespace = 'qeed_migrations';
    const key = name;
    return this.transaction(() => {
      if (this.get(key, { namespace }) !== undefined) return { name, applied: false };
      const result = run();
      if (result && typeof result.then === 'function') {
        throw new ValidationError('migrate needs a synchronous function');
      }
      const seq = this.query().namespaces([namespace]).count() + 1;
      this.set(key, { appliedAt: this.#now(), seq }, { namespace });
      return { name, applied: true };
    });
  }

  migrations() {
    this.#assertOpen();
    const namespace = 'qeed_migrations';
    const rows = this.query().namespaces([namespace]).get();
    return rows
      .map((row) => ({
        name: row.key,
        appliedAt: row.value && row.value.appliedAt ? row.value.appliedAt : null,
        seq: row.value && typeof row.value.seq === 'number' ? row.value.seq : 0
      }))
      .sort((left, right) => left.seq - right.seq || left.name.localeCompare(right.name))
      .map(({ name, appliedAt }) => ({ name, appliedAt }));
  }

  assertNoWrite(fn) {
    this.#assertOpen();
    if (typeof fn !== 'function') throw new ValidationError('assertNoWrite needs a function');
    const writes = [];
    const stop = this.events.tap((type, payload) => {
      if (type === 'set' || type === 'delete' || type === 'clear' || type === 'expire' || type === 'import' || type === 'restore' || type === 'bulk') {
        writes.push(payload && payload.key !== undefined ? { type, key: payload.key } : { type });
      }
    });
    try {
      const result = fn();
      if (result && typeof result.then === 'function') {
        throw new ValidationError('assertNoWrite needs a synchronous function');
      }
      if (writes.length > 0) {
        throw new QeedError(`Expected no writes, but ${writes.length} happened`, 'QEED_UNEXPECTED_WRITE', { writes });
      }
      return result;
    } finally {
      stop();
    }
  }

  seed(fixtures, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'seed', METHOD_OPTIONS.seed);
    const entries = [];
    const namespaces = [];
    const add = (namespace, key, value, extra) => {
      if (!namespaces.includes(namespace)) namespaces.push(namespace);
      this.#enforcePolicy(namespace, key);
      entries.push({ key, value, options: { namespace, ...extra } });
    };
    if (Array.isArray(fixtures)) {
      for (const row of fixtures) {
        if (row === null || typeof row !== 'object') throw new ValidationError('seed rows must be objects with a key and a value');
        if (row.key === undefined) throw new ValidationError('seed rows need a key');
        const extra = {};
        if (row.meta !== undefined) extra.meta = row.meta;
        if (row.ttl !== undefined) extra.ttl = row.ttl;
        add(validateNamespace(row.namespace === undefined ? this.#ns(options) : row.namespace), row.key, row.value, extra);
      }
    } else if (fixtures !== null && typeof fixtures === 'object' && !Buffer.isBuffer(fixtures)) {
      for (const [namespace, rows] of Object.entries(fixtures)) {
        const name = validateNamespace(namespace);
        if (rows === null || typeof rows !== 'object' || Array.isArray(rows)) {
          throw new ValidationError(`seed fixtures for "${namespace}" must be an object of key to value`);
        }
        for (const [key, value] of Object.entries(rows)) add(name, key, value, {});
      }
    } else {
      throw new ValidationError('seed needs an object of namespace to key/value pairs, or an array of rows');
    }
    if (entries.length === 0) return { count: 0, skipped: 0, namespaces: [], mode: 'bulk' };
    const report = this.bulkLoad(entries, options);
    return { count: report.count, skipped: report.skipped, namespaces, mode: report.mode };
  }

  bulkLoad(entries, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'bulkLoad', METHOD_OPTIONS.bulkLoad);
    const list = parseEntries(entries, 'bulkLoad');
    const started = this.#now();
    const overwrite = options.overwrite !== false;
    const exact = this.options.maxNamespaceBytes > 0 || this.options.history === true;
    const statements = this.database.statements;
    let count = 0;
    let skipped = 0;
    this.#mutate(() => {
      for (const entry of list) {
        const merged = { ...options, ...entry.options };
        if (exact) {
          this.set(entry.key, entry.value, merged);
          count += 1;
          continue;
        }
        validateKey(entry.key);
        const ns = this.#ns(merged);
        this.#enforcePolicy(ns, entry.key);
        this.#chargeWrite();
        const ttl = validateTtl(merged.ttl);
        this.schema.check(entry.key, entry.value, ns);
        const encoded = this.#encode(entry.value, merged);
        const metaText = this.#metaText(merged.meta);
        const now = this.#now();
        const expiresAt = ttl === null ? null : now + ttl;
        const args = [ns, entry.key, encoded.payload, encoded.type];
        if (this.database.features.codec) args.push(encoded.codec);
        args.push(metaText, expiresAt, now, now);
        const statement = overwrite ? statements.upsertRow : statements.insertIgnoreRow;
        const result = this.database.guard(() => statement.run(...args));
        if (result.changes === 0) {
          skipped += 1;
          continue;
        }
        count += 1;
        this.metrics.increment('set');
        this.#invalidate(ns, entry.key);
        this.#clearTombstone(ns, entry.key);
        this.#log(ns, entry.key, 'set', now);
        this.#index(ns, entry.key, entry.value, encoded.type, encoded.codec);
        this.#evict(ns, entry.key);
      }
    });
    const durationMs = this.#now() - started;
    this.events.emit('bulk', { namespace: this.#ns(options), count, skipped, mode: exact ? 'set' : 'bulk', durationMs });
    return { count, skipped, mode: exact ? 'set' : 'bulk', durationMs };
  }

  batch(operations) {
    this.#assertOpen();
    if (!Array.isArray(operations)) throw new ValidationError('batch needs an array of operations');
    const results = [];
    this.#mutate(() => {
      for (const operation of operations) {
        if (operation === null || typeof operation !== 'object') throw new ValidationError('batch operations must be objects');
        const type = operation.type;
        const key = operation.key;
        const options = operation.options || {};
        switch (type) {
          case 'set': results.push(this.set(key, operation.value, options)); break;
          case 'delete': results.push(this.delete(key, options)); break;
          case 'inc': results.push(this.inc(key, operation.amount === undefined ? 1 : operation.amount, options)); break;
          case 'dec': results.push(this.dec(key, operation.amount === undefined ? 1 : operation.amount, options)); break;
          case 'push': results.push(this.push(key, operation.value, options)); break;
          case 'pull': results.push(this.pull(key, operation.value, options)); break;
          case 'merge': results.push(this.merge(key, operation.value, options)); break;
          case 'update': results.push(this.update(key, operation.value, options)); break;
          case 'ensure': results.push(this.ensure(key, operation.value, options)); break;
          default: throw new ValidationError(`batch does not know the operation "${String(type)}"`);
        }
      }
    });
    return results;
  }

  many(operations) {
    return this.batch(operations);
  }

  async *iterate(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'iterate', METHOD_OPTIONS.iterate);
    const ns = this.#ns(options);
    const batchSize = options.batchSize === undefined ? 100 : validateInteger(options.batchSize, 'batchSize', { min: 1, max: 10_000 });
    const limit = options.limit === undefined ? Infinity : validateInteger(options.limit, 'limit', { min: 1 });
    const prefix = options.prefix === undefined ? null : validatePattern(options.prefix);
    const reverse = options.reverse === true;
    const columns = this.database.features.codec
      ? 'key, value, type, codec, meta, expires_at, created_at, updated_at'
      : 'key, value, type, NULL AS codec, meta, expires_at, created_at, updated_at';
    const filters = ['namespace = ?', '(expires_at IS NULL OR expires_at > ?)'];
    if (prefix !== null) filters.push('key GLOB ?');
    const order = reverse ? 'DESC' : 'ASC';
    const first = this.database.db.prepare(
      `SELECT ${columns} FROM qeed WHERE ${filters.join(' AND ')} ORDER BY key ${order} LIMIT ?`
    );
    const next = this.database.db.prepare(
      `SELECT ${columns} FROM qeed WHERE ${filters.join(' AND ')} AND key ${reverse ? '<' : '>'} ? ORDER BY key ${order} LIMIT ?`
    );
    const base = [ns, this.#now()];
    if (prefix !== null) base.push(`${escapeGlob(prefix)}*`);
    let produced = 0;
    let cursor = null;
    for (;;) {
      if (produced >= limit) return;
      const take = Math.min(batchSize, limit - produced);
      const rows = this.database.guard(() => (cursor === null ? first.all(...base, take) : next.all(...base, cursor, take)));
      if (rows.length === 0) return;
      for (const row of rows) {
        yield [row.key, this.#decode(row.type, row.codec, row.value)];
        produced += 1;
        if (produced >= limit) return;
      }
      cursor = rows[rows.length - 1].key;
      if (rows.length < take) return;
    }
  }

  changes(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'changes', METHOD_OPTIONS.changes);
    if (!this.database.features.change) throw new QeedError('This database has no change log; open it writable once to migrate it', 'QEED_SCHEMA');
    const since = options.since === undefined ? 0 : validateInteger(options.since, 'since', { min: 0 });
    const limit = options.limit === undefined ? 500 : validateInteger(options.limit, 'limit', { min: 1, max: 10_000 });
    return this.database.guard(() => this.database.statements.changeSince.all(since, limit))
      .map((row) => ({ seq: row.seq, namespace: row.namespace, key: this.#redactKey(row.key), op: row.op, ts: row.ts }));
  }

  changeSequence() {
    if (!this.database.features.change) return 0;
    return this.database.guard(() => this.database.statements.changeMax.get()).seq;
  }

  history(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'history', METHOD_OPTIONS.history);
    validateKey(key);
    if (!this.options.history) throw new QeedError('History is off for this handle; open it with { history: true }', 'QEED_UNSUPPORTED');
    const ns = this.#ns(options);
    return this.historyManager.list(ns, key, options.limit === undefined ? 20 : options.limit);
  }

  revert(key, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'revert', METHOD_OPTIONS.revert);
    validateKey(key);
    this.#assertWritable();
    if (!this.options.history) throw new QeedError('History is off for this handle; open it with { history: true }', 'QEED_UNSUPPORTED');
    const ns = this.#ns(options);
    return this.#mutate(() => {
      const versions = this.historyManager.list(ns, key, options.seq === undefined ? 1 : 1000);
      const target = options.seq === undefined
        ? versions[0]
        : versions.find((version) => version.seq === options.seq);
      if (!target || target.value === undefined) return false;
      const existing = this.#row(ns, key, { fresh: true });
      const encoded = this.#encode(target.value, options);
      const expiresAt = options.ttl === undefined ? target.expiresAt : this.#expiry(options.ttl);
      this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing, target.value, 'revert');
      return true;
    });
  }

  at(timestamp, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'at', METHOD_OPTIONS.at);
    if (!this.options.history) throw new QeedError('History is off for this handle; open it with { history: true }', 'QEED_UNSUPPORTED');
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      throw new ValidationError('at needs a timestamp in epoch milliseconds');
    }
    const ns = this.#ns(options);
    const limit = options.limit === undefined ? 10_000 : validateInteger(options.limit, 'limit', { min: 1, max: 1_000_000 });
    const keys = new Set(this.historyManager.keysAt(ns, timestamp));
    for (const key of this._rawKeys({ namespace: ns })) {
      keys.add(key);
      if (keys.size >= limit) break;
    }
    const snapshot = {};
    for (const key of keys) {
      if (Object.keys(snapshot).length >= limit) break;
      const version = this.historyManager.at(ns, key, timestamp);
      if (version) {
        if (version.value !== undefined) snapshot[key] = version.value;
        continue;
      }
      const row = this.#row(ns, key);
      if (!row || row.createdAt > timestamp) continue;
      snapshot[key] = this.#value(row);
    }
    return snapshot;
  }

  acquireLock(name, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'acquireLock', METHOD_OPTIONS.acquireLock);
    this.metrics.increment('lock.acquire');
    return this.lockManager.acquire(name, options);
  }

  releaseLock(name, token) {
    this.#assertOpen();
    this.#assertWritable();
    const released = this.lockManager.release(name, token);
    if (released) this.metrics.increment('lock.release');
    return released;
  }

  renewLock(name, token, ttl) {
    this.#assertOpen();
    this.#assertWritable();
    return this.lockManager.renew(name, token, ttl);
  }

  locks() {
    this.#assertOpen();
    return this.lockManager.list();
  }

  purgeLocks(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'purgeLocks', METHOD_OPTIONS.purgeLocks);
    const olderThanMs = options.olderThanMs === undefined ? options.windowMs : options.olderThanMs;
    if (olderThanMs !== undefined) validateInteger(olderThanMs, 'olderThanMs', { min: 0 });
    return this.lockManager.purge(Date.now() - (olderThanMs === undefined ? 0 : olderThanMs));
  }

  withLock(name, callback, options = {}) {
    options = optionsObject(options, 'withLock', METHOD_OPTIONS.withLock);
    if (typeof callback !== 'function') throw new ValidationError('withLock needs a callback');
    const wait = options.wait === undefined ? 0 : validateInteger(options.wait, 'wait', { min: 0, max: 60_000 });
    const lockOptions = { ...options };
    delete lockOptions.wait;
    const deadline = this.#now() + wait;
    let lock = this.acquireLock(name, lockOptions);
    while (lock === null && this.#now() < deadline) {
      waitSync(Math.min(10, Math.max(1, deadline - this.#now())));
      lock = this.acquireLock(name, lockOptions);
    }
    if (lock === null) throw new LockError(`Lock "${name}" is held by another holder`, { name });
    try {
      return callback();
    } finally {
      this.releaseLock(name, lock.token);
    }
  }

  search(text, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'search', METHOD_OPTIONS.search);
    const found = this.searchIndex.search(text, options);
    const now = this.#now();
    const live = found.filter((hit) => {
      const row = this.database.statements.selectRow.get(hit.namespace === undefined ? this.namespace : hit.namespace, hit.key);
      return row !== undefined && row !== null && (row.expires_at === null || row.expires_at === undefined || row.expires_at > now);
    });
    if (options.withValues === true) {
      for (const hit of live) {
        hit.value = this.get(hit.key, { namespace: hit.namespace });
      }
    }
    const hits = live.map((hit) => ({ ...hit, key: this.#redactKey(hit.key) }));
    this.metrics.increment('search');
    return hits;
  }

  rebuildSearchIndex() {
    this.#assertOpen();
    this.#assertWritable();
    if (!this.searchIndex.available) throw new SearchError('This database has no full text index table');
    const started = this.#now();
    const statements = this.database.statements;
    const columns = this.database.features.codec
      ? 'namespace, key, value, type, codec'
      : 'namespace, key, value, type, NULL AS codec';
    const rows = this.database.guard(() => this.database.db.prepare(`SELECT ${columns} FROM qeed WHERE expires_at IS NULL OR expires_at > ?`).all(this.#now()));
    let indexed = 0;
    this.#mutate(() => {
      statements.ftsClear.run();
      for (const row of rows) {
        if (row.type !== 'json' && row.type !== 'jsonb') continue;
        if (row.codec !== null && row.codec !== undefined && String(row.codec).includes('aes')) continue;
        let value;
        try {
          value = this.#decode(row.type, row.codec, row.value);
        } catch {
          continue;
        }
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        statements.ftsInsert.run(row.namespace, row.key, text);
        indexed += 1;
      }
    });
    return { indexed, durationMs: this.#now() - started };
  }

  createMetaIndex(field) {
    this.#assertOpen();
    this.#assertWritable();
    const name = validateField(field);
    const index = `idx_qeed_meta_${name.split('.').join('_').toLowerCase()}`;
    if (!/^[a-z0-9_]+$/.test(index)) throw new ValidationError('Meta index name could not be derived from the field');
    const exists = this.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").get(index);
    this.database.guard(() => this.database.db.exec(`CREATE INDEX IF NOT EXISTS ${index} ON qeed (json_extract(meta, '${jsonPath(name)}'))`));
    return { name: index, field: name, created: !exists };
  }

  dropMetaIndex(field) {
    this.#assertOpen();
    this.#assertWritable();
    const name = validateField(field);
    const index = `idx_qeed_meta_${name.split('.').join('_').toLowerCase()}`;
    const exists = this.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").get(index);
    if (!exists) return false;
    this.database.guard(() => this.database.db.exec(`DROP INDEX ${index}`));
    return true;
  }

  indexes() {
    this.#assertOpen();
    return this.database.db.prepare("SELECT name, tbl_name AS owner_table, sql FROM sqlite_master WHERE type = 'index' ORDER BY name").all()
      .map((row) => ({ name: row.name, table: row.owner_table, sql: row.sql ?? null }));
  }

  verify(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'verify', METHOD_OPTIONS.verify);
    return this.integrity.verify(options);
  }

  repair(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'repair', METHOD_OPTIONS.repair);
    if (options.readonly !== true) this.#assertWritable();
    return this.integrity.repair(options);
  }

  use(plugin) {
    this.#assertOpen();
    if (plugin === null || typeof plugin !== 'object') {
      throw new ValidationError('use needs a plugin object with a name and an install function');
    }
    const name = plugin.name;
    if (typeof name !== 'string' || name.trim() === '') {
      throw new ValidationError('A plugin needs a name');
    }
    if (typeof plugin.install !== 'function') {
      throw new ValidationError(`Plugin "${name}" needs an install function`);
    }
    if (this.pluginNames.has(name)) {
      throw new QeedError(`Plugin "${name}" is already installed`, 'QEED_EXISTS', { plugin: name });
    }
    plugin.install(this);
    this.pluginNames.add(name);
    return this;
  }

  plugins() {
    this.#assertOpen();
    return [...this.pluginNames];
  }

  defineSchema(pattern, validator) {
    this.schema.define(pattern, validator);
    return this;
  }

  removeSchema(pattern) {
    return this.schema.remove(pattern);
  }

  defineKeySchema(pattern, types) {
    this.schema.defineKey(pattern, types);
    return this;
  }

  removeKeySchema(pattern) {
    return this.schema.removeKey(pattern);
  }

  keySchemas() {
    return this.schema.keySchemas();
  }

  validate(key, value, options = {}) {
    options = optionsObject(options, 'validate', METHOD_OPTIONS.validate);
    validateKey(key);
    this.schema.check(key, value, this.#ns(options));
    return true;
  }

  watchShared(pattern, listener, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'watchShared', METHOD_OPTIONS.watchShared);
    if (typeof pattern !== 'string' || pattern.length === 0) {
      throw new ValidationError('Watch pattern must be a non-empty string');
    }
    if (typeof listener !== 'function') throw new ValidationError('Watch listener must be a function');
    if (!this.database.features.change) {
      throw new QeedError('Cross process watch needs the change log table; open the database writable once to migrate it', 'QEED_SCHEMA');
    }
    const namespace = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const interval = options.interval === undefined ? 250 : validateInteger(options.interval, 'interval', { min: 20, max: 60_000 });
    let cursor = options.since === undefined ? this.changeSequence() : validateInteger(options.since, 'since', { min: 0 });
    let stopped = false;
    const timer = setInterval(() => {
      if (stopped) return;
      let entries;
      try {
        entries = this.changes({ since: cursor, limit: 1000 });
      } catch (error) {
        this.events.emit('error', error);
        return;
      }
      for (const entry of entries) {
        cursor = entry.seq;
        if (namespace !== null && entry.namespace !== namespace) continue;
        if (!matchGlob(pattern, entry.key)) continue;
        try {
          listener(entry);
        } catch (error) {
          this.events.emit('error', error);
        }
      }
    }, interval);
    if (typeof timer.unref === 'function') timer.unref();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  liveQuery(source, listener, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'liveQuery', METHOD_OPTIONS.liveQuery);
    if (typeof listener !== 'function') throw new ValidationError('liveQuery needs a listener function');
    if (typeof source !== 'function' && (source === null || typeof source !== 'object' || typeof source.get !== 'function')) {
      throw new ValidationError('liveQuery needs a function or an object with a get() method as its source, otherwise the value can never change');
    }
    const run = typeof source === 'function' ? source : () => source.get();
    const poll = options.poll === undefined ? 0 : validateInteger(options.poll, 'poll', { min: 20, max: 600_000 });
    let last = run();
    let stopped = false;
    let scheduled = false;
    const stopPoll = poll > 0
      ? this.watchShared('*', () => schedule(), { interval: poll })
      : () => {};
    const events = ['set', 'delete', 'clear', 'expire'];
    const refresh = () => {
      if (stopped) return;
      let next;
      try {
        next = run();
      } catch (error) {
        this.events.emit('error', error);
        return;
      }
      if (deepEqual(next, last)) return;
      const previous = last;
      last = next;
      try {
        listener(next, previous);
      } catch (error) {
        this.events.emit('error', error);
      }
    };
    const schedule = () => {
      if (stopped || scheduled) return;
      scheduled = true;
      setImmediate(() => {
        scheduled = false;
        refresh();
      });
    };
    for (const event of events) this.on(event, schedule);
    if (options.immediate === true) listener(last, undefined);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      for (const event of events) this.off(event, schedule);
      stopPoll();
    };
    return { stop, refresh };
  }

  listen(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'listen', METHOD_OPTIONS.listen);
    const { createServer } = require('./server');
    const running = createServer(this, options);
    this.metrics.increment('listen');
    return running;
  }

  queue(name, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'queue', METHOD_OPTIONS.queue);
    const { Queue } = require('./managers/queue');
    return new Queue(this, name, options);
  }

  memory(name, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'memory', METHOD_OPTIONS.memory);
    const { Memory } = require('./managers/memory');
    return new Memory(this, name, options);
  }

  cluster(name, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'cluster', METHOD_OPTIONS.cluster);
    const { Cluster } = require('./managers/cluster');
    return new Cluster(this, name, options);
  }

  vectors(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'vectors', METHOD_OPTIONS.vectors);
    const { Vectors } = require('./managers/vectors');
    return new Vectors(this, options);
  }

  branch(name, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'branch', METHOD_OPTIONS.branch);
    if (this.database.file === ':memory:') throw new QeedError('In-memory databases cannot be branched', 'QEED_UNSUPPORTED');
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
      throw new ValidationError('Branch name must be 1-64 characters of letters, digits, dot, underscore or hyphen');
    }
    const directory = path.join(path.dirname(this.database.file), '.qeed-branches');
    const target = path.join(directory, `${path.basename(this.database.file)}.${name}.sqlite`);
    const report = this.backup(target, { overwrite: options.overwrite === true });
    const keys = this.database.db.prepare('SELECT namespace, key FROM qeed').all()
      .map((row) => `${row.namespace}\u0000${row.key}`);
    this.database.guard(() => fs.writeFileSync(`${target}.keys.json`, JSON.stringify({ createdAt: this.#now(), keys }), 'utf8'));
    this.metrics.increment('branch');
    return { name, path: report.path, size: report.size, keys: this.stats().keys };
  }

  #branchSnapshot(target) {
    const file = `${target}.keys.json`;
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return new Set(Array.isArray(parsed.keys) ? parsed.keys : []);
    } catch {
      return null;
    }
  }

  #branchWrite(row, now) {
    const write = { namespace: row.namespace };
    if (row.expires_at !== null && row.expires_at !== undefined) write.ttl = Math.max(1, row.expires_at - now);
    if (row.meta !== null && row.meta !== undefined) {
      try {
        write.meta = JSON.parse(row.meta);
      } catch {
        throw new InvalidValueError('Stored meta is not valid JSON');
      }
    }
    return write;
  }

  mergeBranch(name, options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    options = optionsObject(options, 'mergeBranch', METHOD_OPTIONS.mergeBranch);
    if (this.database.file === ':memory:') throw new QeedError('In-memory databases have no branches', 'QEED_UNSUPPORTED');
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
      throw new ValidationError('Branch name must be 1-64 characters of letters, digits, dot, underscore or hyphen');
    }
    const strategy = options.strategy === undefined ? 'newest' : options.strategy;
    if (!['newest', 'branch', 'ours'].includes(strategy)) {
      throw new ValidationError("strategy must be 'newest', 'branch' or 'ours'");
    }
    const directory = path.join(path.dirname(this.database.file), '.qeed-branches');
    const target = path.join(directory, `${path.basename(this.database.file)}.${name}.sqlite`);
    if (!fs.existsSync(target)) throw new QeedError('No branch with that name', 'QEED_NOT_FOUND', { branch: name });
    const started = this.#now();
    const source = new BetterSqlite3(target, { readonly: true });
    const report = { branch: name, strategy, scanned: 0, added: 0, updated: 0, kept: 0, skipped: 0, deleted: 0, conflicts: [] };
    const snapshot = this.#branchSnapshot(target);
    const readd = options.readd === true;
    const dryRun = options.dryRun === true;
    try {
      const rows = source.prepare('SELECT namespace, key, value, type, codec, meta, expires_at, updated_at FROM qeed').all();
      report.scanned = rows.length;
      const now = this.#now();
      for (const row of rows) {
        if (row.expires_at !== null && row.expires_at <= now) {
          report.skipped += 1;
          continue;
        }
        const theirs = this.#decode(row.type, row.codec, row.value);
        const current = this.database.statements.selectRow.get(row.namespace, row.key);
        const mine = current && (current.expires_at === null || current.expires_at > now)
          ? this.#decode(current.type, current.codec, current.value)
          : undefined;
        if (mine === undefined) {
          const known = snapshot === null ? false : snapshot.has(`${row.namespace}\u0000${row.key}`);
          if (known && !readd) {
            report.deleted += 1;
            report.conflicts.push({ namespace: row.namespace, key: row.key, winner: 'ours', reason: 'deleted here since the branch was made' });
            continue;
          }
          if (!dryRun) this.set(row.key, theirs, this.#branchWrite(row, now));
          report.added += 1;
          continue;
        }
        if (JSON.stringify(mine) === JSON.stringify(theirs)) {
          report.kept += 1;
          continue;
        }
        const takeTheirs = strategy === 'branch' || (strategy === 'newest' && row.updated_at > current.updated_at);
        if (takeTheirs) {
          if (!dryRun) this.set(row.key, theirs, this.#branchWrite(row, now));
          report.updated += 1;
          report.conflicts.push({ namespace: row.namespace, key: row.key, winner: 'branch' });
          continue;
        }
        report.kept += 1;
        if (row.updated_at > current.updated_at) report.conflicts.push({ namespace: row.namespace, key: row.key, winner: 'ours' });
      }
      const tombstoneTable = source.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'qeed_tombstones'").get();
      if (tombstoneTable && tombstoneTable.count > 0) {
        for (const tomb of source.prepare('SELECT namespace, key, deleted_at FROM qeed_tombstones ORDER BY deleted_at').all()) {
          const current = this.database.statements.selectRow.get(tomb.namespace, tomb.key);
          if (!current) {
            report.skipped += 1;
            continue;
          }
          if (current.updated_at > tomb.deleted_at) {
            report.kept += 1;
            report.conflicts.push({ namespace: tomb.namespace, key: tomb.key, winner: 'ours', reason: 'written here after the branch deleted it' });
            continue;
          }
          if (!dryRun) this.delete(tomb.key, { namespace: tomb.namespace });
          report.deleted += 1;
        }
      }
    } finally {
      source.close();
    }
    report.durationMs = this.#now() - started;
    this.metrics.increment('branch.merge');
    return report;
  }

  branches() {
    this.#assertOpen();
    if (this.database.file === ':memory:') return [];
    const directory = path.join(path.dirname(this.database.file), '.qeed-branches');
    const prefix = `${path.basename(this.database.file)}.`;
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory)
      .filter((entry) => entry.startsWith(prefix) && entry.endsWith('.sqlite'))
      .map((entry) => {
        const file = path.join(directory, entry);
        const info = fs.statSync(file);
        return {
          name: entry.slice(prefix.length, -'.sqlite'.length),
          path: file,
          size: info.size,
          modifiedAt: info.mtimeMs
        };
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  checkout(name) {
    this.#assertOpen();
    this.#assertWritable();
    const found = this.branches().find((branch) => branch.name === name);
    if (!found) throw new QeedError(`No branch named "${name}"`, 'QEED_UNSUPPORTED');
    const report = this.restore(found.path);
    this.metrics.increment('checkout');
    return report;
  }

  dropBranch(name) {
    this.#assertOpen();
    const found = this.branches().find((branch) => branch.name === name);
    if (!found) return false;
    const sidecar = `${found.path}.keys.json`;
    try {
      if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
    } catch {
      throw new QeedError('The branch copy could not be deleted', 'QEED_IO');
    }
    try {
      fs.rmSync(found.path, { force: true });
    } catch {
      throw new QeedError('The branch copy could not be deleted', 'QEED_IO');
    }
    return true;
  }

  backupRotating(directory, options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'backupRotating', METHOD_OPTIONS.backupRotating);
    if (typeof directory === 'string' && directory !== '') this.#confine(directory);
    if (typeof directory !== 'string' || directory.length === 0) {
      throw new ValidationError('backupRotating needs a directory');
    }
    const keep = options.keep === undefined ? 7 : validateInteger(options.keep, 'keep', { min: 1, max: 1000 });
    const prefix = options.prefix === undefined
      ? path.basename(this.database.file).replace(/\.sqlite$/, '')
      : String(options.prefix);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(directory, `${prefix}-${stamp}.sqlite`);
    const report = this.backup(target, { overwrite: true });
    const copies = fs.readdirSync(directory)
      .filter((entry) => entry.startsWith(`${prefix}-`) && entry.endsWith('.sqlite'))
      .map((entry) => path.join(directory, entry))
      .sort();
    const removed = copies.length > keep ? copies.slice(0, copies.length - keep) : [];
    for (const file of removed) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        throw new QeedError('An old backup copy could not be deleted', 'QEED_IO');
      }
    }
    this.metrics.increment('backup.rotate');
    return { path: report.path, kept: copies.length - removed.length, removed };
  }

  crdt(options = {}) {
    this.#assertOpen();
    options = optionsObject(options, 'crdt', METHOD_OPTIONS.crdt);
    const { Crdt } = require('./managers/crdt');
    const confine = (destination) => this.#confine(destination);
    return new Crdt(this, { ...options, confine });
  }

  close() {
    this.#debug('close', 'database closing', { file: this.database.file });
    if (this.options.metricsStore === true && this.database.db.open === true) {
      try {
        this.flushMetrics();
      } catch (error) {
        this.#debug('close', 'metrics flush failed', { message: error && error.message ? error.message : String(error) });
      }
    }
    if (this.viewManager !== undefined) this.viewManager.closeAll();
    this.database.close();
    if (this.fileLock !== null) {
      this.fileLock.release();
      this.fileLock = null;
      this.fileIdentity = null;
    }
    releaseCache(this.cacheId, this.cache, this.caches);
    this.transactions.reset();
    this.events.removeAll();
    return true;
  }
}

const COUNTED = Symbol('qeed.countedError');

for (const name of Object.getOwnPropertyNames(Qeed.prototype)) {
  if (name === 'constructor' || name.startsWith('_')) continue;
  const descriptor = Object.getOwnPropertyDescriptor(Qeed.prototype, name);
  if (!descriptor || typeof descriptor.value !== 'function') continue;
  const original = descriptor.value;
  Object.defineProperty(Qeed.prototype, name, {
    ...descriptor,
    value: function counted(...args) {
      const options = this && this.options ? this.options : null;
      const spanHook = options && typeof options.onSpan === 'function' ? options.onSpan : null;
      const context = name === 'withTrace';
      const tracking = !context && options !== null && (options.slowOpMs > 0 || spanHook !== null) && (this.slowOpDepth || 0) === 0;
      if (!tracking) {
        try {
          return original.apply(this, args);
        } catch (error) {
          if (error && typeof error.code === 'string' && error[COUNTED] !== true) {
            error[COUNTED] = true;
            if (this.metrics) this.metrics.increment(`error.${error.code}`);
          }
          throw error;
        }
      }
      this.slowOpDepth = 1;
      const startedAt = Date.now();
      const started = process.hrtime.bigint();
      let failure = null;
      try {
        return original.apply(this, args);
      } catch (error) {
        failure = error;
        if (error && typeof error.code === 'string' && error[COUNTED] !== true) {
          error[COUNTED] = true;
          if (this.metrics) this.metrics.increment(`error.${error.code}`);
        }
        throw error;
      } finally {
        this.slowOpDepth = 0;
        const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        if (options.slowOpMs > 0) this._slowOp(name, durationMs);
        if (spanHook !== null) this._span(spanHook, name, startedAt, durationMs, failure);
      }
    }
  });
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (char === '\r') continue;
    if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function parseCsvValue(text) {
  if (text === undefined) return null;
  const trimmed = String(text).trim();
  if (trimmed === '') return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

module.exports = Qeed;
module.exports.Qeed = Qeed;
module.exports.MISSING = MISSING;
module.exports.validators = validators;
module.exports.keyTemplate = (pattern, types) => createKeyTemplate(pattern, types);
module.exports.errors = {
  QeedError,
  InvalidKeyError,
  InvalidValueError,
  ValidationError,
  TransactionError,
  QueryError,
  BackupError,
  CacheError,
  DecryptionError,
  LockError,
  QueueError,
  ClusterError,
  NotLeaderError,
  SearchError,
  IntegrityError,
  ServerError
};
module.exports.QeedError = QeedError;
module.exports.hashingEmbedder = require('./managers/memory').hashingEmbedder;
module.exports.InvalidKeyError = InvalidKeyError;
module.exports.InvalidValueError = InvalidValueError;
module.exports.ValidationError = ValidationError;
module.exports.TransactionError = TransactionError;
module.exports.QueryError = QueryError;
module.exports.BackupError = BackupError;
module.exports.CacheError = CacheError;
module.exports.DecryptionError = DecryptionError;
module.exports.LockError = LockError;
module.exports.QueueError = QueueError;
module.exports.ClusterError = ClusterError;
module.exports.NotLeaderError = NotLeaderError;
module.exports.SearchError = SearchError;
module.exports.IntegrityError = IntegrityError;
module.exports.ServerError = ServerError;
module.exports.version = require('../package.json').version;
module.exports.sharded = (files, options) => {
  const { ShardedQeed } = require('./shard');
  return new ShardedQeed(Qeed, files, options);
};
