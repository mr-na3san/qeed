import { keyvStorageCapability } from 'keyv';

const DEFAULT_NAMESPACE = 'keyv';

const assertHandle = (db) => {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new TypeError('QeedKeyvStore needs a Qeed handle as options.db');
  }
};

const assertKey = (key) => {
  if (typeof key !== 'string' || key.length === 0) throw new TypeError('A Keyv key must be a non-empty string');
  return key;
};

export class QeedKeyvStore {
  #namespace;

  constructor(options = {}) {
    assertHandle(options.db);
    this.db = options.db;
    this.#namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace);
    this.ttl = options.ttl === undefined ? undefined : Number(options.ttl);
    this.opts = { namespace: this.#namespace };
    if (options.ttl !== undefined) this.opts.ttl = Number(options.ttl);
  }

  get namespace() {
    return this.#namespace;
  }

  set namespace(value) {
    return undefined;
  }

  get capabilities() {
    return keyvStorageCapability(this);
  }

  #ttlFor(expires) {
    if (expires === undefined || expires === null) return this.ttl;
    const at = Number(expires);
    if (!Number.isFinite(at)) return this.ttl;
    const remaining = at - Date.now();
    if (remaining <= 0) return null;
    return remaining;
  }

  #writeOptions(expires) {
    const options = { namespace: this.#namespace };
    const ttl = this.#ttlFor(expires);
    if (ttl !== undefined && ttl !== null && ttl > 0) options.ttl = ttl;
    return options;
  }

  async get(key) {
    return this.db.get(assertKey(key), { namespace: this.#namespace });
  }

  async getMany(keys) {
    if (!Array.isArray(keys)) throw new TypeError('getMany needs an array of keys');
    return this.db.mget(keys.map(assertKey), { namespace: this.#namespace });
  }

  async set(key, value, expires) {
    const name = assertKey(key);
    if (this.#ttlFor(expires) === null) {
      this.db.delete(name, { namespace: this.#namespace });
      return true;
    }
    this.db.set(name, value === undefined ? null : value, this.#writeOptions(expires));
    return true;
  }

  async setMany(entries, expires) {
    if (!Array.isArray(entries)) throw new TypeError('setMany needs an array of entries');
    const shape = 'setMany entries are [key, value] pairs or objects with a key and a value';
    const rows = entries.map((entry) => {
      if (Array.isArray(entry)) {
        if (entry.length !== 2) throw new TypeError(shape);
        return [assertKey(entry[0]), entry[1] === undefined ? null : entry[1], expires];
      }
      if (entry !== null && typeof entry === 'object' && 'key' in entry) {
        const entryExpires = entry.expires === undefined || entry.expires === null ? expires : entry.expires;
        return [assertKey(entry.key), entry.value === undefined ? null : entry.value, entryExpires];
      }
      throw new TypeError(shape);
    });
    this.db.transaction(() => {
      for (const [key, value, entryExpires] of rows) {
        if (this.#ttlFor(entryExpires) === null) {
          this.db.delete(key, { namespace: this.#namespace });
          continue;
        }
        this.db.set(key, value, this.#writeOptions(entryExpires));
      }
    });
    return true;
  }

  async delete(key) {
    return this.db.delete(assertKey(key), { namespace: this.#namespace });
  }

  async deleteMany(keys) {
    if (!Array.isArray(keys)) throw new TypeError('deleteMany needs an array of keys');
    return this.db.deleteMany(keys.map(assertKey), { namespace: this.#namespace });
  }

  async has(key) {
    return this.db.has(assertKey(key), { namespace: this.#namespace });
  }

  async clear() {
    this.db.clear({ namespace: this.#namespace });
  }

  async *iterator(namespace) {
    const target = namespace === undefined ? this.namespace : String(namespace);
    for (const [key, value] of this.db.entries({ namespace: target })) {
      yield [key, value];
    }
  }

  get size() {
    return this.db.count({ namespace: this.#namespace });
  }

  async disconnect() {
    return undefined;
  }
}

export function createStore(options = {}) {
  return new QeedKeyvStore(options);
}

export default QeedKeyvStore;
