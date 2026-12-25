'use strict';

const { ValidationError } = require('./core/errors');

function createRedisFacade(db, options = {}) {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new ValidationError('createRedisFacade needs an open qeed handle');
  }
  const namespace = options.namespace === undefined ? 'redis' : options.namespace;
  if (typeof namespace !== 'string' || namespace.length === 0) throw new ValidationError('Facade namespace must be a non-empty string');
  const ns = { namespace };

  const value = (key) => {
    const found = db.get(key, ns);
    return found === undefined ? null : found;
  };

  const number = (key) => {
    const found = value(key);
    if (found === null) return 0;
    if (typeof found !== 'number' || !Number.isInteger(found)) throw new ValidationError(`${key} does not hold an integer`);
    return found;
  };

  const expiryOf = (key) => {
    const found = db.expiring({ namespace, limit: 10_000 }).find((item) => item.key === key);
    return found === undefined ? null : found.expiresAt;
  };

  return {
    ping() {
      return 'PONG';
    },

    get(key) {
      return value(key);
    },

    set(key, next, ttlSeconds) {
      if (ttlSeconds === undefined || ttlSeconds === null) {
        db.set(key, next, ns);
        return 'OK';
      }
      if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1) throw new ValidationError('set needs a positive integer ttl in seconds');
      db.set(key, next, { ...ns, ttl: ttlSeconds * 1000 });
      return 'OK';
    },

    setex(key, ttlSeconds, next) {
      return this.set(key, next, ttlSeconds);
    },

    del(...keys) {
      let removed = 0;
      for (const key of keys.flat()) if (db.delete(key, ns)) removed += 1;
      return removed;
    },

    exists(...keys) {
      let count = 0;
      for (const key of keys.flat()) if (value(key) !== null) count += 1;
      return count;
    },

    mset(entries) {
      if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) {
        throw new ValidationError('mset takes an object of key to value');
      }
      for (const [key, next] of Object.entries(entries)) db.set(key, next, ns);
      return 'OK';
    },

    mget(...keys) {
      return keys.flat().map((key) => value(key));
    },

    incr(key) {
      return this.incrby(key, 1);
    },

    decr(key) {
      return this.incrby(key, -1);
    },

    incrby(key, amount) {
      if (!Number.isInteger(amount)) throw new ValidationError('incrby needs an integer');
      const next = number(key) + amount;
      db.set(key, next, ns);
      return next;
    },

    decrby(key, amount) {
      if (!Number.isInteger(amount)) throw new ValidationError('decrby needs an integer');
      return this.incrby(key, -amount);
    },

    expire(key, ttlSeconds) {
      if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1) throw new ValidationError('expire needs a positive integer ttl in seconds');
      return db.touch(key, ttlSeconds * 1000, ns) ? 1 : 0;
    },

    persist(key) {
      return db.persist(key, ns) ? 1 : 0;
    },

    ttl(key) {
      if (value(key) === null) return -2;
      const expiresAt = expiryOf(key);
      if (expiresAt === null) return -1;
      return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    },

    keys(pattern = '*') {
      const all = db.keys({ ...ns, limit: 100_000, match: pattern });
      return all.sort();
    },

    scan(cursor, options2 = {}) {
      const start = cursor === undefined || cursor === null || cursor === '' ? 0 : Number(cursor);
      if (!Number.isInteger(start) || start < 0) throw new ValidationError('scan cursor must be a non-negative integer');
      const count = options2.count === undefined ? 10 : options2.count;
      if (!Number.isInteger(count) || count < 1) throw new ValidationError('scan count must be a positive integer');
      const all = this.keys(options2.pattern === undefined ? '*' : options2.pattern);
      const page = all.slice(start, start + count);
      const next = start + count >= all.length ? '0' : String(start + count);
      return [next, page];
    },

    dbsize() {
      return db.count(ns);
    },

    flushdb() {
      let removed = 0;
      for (const key of db.keys({ ...ns, limit: 100_000 })) if (db.delete(key, ns)) removed += 1;
      return removed;
    }
  };
}

module.exports = { createRedisFacade };
