import { defineDriver } from 'unstorage';

const DRIVER_NAME = 'qeed';
const DEFAULT_NAMESPACE = 'unstorage';

const assertHandle = (db) => {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new TypeError('The Qeed unstorage driver needs a Qeed handle as options.db');
  }
};

const assertKey = (key) => {
  if (typeof key !== 'string' || key.length === 0) throw new TypeError('An unstorage key must be a non-empty string');
  return key;
};

export default defineDriver((options = {}) => {
  assertHandle(options.db);
  const db = options.db;
  const namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace);
  const ttl = options.ttl === undefined ? undefined : Number(options.ttl);

  const writeOptions = (opts = {}) => {
    const write = { namespace };
    const seconds = Number(opts !== null && typeof opts === 'object' && opts.ttl !== undefined ? opts.ttl : ttl);
    if (Number.isFinite(seconds) && seconds > 0) write.ttl = Math.round(seconds * 1000);
    return write;
  };

  return {
    name: DRIVER_NAME,
    options: { namespace, ...(ttl === undefined ? {} : { ttl }) },
    getInstance() {
      return db;
    },
    async hasItem(key) {
      return db.has(assertKey(key), { namespace });
    },
    async getItem(key) {
      const value = db.get(assertKey(key), { namespace });
      return value === undefined ? null : value;
    },
    async getItemRaw(key) {
      const value = db.get(assertKey(key), { namespace });
      return value === undefined ? null : value;
    },
    async setItem(key, value, opts = {}) {
      db.set(assertKey(key), value === undefined ? null : value, writeOptions(opts));
    },
    async setItemRaw(key, value, opts = {}) {
      db.set(assertKey(key), value === undefined ? null : value, writeOptions(opts));
    },
    async removeItem(key) {
      db.delete(assertKey(key), { namespace });
    },
    async getKeys() {
      return db.keys({ namespace });
    },
    async getMeta(key) {
      const info = db.inspect(assertKey(key), { namespace });
      if (info === undefined || info === null) return {};
      if (info.expiresAt === null || info.expiresAt === undefined) return {};
      const remainingMs = Math.max(0, info.expiresAt - Date.now());
      return { ttl: Math.ceil(remainingMs / 1000) };
    },
    async clear() {
      db.clear({ namespace });
    },
    async dispose() {
      return undefined;
    }
  };
});
