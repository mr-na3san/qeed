'use strict';

const crypto = require('node:crypto');
const { ValidationError } = require('../core/errors');

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TOKEN_PATTERN = /[a-z0-9]+/g;

function tokenize(text) {
  return String(text).toLowerCase().match(TOKEN_PATTERN) || [];
}

function hashingEmbedder(options = {}) {
  const dims = options.dims === undefined ? 256 : options.dims;
  if (!Number.isInteger(dims) || dims < 8 || dims > 4096) {
    throw new ValidationError('dims must be an integer between 8 and 4096');
  }
  return (text) => {
    const vector = new Float32Array(dims);
    for (const token of tokenize(text)) {
      let hash = 2166136261;
      for (let index = 0; index < token.length; index += 1) {
        hash ^= token.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      const bucket = (hash >>> 0) % dims;
      const sign = (hash & 0x100) === 0 ? 1 : -1;
      vector[bucket] += sign;
    }
    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm);
    if (norm > 0) for (let index = 0; index < dims; index += 1) vector[index] /= norm;
    return vector;
  };
}

function resolveEmbedder(embedder) {
  if (embedder === undefined) return hashingEmbedder();
  if (typeof embedder === 'function') return embedder;
  if (embedder && typeof embedder.embed === 'function') return (text) => embedder.embed(text);
  throw new ValidationError('embedder must be a function or an object with an embed(text) method');
}

class Memory {
  constructor(store, name, options = {}) {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
      throw new ValidationError('Memory name must be 1-64 characters of letters, digits, dot, colon, underscore or hyphen');
    }
    this.store = store;
    this.name = name;
    this.namespace = options.namespace;
    this.itemPrefix = `memory:${name}:item:`;
    this.vectorPrefix = `memory:${name}:vec:`;
    this.embed = resolveEmbedder(options.embedder);
    this.ttl = options.ttl === undefined ? null : options.ttl;
    if (this.ttl !== null && (!Number.isInteger(this.ttl) || this.ttl < 1)) {
      throw new ValidationError('ttl must be a positive integer of milliseconds');
    }
    this.maxItems = options.maxItems === undefined ? null : options.maxItems;
    if (this.maxItems !== null && (!Number.isInteger(this.maxItems) || this.maxItems < 1)) {
      throw new ValidationError('maxItems must be a positive integer');
    }
    this.halfLife = options.halfLife === undefined ? 7 * 24 * 60 * 60 * 1000 : options.halfLife;
    if (!Number.isFinite(this.halfLife) || this.halfLife <= 0) {
      throw new ValidationError('halfLife must be a positive number of milliseconds');
    }
    this.lexicalWeight = options.lexicalWeight === undefined ? 1 : options.lexicalWeight;
    this.semanticWeight = options.semanticWeight === undefined ? 1 : options.semanticWeight;
    this.dedupe = options.dedupe === undefined ? null : options.dedupe;
    if (this.dedupe !== null && (!Number.isFinite(this.dedupe) || this.dedupe <= 0 || this.dedupe > 1)) {
      throw new ValidationError('dedupe must be a similarity threshold above 0 and at most 1');
    }
    this.rerank = options.rerank === undefined ? null : options.rerank;
    if (this.rerank !== null && typeof this.rerank !== 'function') {
      throw new ValidationError('rerank must be a function of (query, candidates)');
    }
    this.vectors = store.vectors({ prefix: this.vectorPrefix, metric: 'cosine' });
  }

  #itemKey(id) {
    return `${this.itemPrefix}${id}`;
  }

  #decay(age) {
    return Math.pow(0.5, Math.max(0, age) / this.halfLife);
  }

  #newId(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 32);
  }

  #read(id) {
    return this.store.get(this.#itemKey(id), { namespace: this.namespace });
  }

  remember(text, options = {}) {
    if (typeof text !== 'string' || text.trim() === '') {
      throw new ValidationError('remember needs a non-empty string');
    }
    const id = options.id === undefined ? this.#newId(text) : String(options.id);
    if (id === '') throw new ValidationError('id must not be empty');
    const importance = options.importance === undefined ? 0.5 : Number(options.importance);
    if (!Number.isFinite(importance) || importance < 0 || importance > 1) {
      throw new ValidationError('importance must be a number between 0 and 1');
    }
    const vector = options.vector === undefined ? this.embed(text) : options.vector;
    const now = Date.now();
    const existing = this.#read(id);
    const record = {
      id,
      text,
      meta: options.meta === undefined ? {} : options.meta,
      importance,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      lastAccessAt: now,
      hits: existing ? existing.hits : 0
    };

    let target = id;
    let merged = false;
    if (this.dedupe !== null) {
      const near = this.vectors.nearest(vector, { k: 3, namespace: this.namespace, skipMismatched: true });
      const closest = near.find((hit) => hit.key !== id && hit.score >= this.dedupe);
      if (closest) {
        const previous = this.#read(closest.key);
        if (previous) {
          target = closest.key;
          merged = true;
          const combined = {
            ...previous,
            importance: Math.max(previous.importance || 0, importance),
            meta: { ...(previous.meta || {}), ...(record.meta || {}) },
            updatedAt: now,
            lastAccessAt: now
          };
          this.store.set(this.#itemKey(target), combined, { namespace: this.namespace, meta: { memory: this.name } });
        }
      }
    }
    if (merged) return { id: target, dims: vector.length, created: false, merged: true };
    const result = this.store.transaction(() => {
      const stored = this.vectors.set(id, vector, { namespace: this.namespace, meta: { memory: this.name } });
      this.store.set(this.#itemKey(id), record, { namespace: this.namespace, meta: { memory: this.name } });
      return { id, dims: stored.dims, created: !existing, merged: false };
    });

    if (this.maxItems !== null && this.list().length > this.maxItems) this.prune();
    return result;
  }

  get(id) {
    return this.#read(String(id));
  }

  list() {
    return this.store
      .entries({ namespace: this.namespace, prefix: this.itemPrefix })
      .map((entry) => entry[1])
      .filter((record) => record && typeof record.id === 'string')
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  recall(query, options = {}) {
    if (typeof query !== 'string' || query.trim() === '') {
      throw new ValidationError('recall needs a non-empty query string');
    }
    const k = options.k === undefined ? 5 : options.k;
    if (!Number.isInteger(k) || k < 1 || k > 500) throw new ValidationError('k must be an integer between 1 and 500');
    const candidates = options.candidates === undefined ? Math.max(k * 4, 20) : options.candidates;
    const now = Date.now();
    const fused = new Map();
    const add = (id, source, rank) => {
      const weight = source === 'lexical' ? this.lexicalWeight : this.semanticWeight;
      const entry = fused.get(id) || { id, lexical: 0, semantic: 0 };
      entry[source] += weight / (60 + rank);
      fused.set(id, entry);
    };

    let lexical = 0;
    const terms = [...new Set(tokenize(query))].slice(0, 8);
    for (const term of terms) {
      let hits = [];
      try {
        hits = this.store.search(term, { limit: Math.min(1000, candidates * 4), namespace: this.namespace });
      } catch (error) {
        if (/full text/i.test(error.message)) break;
        throw error;
      }
      hits
        .filter((hit) => hit.key.startsWith(this.itemPrefix))
        .forEach((hit, rank) => {
          lexical += 1;
          add(hit.key.slice(this.itemPrefix.length), 'lexical', rank);
        });
    }

    let semantic = 0;
    const vector = this.embed(query);
    for (const hit of this.vectors.nearest(vector, { k: Math.min(10_000, candidates), namespace: this.namespace, skipMismatched: true })) {
      if (hit.score <= 0) continue;
      semantic += 1;
      add(hit.key, 'semantic', semantic - 1);
    }

    const scored = [];
    for (const entry of fused.values()) {
      const record = this.#read(entry.id);
      if (!record) continue;
      const age = now - (record.updatedAt || record.createdAt || now);
      const recency = this.#decay(age);
      const importance = 0.5 + Number(record.importance || 0);
      const overlap = this.#overlap(query, record.text);
      scored.push({
        id: record.id,
        text: record.text,
        meta: record.meta,
        importance: record.importance,
        age,
        lexical: entry.lexical,
        semantic: entry.semantic,
        overlap,
        recency,
        score: (entry.lexical + entry.semantic) * importance * recency
      });
    }

    scored.sort((a, b) => b.score - a.score);
    const pool = scored.slice(0, candidates);
    const ranked = this.rerank ? this.rerank(query, pool) : this.#defaultRerank(pool);
    if (!Array.isArray(ranked)) throw new ValidationError('rerank must return an array of candidates');
    const hits = ranked.slice(0, k);
    if (options.touch !== false) {
      for (const hit of hits) {
        const record = this.#read(hit.id);
        if (!record) continue;
        this.store.set(this.#itemKey(hit.id), { ...record, hits: (record.hits || 0) + 1, lastAccessAt: now }, { namespace: this.namespace, meta: { memory: this.name } });
      }
    }
    return { hits, sources: { lexical, semantic } };
  }

  #overlap(query, text) {
    const wanted = new Set(tokenize(query));
    if (wanted.size === 0) return 0;
    const found = new Set(tokenize(text));
    let shared = 0;
    for (const token of wanted) if (found.has(token)) shared += 1;
    return shared / wanted.size;
  }

  #defaultRerank(pool) {
    return pool
      .map((candidate) => ({ ...candidate, score: candidate.score * (1 + candidate.overlap) }))
      .sort((a, b) => b.score - a.score);
  }

  forget(id) {
    const key = this.#itemKey(String(id));
    const existed = this.store.delete(key, { namespace: this.namespace });
    this.store.delete(`${this.vectorPrefix}${id}`, { namespace: this.namespace });
    return existed;
  }

  prune(options = {}) {
    const now = Date.now();
    const ttl = options.ttl === undefined ? this.ttl : options.ttl;
    const maxItems = options.maxItems === undefined ? this.maxItems : options.maxItems;
    const records = this.list();
    let expired = 0;
    let evicted = 0;
    const survivors = [];
    for (const record of records) {
      if (ttl !== null && ttl !== undefined && now - (record.createdAt || now) > ttl) {
        this.forget(record.id);
        expired += 1;
        continue;
      }
      survivors.push(record);
    }
    if (maxItems !== null && maxItems !== undefined && survivors.length > maxItems) {
      const ranked = survivors
        .map((record) => ({
          record,
          weight: (0.5 + Number(record.importance || 0)) * this.#decay(now - (record.lastAccessAt || record.createdAt || now)) * (1 + (record.hits || 0))
        }))
        .sort((a, b) => b.weight - a.weight);
      for (const entry of ranked.slice(maxItems)) {
        this.forget(entry.record.id);
        evicted += 1;
      }
    }
    return { expired, evicted, kept: this.list().length };
  }

  stats() {
    return {
      items: this.list().length,
      vectors: this.vectors.count({ namespace: this.namespace }),
      ttl: this.ttl,
      maxItems: this.maxItems,
      halfLife: this.halfLife,
      dedupe: this.dedupe
    };
  }
}

module.exports = { Memory, hashingEmbedder, tokenize };
