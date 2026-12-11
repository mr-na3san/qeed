'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { Database, DEFAULTS, escapeGlob } = require('./core/database');
const { Cache } = require('./managers/cache');
const { Transactions } = require('./managers/transactions');
const { Backup } = require('./managers/backup');
const { Metrics } = require('./managers/metrics');
const { Events } = require('./managers/events');
const { QueryBuilder } = require('./query/builder');
const { serialize, deserialize } = require('./core/serializer');
const { assertSafe, sanitize, deepMerge, deepEqual } = require('./core/values');
const {
  QeedError,
  InvalidKeyError,
  InvalidValueError,
  ValidationError,
  TransactionError,
  QueryError,
  BackupError,
  CacheError
} = require('./core/errors');
const {
  validateKey,
  validateNamespace,
  validateTtl,
  validateInteger,
  validatePattern
} = require('./core/validator');

const OPTION_KEYS = new Set([
  'namespace',
  'maxValueSize',
  'cacheEntries',
  'cacheEnabled',
  'busyTimeout',
  'sqliteCacheSize',
  'journalMode',
  'synchronous',
  'sweeperInterval',
  'autoSweep',
  'readonly',
  'fileMustExist'
]);

// Every handle on one file shares a registry of caches, so a write through any
// handle invalidates the cached reads of every other handle in this process, even
// when one of them was opened with a different cache size or with the cache off.
const CACHE_REGISTRY = new Map();

function cachesFor(file, options) {
  const config = { enabled: options.cacheEnabled, maxEntries: options.cacheEntries };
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
  const merged = { ...DEFAULTS, ...options };
  validateNamespace(merged.namespace);
  validateInteger(merged.maxValueSize, 'maxValueSize', { min: 1 });
  validateInteger(merged.cacheEntries, 'cacheEntries', { min: 0 });
  validateInteger(merged.busyTimeout, 'busyTimeout', { min: 0 });
  if (merged.sweeperInterval !== 0) {
    validateInteger(merged.sweeperInterval, 'sweeperInterval', { min: 1000 });
  }
  if (!['wal', 'delete', 'truncate', 'persist'].includes(String(merged.journalMode).toLowerCase())) {
    throw new ValidationError('journalMode must be wal, delete, truncate or persist');
  }
  if (!['off', 'normal', 'full', 'extra'].includes(String(merged.synchronous).toLowerCase())) {
    throw new ValidationError('synchronous must be off, normal, full or extra');
  }
  return merged;
}

/**
 * A synchronous key-value store backed by SQLite.
 */
class Qeed {
  /**
   * Opens or creates a database.
   *
   * @param {string} [file=':memory:'] Path to the SQLite file, or ':memory:'.
   * @param {object} [options] Configuration options.
   * @param {string} [options.namespace='default'] Default namespace for every call.
   * @param {number} [options.maxValueSize=1048576] Maximum encoded value size in bytes.
   * @param {number} [options.cacheEntries=1000] In-memory cache entries; 0 disables the cache.
   * @param {boolean} [options.cacheEnabled=true] Turn the read cache on or off.
   * @param {number} [options.busyTimeout=5000] SQLite busy timeout in milliseconds.
   * @param {number} [options.sqliteCacheSize=-2000] SQLite page cache size pragma.
   * @param {string} [options.journalMode='wal'] Journal mode: wal, delete, truncate or persist.
   * @param {string} [options.synchronous='normal'] Synchronous pragma level.
   * @param {number} [options.sweeperInterval=60000] Expired row sweep interval in milliseconds.
   * @param {boolean} [options.autoSweep=true] Run the expiry sweeper automatically.
   * @param {boolean} [options.readonly=false] Open the database read-only.
   * @param {boolean} [options.fileMustExist=false] Fail when the file is missing.
   */
  constructor(file = ':memory:', options = {}) {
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
    const { cache, group, id } = cachesFor(file, this.options);
    this.cache = cache;
    this.caches = group;
    this.cacheId = id;
    this.database = new Database(file, this.options, { emit: (name, payload) => this.events.emit(name, payload) });
    this.transactions = new Transactions(this.database, { rollback: () => this.#invalidateNamespace() });
    this.backups = new Backup(this.database);
    this.events.on('expire', (payload) => {
      if (Array.isArray(payload.keys)) {
        for (const row of payload.keys) this.#invalidate(row.namespace, row.key);
      }
    });
  }

  // Drops one cached key from every handle on this file.
  #invalidate(ns, key) {
    for (const cache of this.caches) cache.delete(ns, key);
  }

  // Drops every cached key of a namespace (or of the whole file when ns is undefined)
  // from every handle on this file.
  #invalidateNamespace(ns) {
    for (const cache of this.caches) cache.clear(ns);
  }

  #assertOpen() {
    if (!this.database.db || !this.database.db.open) {
      throw new QeedError('Database is closed', 'QEED_CLOSED');
    }
  }

  #assertWritable() {
    if (this.options.readonly) throw new QeedError('Database is read-only', 'QEED_READONLY');
  }

  #ns(options) {
    if (options && options.namespace !== undefined) return validateNamespace(options.namespace);
    return this.namespace;
  }

  #metaText(meta) {
    if (meta === undefined || meta === null) return null;
    return JSON.stringify(sanitize(meta));
  }

  #encode(value) {
    const encoded = serialize(assertSafe(value));
    if (encoded.payload.length > this.options.maxValueSize) {
      throw new InvalidValueError(`Value exceeds the maximum size of ${this.options.maxValueSize} bytes`);
    }
    return encoded;
  }

  #row(ns, key) {
    const cached = this.cache.get(ns, key);
    if (cached !== undefined) {
      this.metrics.increment('cache.hits');
      // Buffers are handed out by reference by the driver, so a cached payload is
      // copied before it leaves the cache; a caller mutating a read value must never
      // corrupt later reads.
      const payload = cached.type === 'buffer' && Buffer.isBuffer(cached.payload) ? Buffer.from(cached.payload) : cached.payload;
      return { ...cached, payload, key, namespace: ns };
    }
    this.metrics.increment('cache.misses');
    const row = this.database.statements.selectRow.get(ns, key);
    if (!row) return null;
    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      // A read-only handle cannot delete, and must not try: reading an expired row
      // is still a read.
      if (!this.options.readonly) this.#expireRow(row.namespace, row.key);
      return null;
    }
    const entry = {
      type: row.type,
      payload: row.value,
      meta: row.meta,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
    this.cache.set(ns, key, entry);
    // The payload that was just cached is never handed out: a caller that mutates a
    // returned Buffer must not be able to change what the cache holds.
    const payload = entry.type === 'buffer' ? Buffer.from(entry.payload) : entry.payload;
    return { ...entry, payload, key: row.key, namespace: row.namespace };
  }

  #expireRow(ns, key) {
    this.database.guard(() => this.database.statements.deleteRow.run(ns, key));
    this.#invalidate(ns, key);
    this.metrics.increment('expired');
    this.events.emit('expire', { keys: [{ namespace: ns, key }], count: 1, swept: 1 });
  }

  /**
   * Stores a value, replacing any existing value for the key.
   *
   * @param {string} key Key to write.
   * @param {*} value JSON value or Buffer.
   * @param {object} [options] Write options.
   * @param {number} [options.ttl] Time to live in milliseconds; omit to store without expiry.
   * @param {string} [options.namespace] Namespace override.
   * @param {object} [options.meta] Small JSON object stored alongside the value.
   * @returns {{key: string, namespace: string, created: boolean, expiresAt: number|null, updatedAt: number}} Write result.
   */
  set(key, value, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const ttl = validateTtl(options.ttl);
    const encoded = this.#encode(value);
    const metaText = this.#metaText(options.meta);
    const now = Date.now();
    const expiresAt = ttl === null ? null : now + ttl;
    const existing = this.#row(ns, key);
    return this.#persist(ns, key, encoded, expiresAt, metaText, existing);
  }

  /**
   * Reads a value. Expired keys are removed and read as missing.
   *
   * @param {string} key Key to read.
   * @param {object} [options] Read options.
   * @param {string} [options.namespace] Namespace override.
   * @returns {*} Stored value, or undefined when missing or expired.
   */
  get(key, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#row(ns, key);
    if (!row) {
      this.metrics.increment('miss');
      return undefined;
    }
    this.metrics.increment('get');
    this.metrics.increment('hit');
    return deserialize(row.type, row.payload);
  }

  /**
   * Checks whether a key exists and is not expired.
   *
   * @param {string} key Key to check.
   * @param {object} [options] Read options.
   * @param {string} [options.namespace] Namespace override.
   * @returns {boolean} True when the key is readable.
   */
  has(key, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const row = this.#row(ns, key);
    return row !== null;
  }

  /**
   * Deletes a key.
   *
   * @param {string} key Key to remove.
   * @param {object} [options] Delete options.
   * @param {string} [options.namespace] Namespace override.
   * @returns {boolean} True when a row was removed.
   */
  delete(key, options = {}) {
    this.#assertOpen();
    validateKey(key);
    this.#assertWritable();
    const ns = this.#ns(options);
    const result = this.database.guard(() => this.database.statements.deleteRow.run(ns, key));
    this.#invalidate(ns, key);
    if (result.changes === 0) return false;
    this.metrics.increment('delete');
    this.events.emit('delete', { namespace: ns, key });
    return true;
  }

  /**
   * Removes every key in a namespace, or every key in the database.
   *
   * @param {object} [options] Clear options.
   * @param {string} [options.namespace] Namespace to clear; defaults to the current one.
   * @param {boolean} [options.all=false] Clear every namespace.
   * @returns {number} Number of removed rows.
   */
  clear(options = {}) {
    this.#assertOpen();
    this.#assertWritable();
    const all = options.all === true;
    const ns = all ? null : this.#ns(options);
    const result = this.database.guard(() => (all
      ? this.database.statements.deleteAll.run()
      : this.database.statements.deleteNamespace.run(ns)));
    this.#invalidateNamespace(all ? undefined : ns);
    this.metrics.increment('clear');
    this.metrics.increment('cleared', result.changes);
    this.events.emit('clear', { namespace: ns, all, count: result.changes });
    return result.changes;
  }

  /**
   * Returns the existing value, or writes and returns a default when the key is missing.
   *
   * @param {string} key Key to read.
   * @param {*} defaultValue Value written when the key is missing.
   * @param {object} [options] Write options used only when the default is stored.
   * @param {number} [options.ttl] Time to live for the default value.
   * @param {string} [options.namespace] Namespace override.
   * @returns {*} Existing or default value.
   */
  ensure(key, defaultValue, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const existing = this.#row(ns, key);
    if (existing) return deserialize(existing.type, existing.payload);
    const encoded = this.#encode(defaultValue);
    this.set(key, defaultValue, options);
    return deserialize(encoded.type, encoded.payload);
  }

  /**
   * Replaces the value of an existing key. The current expiry is kept unless a new ttl is passed.
   *
   * @param {string} key Key to update.
   * @param {*} value New value.
   * @param {object} [options] Update options.
   * @param {number} [options.ttl] New time to live in milliseconds.
   * @param {string} [options.namespace] Namespace override.
   * @returns {boolean} False when the key does not exist.
   */
  update(key, value, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const existing = this.#row(ns, key);
    if (!existing) return false;
    const encoded = this.#encode(value);
    const expiresAt = options.ttl === undefined
      ? existing.expiresAt ?? null
      : Date.now() + validateTtl(options.ttl);
    this.#persist(ns, key, encoded, expiresAt, existing.meta, existing);
    return true;
  }

  /**
   * Deep merges an object into the value stored at a key, creating it when missing.
   *
   * @param {string} key Key to merge into.
   * @param {object} partial Object merged over the existing value.
   * @param {object} [options] Merge options.
   * @param {number} [options.ttl] New time to live in milliseconds.
   * @param {string} [options.namespace] Namespace override.
   * @returns {object} The merged value.
   */
  merge(key, partial, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
      throw new InvalidValueError('merge requires a plain object');
    }
    const existing = this.#row(ns, key);
    const current = existing ? deserialize(existing.type, existing.payload) : {};
    if (existing && (current === null || typeof current !== 'object' || Array.isArray(current))) {
      throw new InvalidValueError('merge requires the existing value to be an object');
    }
    const merged = deepMerge(current, partial);
    const encoded = this.#encode(merged);
    const expiresAt = options.ttl !== undefined
      ? Date.now() + validateTtl(options.ttl)
      : existing
        ? existing.expiresAt ?? null
        : null;
    this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing);
    return merged;
  }

  #persist(ns, key, encoded, expiresAt, metaText, existing) {
    this.#assertWritable();
    const now = Date.now();
    this.database.guard(() => {
      if (existing) {
        // Upsert rather than update: the row can disappear between the read and the
        // write (another process deleted or swept it), and a plain UPDATE would then
        // change nothing while still reporting success.
        this.database.statements.upsertRow.run(ns, key, encoded.payload, encoded.type, metaText, expiresAt, now, now);
      } else {
        this.database.statements.insertRow.run(ns, key, encoded.payload, encoded.type, metaText, expiresAt, now, now);
      }
    });
    this.#invalidate(ns, key);
    this.cache.set(ns, key, {
      type: encoded.type,
      payload: encoded.payload,
      meta: metaText,
      expiresAt,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now
    });
    this.metrics.increment('set');
    this.events.emit('set', {
      namespace: ns,
      key,
      value: deserialize(encoded.type, encoded.payload),
      type: encoded.type,
      created: !existing,
      expiresAt
    });
    return { key, namespace: ns, created: !existing, expiresAt, updatedAt: now };
  }

  /**
   * Adds to a numeric value, creating it at zero when missing.
   *
   * @param {string} key Key holding the number.
   * @param {number} [amount=1] Amount to add; may be negative.
   * @param {object} [options] Write options.
   * @param {number} [options.ttl] Time to live for a newly created key.
   * @param {string} [options.namespace] Namespace override.
   * @returns {number} The new value.
   */
  inc(key, amount = 1, options = {}) {
    this.#assertOpen();
    validateKey(key);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new InvalidValueError('inc amount must be a finite number');
    }
    const ns = this.#ns(options);
    const existing = this.#row(ns, key);
    const current = existing ? deserialize(existing.type, existing.payload) : 0;
    if (typeof current !== 'number' || !Number.isFinite(current)) {
      throw new InvalidValueError('inc requires the existing value to be a number');
    }
    const next = current + amount;
    if (!Number.isFinite(next)) throw new InvalidValueError('inc result is not a finite number');
    if (Number.isInteger(next) && !Number.isSafeInteger(next)) {
      throw new InvalidValueError('inc result is outside the safe integer range');
    }
    const encoded = this.#encode(next);
    const expiresAt = options.ttl !== undefined
      ? Date.now() + validateTtl(options.ttl)
      : existing
        ? existing.expiresAt
        : null;
    this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing);
    return next;
  }

  /**
   * Subtracts from a numeric value, creating it at zero when missing.
   *
   * @param {string} key Key holding the number.
   * @param {number} [amount=1] Amount to subtract; may be negative.
   * @param {object} [options] Write options.
   * @param {number} [options.ttl] Time to live for a newly created key.
   * @param {string} [options.namespace] Namespace override.
   * @returns {number} The new value.
   */
  dec(key, amount = 1, options = {}) {
    return this.inc(key, -amount, options);
  }

  /**
   * Appends one value, or the items of an array, to the array stored at a key.
   *
   * @param {string} key Key holding the array.
   * @param {*|Array<*>} values Value or values to append.
   * @param {object} [options] Write options.
   * @param {number} [options.ttl] Time to live for a newly created key.
   * @param {string} [options.namespace] Namespace override.
   * @returns {number} The new array length.
   */
  push(key, values, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const existing = this.#row(ns, key);
    const current = existing ? deserialize(existing.type, existing.payload) : [];
    if (!Array.isArray(current)) throw new InvalidValueError('push requires the existing value to be an array');
    const additions = Array.isArray(values) ? values : [values];
    const next = current.concat(sanitize(additions));
    const encoded = this.#encode(next);
    const expiresAt = options.ttl !== undefined
      ? Date.now() + validateTtl(options.ttl)
      : existing
        ? existing.expiresAt
        : null;
    this.#persist(ns, key, encoded, expiresAt, existing ? existing.meta : null, existing);
    return next.length;
  }

  /**
   * Removes matching values from the array stored at a key.
   *
   * @param {string} key Key holding the array.
   * @param {*|Function} target Value to remove by deep equality, or a predicate function.
   * @param {object} [options] Write options.
   * @param {string} [options.namespace] Namespace override.
   * @returns {number} The new array length, or 0 when the key is missing.
   */
  pull(key, target, options = {}) {
    this.#assertOpen();
    validateKey(key);
    const ns = this.#ns(options);
    const existing = this.#row(ns, key);
    if (!existing) return 0;
    const current = deserialize(existing.type, existing.payload);
    if (!Array.isArray(current)) throw new InvalidValueError('pull requires the existing value to be an array');
    const matches = typeof target === 'function'
      ? (item) => target(item) === true
      : (item) => deepEqual(item, target);
    const next = current.filter((item) => !matches(item));
    if (next.length === current.length) return current.length;
    const encoded = this.#encode(next);
    this.#persist(ns, key, encoded, existing.expiresAt, existing.meta, existing);
    return next.length;
  }

  #scan(ns, options) {
    const limit = options.limit === undefined ? -1 : validateInteger(options.limit, 'limit', { min: 1 });
    const offset = options.offset === undefined ? 0 : validateInteger(options.offset, 'offset', { min: 0 });
    const prefix = options.prefix === undefined ? null : validatePattern(options.prefix);
    const now = Date.now();
    if (prefix === null) {
      return this.database.guard(() => this.database.statements.selectLiveAll.all(ns, now, limit, offset));
    }
    return this.database.guard(() => this.database.statements.selectLive.all(ns, now, `${escapeGlob(prefix)}*`, limit, offset));
  }

  /**
   * Lists keys in a namespace, sorted ascending, with expired keys excluded.
   *
   * @param {object} [options] Scan options.
   * @param {string} [options.namespace] Namespace override.
   * @param {string} [options.prefix] Only keys starting with this prefix.
   * @param {number} [options.limit] Maximum keys to return.
   * @param {number} [options.offset] Keys to skip.
   * @returns {string[]} Matching keys.
   */
  keys(options = {}) {
    this.#assertOpen();
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => row.key);
  }

  /**
   * Lists values in a namespace, ordered by key.
   *
   * @param {object} [options] Scan options.
   * @param {string} [options.namespace] Namespace override.
   * @param {string} [options.prefix] Only values of keys starting with this prefix.
   * @param {number} [options.limit] Maximum values to return.
   * @param {number} [options.offset] Values to skip.
   * @returns {Array<*>} Matching values.
   */
  values(options = {}) {
    this.#assertOpen();
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => deserialize(row.type, row.value));
  }

  /**
   * Lists key/value pairs in a namespace, ordered by key.
   *
   * @param {object} [options] Scan options.
   * @param {string} [options.namespace] Namespace override.
   * @param {string} [options.prefix] Only entries whose key starts with this prefix.
   * @param {number} [options.limit] Maximum entries to return.
   * @param {number} [options.offset] Entries to skip.
   * @returns {Array<[string, *]>} Key/value pairs.
   */
  entries(options = {}) {
    this.#assertOpen();
    const ns = this.#ns(options);
    return this.#scan(ns, options).map((row) => [row.key, deserialize(row.type, row.value)]);
  }

  /**
   * Returns one random live entry from a namespace.
   *
   * @param {object} [options] Read options.
   * @param {string} [options.namespace] Namespace override.
   * @returns {{key: string, value: *}|undefined} Random entry, or undefined when the namespace is empty.
   */
  random(options = {}) {
    this.#assertOpen();
    const ns = this.#ns(options);
    const row = this.database.guard(() => this.database.statements.randomRow.get(ns, Date.now()));
    if (!row) return undefined;
    return { key: row.key, value: deserialize(row.type, row.value) };
  }

  /**
   * Reports storage and runtime statistics.
   *
   * @param {object} [options] Stats options.
   * @param {string} [options.namespace] Namespace to inspect; omit for database wide numbers.
   * @returns {object} Statistics snapshot.
   */
  stats(options = {}) {
    this.#assertOpen();
    const ns = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const now = Date.now();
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
      file: this.database.file,
      inMemory: this.database.file === ':memory:',
      cache: this.cache.stats(),
      metrics: this.metrics.snapshot()
    };
  }

  /**
   * Runs SQLite's optimize pragma and checkpoints the write-ahead log.
   *
   * @returns {boolean} True when the maintenance ran.
   */
  optimize() {
    this.#assertOpen();
    this.#assertWritable();
    this.database.optimize();
    this.database.checkpoint();
    return true;
  }

  /**
   * Rebuilds the database file, reclaiming free space.
   *
   * @returns {boolean} True when the vacuum finished.
   */
  vacuum() {
    this.#assertOpen();
    this.#assertWritable();
    this.database.vacuum();
    return true;
  }

  /**
   * Writes a verified copy of the database to a file.
   *
   * @param {string} destination Target file path.
   * @param {object} [options] Backup options.
   * @param {boolean} [options.overwrite=false] Replace an existing file.
   * @returns {{path: string, size: number, schemaVersion: number, durationMs: number, verified: boolean}} Backup report.
   */
  backup(destination, options = {}) {
    this.#assertOpen();
    const result = this.backups.create(destination, options);
    this.metrics.increment('backup');
    this.events.emit('backup', result);
    return result;
  }

  /**
   * Replaces the current database with a verified backup file.
   *
   * @param {string} source Backup file path.
   * @returns {{path: string, size: number, verified: boolean}} Restore report.
   */
  restore(source) {
    this.#assertOpen();
    const result = this.backups.restore(source);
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
    const sql = `SELECT namespace, key, value, type, meta, expires_at, created_at, updated_at FROM qeed ${where} ${where ? 'AND' : 'WHERE'} (namespace, key) > (?, ?) ORDER BY namespace ASC, key ASC LIMIT ?`;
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

  /**
   * Streams every row to a newline delimited JSON file.
   *
   * @param {string} destination Target file path.
   * @param {object} [options] Export options.
   * @param {string} [options.namespace] Export only this namespace.
   * @param {string} [options.prefix] Export only keys with this prefix.
   * @param {boolean} [options.overwrite=false] Replace an existing file.
   * @returns {{path: string, count: number, bytes: number, durationMs: number}} Export report.
   */
  export(destination, options = {}) {
    this.#assertOpen();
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
    const started = Date.now();
    const reader = this.#exportRows(options);
    let fd;
    try {
      fd = fs.openSync(target, 'w');
    } catch {
      throw new ValidationError('Export destination could not be opened for writing');
    }
    let count = 0;
    let bytes = 0;
    try {
      for (;;) {
        const rows = reader.batches();
        if (rows.length === 0) break;
        let chunk = '';
        for (const row of rows) {
          chunk += `${JSON.stringify(this.#exportRecord(row))}\n`;
          count += 1;
        }
        bytes += fs.writeSync(fd, chunk);
        if (reader.done(rows)) break;
      }
    } catch (error) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
      fd = null;
      fs.rmSync(target, { force: true });
      if (error instanceof QeedError) throw error;
      throw new ValidationError('Export could not be completed');
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    const result = { path: target, count, bytes, durationMs: Date.now() - started };
    this.metrics.increment('export', count);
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
    return {
      namespace: row.namespace,
      key: row.key,
      type: row.type,
      value: row.type === 'buffer' ? row.value.toString('base64') : deserialize('json', row.value),
      meta,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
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

  /**
   * Imports rows from a newline delimited JSON file written by {@link Qeed#export}.
   * The whole file is applied in one transaction.
   *
   * @param {string} source Source file path.
   * @param {object} [options] Import options.
   * @param {string} [options.namespace] Import every row into this namespace.
   * @param {boolean} [options.overwrite=true] Replace existing keys; false keeps them.
   * @returns {{count: number, skipped: number, durationMs: number}} Import report.
   */
  import(source, options = {}) {
    this.#assertOpen();
    if (typeof source !== 'string' || source.length === 0) {
      throw new ValidationError('Import source must be a file path');
    }
    const from = path.resolve(source);
    if (!fs.existsSync(from) || fs.statSync(from).isDirectory()) {
      throw new ValidationError('Import source file was not found');
    }
    this.#assertWritable();
    const forcedNamespace = options.namespace === undefined ? null : validateNamespace(options.namespace);
    const overwrite = options.overwrite !== false;
    const started = Date.now();
    const statements = this.database.statements;
    const now = Date.now();
    let count = 0;
    let skipped = 0;
    const apply = this.database.db.transaction(() => {
      this.#readLines(from, (line, lineNumber) => {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          throw new ValidationError(`Import line ${lineNumber} is not valid JSON`);
        }
        if (record === null || typeof record !== 'object' || Array.isArray(record)) {
          throw new ValidationError(`Import line ${lineNumber} is not an object`);
        }
        const ns = forcedNamespace ?? validateNamespace(record.namespace);
        const key = validateKey(record.key);
        const type = record.type === undefined || record.type === null ? 'json' : record.type;
        if (type !== 'json' && type !== 'buffer') {
          throw new ValidationError(`Import line ${lineNumber} has an unknown type`);
        }
        const expiresAt = record.expiresAt === undefined || record.expiresAt === null ? null : record.expiresAt;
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
        const meta = record.meta === undefined || record.meta === null ? null : JSON.stringify(record.meta);
        const createdAt = typeof record.createdAt === 'number' ? record.createdAt : now;
        const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : now;
        const result = overwrite
          ? statements.upsertRow.run(ns, key, payload, type, meta, expiresAt, createdAt, updatedAt)
          : statements.insertIgnoreRow.run(ns, key, payload, type, meta, expiresAt, createdAt, updatedAt);
        if (result.changes > 0) count += 1;
        else skipped += 1;
      });
    });
    this.database.guard(apply);
    this.#invalidateNamespace(forcedNamespace ?? undefined);
    const report = { count, skipped, durationMs: Date.now() - started };
    this.metrics.increment('import', count);
    this.events.emit('import', report);
    return report;
  }

  /**
   * Runs a synchronous callback inside one SQLite transaction. Everything the callback
   * writes is committed together, or rolled back when it throws. Async callbacks are
   * rejected because a Qeed transaction cannot span an await.
   *
   * @param {Function} callback Synchronous work to run.
   * @returns {*} Whatever the callback returned.
   */
  transaction(callback) {
    this.#assertOpen();
    const result = this.transactions.run(callback);
    this.metrics.increment('transaction');
    return result;
  }

  /**
   * Starts a fluent query over stored values.
   *
   * @param {object} [options] Query options.
   * @param {string} [options.namespace] Namespace override.
   * @param {number} [options.limit] Default row limit, 100 when omitted.
   * @returns {import('./query/builder').QueryBuilder} A new query builder.
   */
  query(options = {}) {
    this.#assertOpen();
    return new QueryBuilder(this.database, this.#ns(options), options);
  }

  /**
   * Subscribes to a database event.
   *
   * @param {string} event Event name: set, delete, clear, expire, backup, restore, export, import, error.
   * @param {Function} listener Called with the event payload.
   * @returns {Qeed} This instance.
   */
  on(event, listener) {
    this.events.on(event, listener);
    return this;
  }

  /**
   * Removes one listener, or every listener for an event when no listener is given.
   *
   * @param {string} event Event name.
   * @param {Function} [listener] Listener to remove.
   * @returns {Qeed} This instance.
   */
  off(event, listener) {
    this.events.off(event, listener);
    return this;
  }

  /**
   * Subscribes to the next occurrence of an event.
   *
   * @param {string} event Event name.
   * @param {Function} listener Called once with the event payload.
   * @returns {Qeed} This instance.
   */
  once(event, listener) {
    this.events.once(event, listener);
    return this;
  }

  /**
   * Watches keys matching a glob pattern. Supported wildcards are * and ?.
   *
   * @param {string} pattern Key pattern, for example "user:*".
   * @param {Function} listener Called with the set or delete payload.
   * @param {object} [options] Watch options.
   * @param {string} [options.namespace] Only report keys in this namespace.
   * @returns {Function} Call to stop watching.
   */
  watch(pattern, listener, options = {}) {
    const namespace = options.namespace === undefined ? null : validateNamespace(options.namespace);
    return this.events.watch(pattern, listener, { namespace });
  }

  /**
   * Closes the database and stops the expiry sweeper.
   *
   * @returns {boolean} True when the handle is closed.
   */
  close() {
    this.database.close();
    releaseCache(this.cacheId, this.cache, this.caches);
    this.transactions.reset();
    this.events.removeAll();
    return true;
  }
}

module.exports = Qeed;
module.exports.Qeed = Qeed;
module.exports.errors = {
  QeedError,
  InvalidKeyError,
  InvalidValueError,
  ValidationError,
  TransactionError,
  QueryError,
  BackupError,
  CacheError
};
module.exports.QeedError = QeedError;
module.exports.InvalidKeyError = InvalidKeyError;
module.exports.InvalidValueError = InvalidValueError;
module.exports.ValidationError = ValidationError;
module.exports.TransactionError = TransactionError;
module.exports.QueryError = QueryError;
module.exports.BackupError = BackupError;
module.exports.CacheError = CacheError;
module.exports.version = require('../package.json').version;
