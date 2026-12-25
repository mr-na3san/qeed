'use strict';

const { ValidationError, QeedError } = require('../core/errors');

function toFloat32(vector) {
  if (vector instanceof Float32Array) return vector;
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new ValidationError('A vector must be a non-empty array of numbers or a Float32Array');
  }
  for (const value of vector) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ValidationError('Every vector component must be a finite number');
    }
  }
  return Float32Array.from(vector);
}

function fromBuffer(buffer) {
  const copy = Buffer.from(buffer);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function euclidean(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return -Math.sqrt(sum);
}

function centroidOf(vectors, dims) {
  const sum = new Float32Array(dims);
  for (const vector of vectors) {
    for (let index = 0; index < dims; index += 1) sum[index] += vector[index];
  }
  let norm = 0;
  for (let index = 0; index < dims; index += 1) {
    sum[index] /= vectors.length;
    norm += sum[index] * sum[index];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) for (let index = 0; index < dims; index += 1) sum[index] /= norm;
  return sum;
}

function closestCentroid(vector, centroids) {
  let best = 0;
  let bestScore = -Infinity;
  for (let index = 0; index < centroids.length; index += 1) {
    const score = cosine(vector, centroids[index]);
    if (score > bestScore) {
      bestScore = score;
      best = index;
    }
  }
  return best;
}

function kmeans(points, listCount, dims, iterations = 8) {
  const centroids = [];
  const step = Math.max(1, Math.floor(points.length / listCount));
  for (let index = 0; index < listCount && centroids.length < points.length; index += 1) {
    centroids.push(Float32Array.from(points[Math.min(points.length - 1, index * step)]));
  }
  for (let round = 0; round < iterations; round += 1) {
    const groups = centroids.map(() => []);
    for (const point of points) groups[closestCentroid(point, centroids)].push(point);
    for (let index = 0; index < centroids.length; index += 1) {
      if (groups[index].length > 0) centroids[index] = centroidOf(groups[index], dims);
    }
  }
  return centroids;
}

const RESERVED_PREFIXES = ['vecdims:', 'vecindex:'];

function reservedPrefixIn(key) {
  return RESERVED_PREFIXES.find((name) => key.startsWith(name));
}

function storedVectorKey(prefix, key) {
  const full = `${prefix}${key}`;
  const reserved = reservedPrefixIn(full);
  if (reserved !== undefined) {
    throw new ValidationError(`A vector key cannot land on the reserved prefix "${reserved}": that name holds this store's own bookkeeping. Use another key, or another prefix`);
  }
  return full;
}

class Vectors {
  constructor(store, options = {}) {
    this.store = store;
    this.prefix = options.prefix === undefined ? 'vec:' : String(options.prefix);
    this.metric = options.metric === 'euclidean' ? 'euclidean' : 'cosine';
    this.indexKey = `vecindex:${this.prefix}`;
    this.dimsKey = `vecdims:${this.prefix}`;
  }

  set(key, vector, options = {}) {
    const values = toFloat32(vector);
    const stored = this.store.get(this.dimsKey, { namespace: options.namespace });
    if (stored === undefined) {
      this.store.set(this.dimsKey, String(values.length), { namespace: options.namespace });
    } else if (Number(stored) !== values.length) {
      throw new ValidationError(
        `This vector store holds ${Number(stored)}-dimension vectors and this one has ${values.length}; keep one length per prefix, or use a new prefix for a different length`
      );
    }
    const buffer = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
    this.store.set(storedVectorKey(this.prefix, key), Buffer.from(buffer), {
      namespace: options.namespace,
      meta: { dims: values.length, ...(options.meta || {}) }
    });
    return { key, dims: values.length };
  }

  get(key, options = {}) {
    const value = this.store.get(storedVectorKey(this.prefix, key), { namespace: options.namespace });
    if (value === undefined) return undefined;
    return fromBuffer(value);
  }

  remove(key, options = {}) {
    return this.store.delete(storedVectorKey(this.prefix, key), { namespace: options.namespace });
  }

  #entries(namespace) {
    return this.store
      .entries({ namespace, prefix: this.prefix })
      .filter(([key]) => reservedPrefixIn(key) === undefined)
      .map(([key, value]) => ({ key: key.slice(this.prefix.length), vector: fromBuffer(value) }));
  }

  #scan(query, k, metric, namespace, skipMismatched = false) {
    const score = metric === 'cosine' ? cosine : euclidean;
    const hits = [];
    const entries = this.#entries(namespace);
    const other = skipMismatched ? undefined : entries.find((entry) => entry.vector.length !== query.length);
    if (other !== undefined) {
      throw new ValidationError(
        `nearest compares vectors of one length: the query has ${query.length} dimensions and a stored vector under the prefix "${this.prefix}" has ${other.vector.length}; keep one length per prefix, and give a different length its own prefix`
      );
    }
    for (const entry of entries) {
      if (entry.vector.length !== query.length) continue;
      hits.push({ key: entry.key, score: score(query, entry.vector) });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, k);
  }

  buildIndex(options = {}) {
    const namespace = options.namespace;
    const entries = this.#entries(namespace);
    if (entries.length === 0) {
      this.store.delete(this.indexKey, { namespace });
      return { lists: 0, vectors: 0, dims: 0, builtAt: Date.now() };
    }
    const dims = entries[0].vector.length;
    const usable = entries.filter((entry) => entry.vector.length === dims);
    const listCount = options.lists === undefined ? Math.max(1, Math.round(Math.sqrt(usable.length))) : options.lists;
    if (!Number.isInteger(listCount) || listCount < 1 || listCount > 4096) {
      throw new ValidationError('lists must be an integer between 1 and 4096');
    }
    const centroids = kmeans(usable.map((entry) => entry.vector), Math.min(listCount, usable.length), dims);
    const lists = centroids.map(() => []);
    for (const entry of usable) lists[closestCentroid(entry.vector, centroids)].push(entry.key);
    const index = {
      dims,
      builtAt: Date.now(),
      count: usable.length,
      centroids: centroids.map((centroid) => Array.from(centroid)),
      lists
    };
    this.store.set(this.indexKey, index, { namespace });
    return { lists: lists.length, vectors: usable.length, dims, builtAt: index.builtAt };
  }

  indexStats(options = {}) {
    const index = this.store.get(this.indexKey, { namespace: options.namespace });
    const vectors = this.count(options);
    if (!index) return { present: false, stale: vectors > 0, vectors, lists: 0, dims: 0, builtAt: null };
    return {
      present: true,
      stale: index.count !== vectors,
      vectors,
      lists: index.lists.length,
      dims: index.dims,
      builtAt: index.builtAt
    };
  }

  dropIndex(options = {}) {
    return this.store.delete(this.indexKey, { namespace: options.namespace });
  }

  nearest(vector, options = {}) {
    const query = toFloat32(vector);
    const requested = options.k === undefined ? options.limit : options.k;
    const k = requested === undefined ? 10 : requested;
    if (!Number.isInteger(k) || k < 0 || k > 10_000) throw new ValidationError('k must be an integer from 0 to 10000');
    if (k === 0) return [];
    const metric = options.metric === undefined ? this.metric : options.metric;
    if (metric !== 'cosine' && metric !== 'euclidean') throw new ValidationError('metric must be cosine or euclidean');
    const namespace = options.namespace;
    if (options.index !== true) return this.#scan(query, k, metric, namespace, options.skipMismatched === true);

    const index = this.store.get(this.indexKey, { namespace });
    if (!index) throw new QeedError('There is no vector index here; call buildIndex() first', 'QEED_NO_INDEX');
    if (index.dims !== query.length) throw new QeedError('The query dimensions do not match the index', 'QEED_INDEX_DIMS', { indexDims: index.dims, queryDims: query.length });
    const vectors = this.count({ namespace });
    if (index.count !== vectors) {
      throw new QeedError('The vector index is stale; rebuild it before searching through it', 'QEED_INDEX_STALE', { indexed: index.count, vectors });
    }
    const lists = index.lists.length;
    const nprobe = options.nprobe === undefined ? Math.max(1, Math.ceil(lists / 4)) : options.nprobe;
    if (!Number.isInteger(nprobe) || nprobe < 1) throw new ValidationError('nprobe must be a positive integer');
    const centroids = index.centroids.map((centroid) => Float32Array.from(centroid));
    const probeOrder = centroids
      .map((centroid, position) => ({ position, score: cosine(query, centroid) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(nprobe, lists));
    const score = metric === 'cosine' ? cosine : euclidean;
    const hits = [];
    for (const probe of probeOrder) {
      for (const key of index.lists[probe.position]) {
        const stored = this.get(key, { namespace });
        if (!stored || stored.length !== query.length) continue;
        hits.push({ key, score: score(query, stored) });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, k);
  }

  count(options = {}) {
    return this.store
      .keys({ namespace: options.namespace, prefix: this.prefix })
      .filter((key) => reservedPrefixIn(key) === undefined).length;
  }
}

module.exports = { Vectors, cosine, euclidean, toFloat32 };
