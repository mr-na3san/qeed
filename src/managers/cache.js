'use strict';

const { CacheError } = require('../core/errors');

function cacheKey(namespace, key) {
  return `${namespace}\u0000${key}`;
}

function entrySize(namespace, key, entry) {
  const payload = Buffer.isBuffer(entry.payload) ? entry.payload.length : 0;
  const meta = typeof entry.meta === 'string' ? entry.meta.length : 0;
  return namespace.length + key.length + payload + meta + 64;
}

class Cache {
  constructor({ enabled = true, maxEntries = 1000, maxBytes = 0 } = {}) {
    if (!Number.isInteger(maxEntries) || maxEntries < 0) {
      throw new CacheError('Cache maxEntries must be a non-negative integer');
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 0) {
      throw new CacheError('Cache maxBytes must be a non-negative integer');
    }
    this.enabled = enabled !== false && maxEntries > 0;
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
    this.perNamespace = new Map();
  }

  #counter(namespace) {
    let counters = this.perNamespace.get(namespace);
    if (counters === undefined) {
      counters = { hits: 0, misses: 0 };
      this.perNamespace.set(namespace, counters);
    }
    return counters;
  }

  get(namespace, key) {
    if (!this.enabled) return undefined;
    const id = cacheKey(namespace, key);
    const entry = this.entries.get(id);
    if (entry === undefined) {
      this.misses += 1;
      this.#counter(namespace).misses += 1;
      return undefined;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.bytes -= entry.size;
      this.entries.delete(id);
      this.misses += 1;
      this.#counter(namespace).misses += 1;
      return undefined;
    }
    this.entries.delete(id);
    this.entries.set(id, entry);
    entry.accesses = (entry.accesses || 0) + 1;
    this.hits += 1;
    this.#counter(namespace).hits += 1;
    return entry;
  }

  set(namespace, key, entry) {
    if (!this.enabled) return;
    const id = cacheKey(namespace, key);
    const previous = this.entries.get(id);
    if (previous !== undefined) {
      this.bytes -= previous.size;
      this.entries.delete(id);
    }
    if (entry.accesses === undefined) entry.accesses = 1;
    entry.size = entrySize(namespace, key, entry);
    this.bytes += entry.size;
    this.entries.set(id, entry);
    while (this.entries.size > this.maxEntries || (this.maxBytes > 0 && this.bytes > this.maxBytes)) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.bytes -= evicted.size;
      this.entries.delete(oldest.value);
    }
  }

  hotKeys(limit) {
    const rows = [];
    for (const [id, entry] of this.entries) {
      const cut = id.indexOf('\u0000');
      rows.push({ namespace: id.slice(0, cut), key: id.slice(cut + 1), accesses: entry.accesses || 0, bytes: entry.size || 0 });
    }
    rows.sort((a, b) => b.accesses - a.accesses || a.namespace.localeCompare(b.namespace) || a.key.localeCompare(b.key));
    return rows.slice(0, limit);
  }

  delete(namespace, key) {
    if (!this.enabled) return;
    const id = cacheKey(namespace, key);
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.bytes -= entry.size;
    this.entries.delete(id);
  }

  clear(namespace) {
    if (!this.enabled) return;
    if (namespace === undefined) {
      this.entries.clear();
      this.bytes = 0;
      return;
    }
    const prefix = `${namespace}\u0000`;
    for (const id of this.entries.keys()) {
      if (!id.startsWith(prefix)) continue;
      const entry = this.entries.get(id);
      this.bytes -= entry.size;
      this.entries.delete(id);
    }
  }

  clearPrefix(prefix, options = {}) {
    if (!this.enabled) return 0;
    if (typeof prefix !== 'string') throw new CacheError('clearPrefix needs a string prefix');
    const namespace = options.namespace;
    let removed = 0;
    for (const [id, entry] of this.entries) {
      const split = id.indexOf('\u0000');
      const ns = id.slice(0, split);
      const key = id.slice(split + 1);
      if (namespace !== undefined && ns !== namespace) continue;
      if (!key.startsWith(prefix)) continue;
      this.bytes -= entry.size;
      this.entries.delete(id);
      removed += 1;
    }
    return removed;
  }

  get size() {
    return this.entries.size;
  }

  resize(maxEntries) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new CacheError('Cache maxEntries must be a positive integer');
    this.maxEntries = maxEntries;
    this.enabled = true;
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      const entry = this.entries.get(oldest);
      this.entries.delete(oldest);
      if (entry) this.bytes -= entry.size;
    }
    return this.stats();
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      enabled: this.enabled,
      entries: this.entries.size,
      bytes: this.bytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : Number((this.hits / total).toFixed(4)),
      namespaces: this.#namespaceStats()
    };
  }

  #namespaceStats() {
    const namespaces = {};
    for (const [namespace, counters] of this.perNamespace) {
      const total = counters.hits + counters.misses;
      namespaces[namespace] = {
        hits: counters.hits,
        misses: counters.misses,
        hitRate: total === 0 ? 0 : Number((counters.hits / total).toFixed(4))
      };
    }
    for (const id of this.entries.keys()) {
      const split = id.indexOf('\u0000');
      const namespace = id.slice(0, split);
      if (namespaces[namespace] === undefined) namespaces[namespace] = { hits: 0, misses: 0, hitRate: 0 };
    }
    return namespaces;
  }
}

module.exports = { Cache };
