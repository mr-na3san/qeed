'use strict';

const { CacheError } = require('../core/errors');

function cacheKey(namespace, key) {
  return `${namespace}\u0000${key}`;
}

class Cache {
  constructor({ enabled = true, maxEntries = 1000 } = {}) {
    if (!Number.isInteger(maxEntries) || maxEntries < 0) {
      throw new CacheError('Cache maxEntries must be a non-negative integer');
    }
    this.enabled = enabled !== false && maxEntries > 0;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(namespace, key) {
    if (!this.enabled) return undefined;
    const id = cacheKey(namespace, key);
    const entry = this.entries.get(id);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(id);
      this.misses += 1;
      return undefined;
    }
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.hits += 1;
    return entry;
  }

  set(namespace, key, entry) {
    if (!this.enabled) return;
    const id = cacheKey(namespace, key);
    this.entries.delete(id);
    this.entries.set(id, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  delete(namespace, key) {
    if (!this.enabled) return;
    this.entries.delete(cacheKey(namespace, key));
  }

  clear(namespace) {
    if (!this.enabled) return;
    if (namespace === undefined) {
      this.entries.clear();
      return;
    }
    const prefix = `${namespace}\u0000`;
    for (const id of this.entries.keys()) {
      if (id.startsWith(prefix)) this.entries.delete(id);
    }
  }

  get size() {
    return this.entries.size;
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      enabled: this.enabled,
      entries: this.entries.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : Number((this.hits / total).toFixed(4))
    };
  }
}

module.exports = { Cache };
