'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { InvalidValueError, ValidationError, QeedError } = require('./core/errors');
const { validateInteger } = require('./core/validator');

function hashKey(key) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

class ShardedQuery {
  constructor(shards, options = {}) {
    this.shards = shards;
    const settings = options === null || options === undefined ? {} : options;
    if (typeof settings !== 'object' || Array.isArray(settings)) {
      throw new InvalidValueError('query takes an options object or nothing');
    }
    const allowed = new Set(['namespace', 'limit', 'offset']);
    for (const key of Object.keys(settings)) {
      if (!allowed.has(key)) {
        throw new InvalidValueError(`query does not take the option "${key}": it takes limit, namespace, offset`);
      }
    }
    this.options = { namespace: settings.namespace };
    if (this.options.namespace === undefined) delete this.options.namespace;
    this.calls = [];
    if (settings.offset !== undefined) {
      const offset = validateInteger(settings.offset, 'offset', { min: 0 });
      this.calls.push(['offset', [offset]]);
    }
    if (settings.limit !== undefined) {
      const limit = validateInteger(settings.limit, 'limit', { min: 0, max: 10_000 });
      this.calls.push(['limit', [limit]]);
    }
  }

  #record(method, args) {
    this.calls.push([method, args]);
    return this;
  }

  where(field, operator, value) {
    return this.#record('where', operator === undefined ? [field] : [field, operator, value]);
  }

  orderBy(field, direction) {
    return this.#record('sort', [field, direction]);
  }

  sort(field, direction) {
    return this.#record('sort', [field, direction]);
  }

  orWhere(field, operator, value) {
    return this.#record('orWhere', operator === undefined ? [field] : [field, operator, value]);
  }

  prefix(value) {
    return this.#record('prefix', [value]);
  }

  limit(value) {
    return this.#record('limit', [value]);
  }

  offset(value) {
    return this.#record('offset', [value]);
  }

  pluck(field) {
    return this.#record('pluck', [field]);
  }

  select(...fields) {
    return this.#record('select', fields);
  }

  #window() {
    const offset = this.calls.filter(([method]) => method === 'offset').pop();
    const limit = this.calls.filter(([method]) => method === 'limit').pop();
    const start = offset ? validateInteger(offset[1][0], 'offset', { min: 0 }) : 0;
    const size = limit ? validateInteger(limit[1][0], 'limit', { min: 0, max: 10_000 }) : null;
    return { start, size };
  }

  #builders() {
    const window = this.#window();
    const needed = window.size === null ? null : window.start + window.size;
    if (needed !== null && needed > 10_000) {
      throw new QeedError(
        'A sharded query reads at most 10,000 rows per shard; narrow the filter or page with a smaller offset',
        'QEED_QUERY',
        { needed, perShard: 10_000 }
      );
    }
    const perShard = needed === null ? 10_000 : Math.max(1, needed);
    return this.shards.map((shard) => {
      let builder = shard.query(this.options);
      builder = builder.limit(perShard);
      for (const [method, args] of this.calls) {
        if (method === 'limit' || method === 'offset') continue;
        if (typeof builder[method] !== 'function') {
          throw new QeedError(`The query builder on this shard does not support ${method}`, 'QEED_QUERY');
        }
        builder = builder[method](...args);
      }
      return builder;
    });
  }

  #merged() {
    const rows = [];
    for (const builder of this.#builders()) {
      const page = builder.get();
      if (page.length >= 10_000) {
        throw new QeedError(
          'A shard returned its 10,000 row ceiling; narrow the filter or page with limit and offset',
          'QEED_QUERY',
          { perShard: 10_000 }
        );
      }
      rows.push(...page);
    }
    const sorts = this.calls.filter(([method]) => method === 'sort').map(([, args]) => args);
    const keyOf = (row) => (row && typeof row === 'object' && typeof row.key === 'string' ? row.key : '');
    const valueOf = (row, field) => {
      if (row === null || row === undefined) return undefined;
      if (typeof row !== 'object') return undefined;
      if (row[field] !== undefined) return row[field];
      if (row.value && typeof row.value === 'object' && row.value[field] !== undefined) return row.value[field];
      return undefined;
    };
    rows.sort((a, b) => {
      for (const [field, direction] of sorts) {
        const left = valueOf(a, field);
        const right = valueOf(b, field);
        if (left === right) continue;
        const result = left === undefined ? -1 : right === undefined ? 1 : left < right ? -1 : 1;
        return direction === 'desc' ? -result : result;
      }
      return keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0;
    });
    const window = this.#window();
    const start = window.start;
    const end = window.size === null ? rows.length : start + window.size;
    return rows.slice(start, end);
  }

  get() {
    return this.#merged();
  }

  all() {
    return this.#merged();
  }

  first() {
    const rows = [];
    for (const shard of this.shards) {
      let builder = shard.query(this.options);
      for (const [method, args] of this.calls) {
        if (method === 'limit' || method === 'offset') continue;
        if (typeof builder[method] === 'function') builder = builder[method](...args);
      }
      const row = builder.first();
      if (row !== undefined) rows.push(row);
    }
    if (rows.length === 0) return undefined;
    const sorts = this.calls.filter(([method]) => method === 'sort').map(([, args]) => args);
    const valueOf = (row, field) => {
      if (row === null || row === undefined || typeof row !== 'object') return undefined;
      if (row[field] !== undefined) return row[field];
      if (row.value && typeof row.value === 'object' && row.value[field] !== undefined) return row.value[field];
      return undefined;
    };
    rows.sort((a, b) => {
      for (const [field, direction] of sorts) {
        const left = valueOf(a, field);
        const right = valueOf(b, field);
        if (left === right) continue;
        const result = left === undefined ? -1 : right === undefined ? 1 : left < right ? -1 : 1;
        return direction === 'desc' ? -result : result;
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    return rows[0];
  }

  count() {
    return this.#builders().reduce((sum, builder) => sum + builder.count(), 0);
  }

  exists() {
    return this.count() > 0;
  }
}

class ShardedQeed {
  constructor(QeedClass, files, options = {}) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new ValidationError('ShardedQeed needs a non-empty array of database files');
    }
    for (const file of files) {
      if (typeof file !== 'string' || file.length === 0) throw new ValidationError('Every shard needs a file path');
    }
    const resolved = files.map((file) => path.resolve(file));
    if (new Set(resolved).size !== resolved.length) throw new ValidationError('Every shard needs its own file');
    this.files = resolved;
    this.options = options;
    this.shards = resolved.map((file) => new QeedClass(file, options));
    this.namespace = this.shards[0].namespace;
  }

  shardFor(key) {
    if (typeof key !== 'string' || key.length === 0) throw new ValidationError('A shard key must be a non-empty string');
    return hashKey(key) % this.shards.length;
  }

  shard(key) {
    return this.shards[this.shardFor(key)];
  }

  set(key, value, options) {
    return this.shard(key).set(key, value, options);
  }

  get(key, options) {
    return this.shard(key).get(key, options);
  }

  has(key, options) {
    return this.shard(key).has(key, options);
  }

  delete(key, options) {
    return this.shard(key).delete(key, options);
  }

  inc(key, amount, options) {
    return this.shard(key).inc(key, amount, options);
  }

  dec(key, amount, options) {
    return this.shard(key).dec(key, amount, options);
  }

  push(key, values, options) {
    return this.shard(key).push(key, values, options);
  }

  pull(key, target, options) {
    return this.shard(key).pull(key, target, options);
  }

  setIf(key, expected, value, options) {
    return this.shard(key).setIf(key, expected, value, options);
  }

  mget(keys, options = {}) {
    const grouped = new Map();
    keys.forEach((key, position) => {
      const index = this.shardFor(key);
      if (!grouped.has(index)) grouped.set(index, []);
      grouped.get(index).push({ key, position });
    });
    const out = new Array(keys.length).fill(undefined);
    for (const [shardIndex, entries] of grouped) {
      const values = this.shards[shardIndex].mget(entries.map((entry) => entry.key), options);
      entries.forEach((entry, position) => {
        out[entry.position] = values[position];
      });
    }
    return out;
  }

  mset(entries, options) {
    const results = new Array(entries.length);
    const grouped = new Map();
    entries.forEach((entry, position) => {
      const key = Array.isArray(entry) ? entry[0] : entry.key;
      const shardIndex = this.shardFor(key);
      if (!grouped.has(shardIndex)) grouped.set(shardIndex, []);
      grouped.get(shardIndex).push({ entry, position });
    });
    for (const [shardIndex, group] of grouped) {
      const written = this.shards[shardIndex].mset(group.map((item) => item.entry), options);
      group.forEach((item, position) => {
        results[item.position] = written[position];
      });
    }
    return results;
  }

  #targetLocks(files, open) {
    const held = [];
    for (const file of files) {
      if (!fs.existsSync(file)) continue;
      const handle = new this.shards[0].constructor(file, { ...open, readonly: true, autoSweep: false });
      try {
        for (const lock of handle.locks()) held.push({ ...lock, file });
      } finally {
        handle.close();
      }
    }
    return held;
  }

  rebalance(files, options = {}) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new ValidationError('rebalance needs a non-empty array of target files');
    }
    const settings = options === null || options === undefined ? {} : options;
    if (typeof settings !== 'object' || Array.isArray(settings)) {
      throw new InvalidValueError('rebalance takes an options object or nothing');
    }
    for (const key of Object.keys(settings)) {
      if (!['open', 'overwrite', 'read', 'verify'].includes(key)) {
        throw new InvalidValueError(`rebalance does not take the option "${key}": it takes open, overwrite, read, verify`);
      }
    }
    const held = this.locks();
    if (held.length > 0) {
      const names = held.map((lock) => lock.name);
      throw new QeedError(
        `Cannot rebalance while ${names.length === 1 ? 'the lease' : 'these leases'} ${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} held: a lease lives with its shard, not the key, so rebalancing would drop it. Release the lock and try again`,
        'QEED_LOCK',
        { locks: names }
      );
    }
    const heldElsewhere = this.#targetLocks(files, settings.open || {});
    if (heldElsewhere.length > 0) {
      const names = heldElsewhere.map((lock) => lock.name);
      throw new QeedError(
        `Cannot rebalance into a file that holds ${names.length === 1 ? 'a lease' : 'leases'} ${names.join(', ')}: the lease belongs to a holder that is not this store, and the rebalance would write under it. Release the lock and try again`,
        'QEED_LOCK',
        { locks: names }
      );
    }
    const target = new ShardedQeed(this.shards[0].constructor, files, settings.open || {});
    const report = { from: this.shards.length, to: target.shards.length, keys: 0, written: 0, skipped: 0, verified: 0 };
    try {
      if (options.overwrite !== true) {
        const existing = target.stats().keys;
        if (existing > 0) {
          throw new QeedError('The target shards already hold data; pass overwrite: true to replace it', 'QEED_NOT_EMPTY', { keys: existing });
        }
      }
      const namespaces = new Set();
      for (const shard of this.shards) {
        for (const entry of shard.stats().namespaces) namespaces.add(entry.namespace);
      }
      if (namespaces.size === 0) namespaces.add(this.namespace);
      for (const namespace of namespaces) {
        const read = { ...(options.read || {}), namespace };
        for (const shard of this.shards) {
        for (const key of shard.keys(read)) {
          const value = shard.get(key, read);
          report.keys += 1;
          if (options.overwrite !== true && target.has(key, read)) {
            report.skipped += 1;
            continue;
          }
          const write = { ...read };
          const row = shard.database.statements.selectRow.get(namespace, key);
          if (row && row.expires_at !== null && row.expires_at !== undefined) {
            write.ttl = Math.max(1, row.expires_at - Date.now());
          }
          if (row && row.meta !== null && row.meta !== undefined) write.meta = JSON.parse(row.meta);
          target.set(key, value, write);
          report.written += 1;
          if (options.verify === true) {
            const copy = target.get(key, read);
            if (JSON.stringify(copy) !== JSON.stringify(value)) {
              throw new QeedError('A copied value did not read back the same', 'QEED_VERIFY', { key, namespace });
            }
            report.verified += 1;
          }
        }
        }
      }
      if (options.verify === true && target.stats().keys !== report.keys) {
        throw new QeedError('The target does not hold the same number of keys', 'QEED_VERIFY', {
          expected: report.keys,
          found: target.stats().keys
        });
      }
      return report;
    } finally {
      target.close();
    }
  }

  query(options = {}) {
    return new ShardedQuery(this.shards, options);
  }

  acquireLock(name, options) {
    return this.shard(name).acquireLock(name, options);
  }

  releaseLock(name, token) {
    return this.shard(name).releaseLock(name, token);
  }

  renewLock(name, token, ttl) {
    return this.shard(name).renewLock(name, token, ttl);
  }

  withLock(name, callback, options) {
    return this.shard(name).withLock(name, callback, options);
  }

  locks() {
    const held = [];
    for (const shard of this.shards) held.push(...shard.locks());
    return held;
  }

  purgeLocks() {
    return this.shards.reduce((sum, shard) => sum + shard.purgeLocks(), 0);
  }

  keys(options = {}) {
    const all = [];
    for (const shard of this.shards) all.push(...shard.keys(options));
    return all.sort();
  }

  count(options = {}) {
    let total = 0;
    for (const shard of this.shards) total += shard.count(options);
    return total;
  }

  entries(options = {}) {
    const all = [];
    for (const shard of this.shards) all.push(...shard.entries(options));
    return all.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  values(options = {}) {
    return this.entries(options).map((entry) => entry[1]);
  }

  stats(options = {}) {
    const shards = this.shards.map((shard) => shard.stats(options));
    return {
      shards: shards.length,
      keys: shards.reduce((sum, shard) => sum + shard.keys, 0),
      bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
      perShard: shards.map((shard) => ({ file: shard.file, keys: shard.keys, bytes: shard.bytes }))
    };
  }

  clear(options) {
    return this.shards.reduce((sum, shard) => sum + shard.clear(options), 0);
  }

  map(callback) {
    return this.shards.map((shard, index) => callback(shard, index));
  }

  close() {
    let closed = true;
    for (const shard of this.shards) {
      try {
        shard.close();
      } catch {
        closed = false;
      }
    }
    return closed;
  }
}

module.exports = { ShardedQeed, hashKey };
