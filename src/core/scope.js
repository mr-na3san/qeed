'use strict';

const { ValidationError, QeedError } = require('./errors');

const WRITE_METHODS = new Set([
  'set', 'delete', 'mset', 'inc', 'dec', 'push', 'pop', 'unshift', 'shift',
  'merge', 'update', 'setIf', 'setMeta', 'clear', 'import', 'bulkLoad', 'seed',
  'ensure', 'touch', 'migrate'
]);
const READ_METHODS = new Set(['get', 'getRaw', 'has', 'inspect', 'history', 'at', 'keys', 'values', 'entries', 'count', 'stats', 'query', 'search', 'mget']);

const KEY_INDEX = {
  get: 0, getRaw: 0, has: 0, inspect: 0, set: 0, setIf: 0, ensure: 0, touch: 0,
  merge: 0, update: 0, inc: 0, dec: 0, push: 0, pop: 0, unshift: 0, shift: 0, delete: 0, setMeta: 0
};

const LIST_METHODS = new Set(['keys', 'values', 'entries', 'count', 'search']);

const OPTIONS_INDEX = {
  get: 1, getRaw: 1, has: 1, inspect: 1, delete: 1, setMeta: 1, touch: 1, history: 1, at: 1,
  set: 2, setIf: 3, ensure: 2, merge: 2, update: 2, inc: 2, dec: 2, push: 2, pop: 2, unshift: 2, shift: 2,
  mget: 1, mset: 1, bulkLoad: 1, seed: 1, search: 1, keys: 0, values: 0, entries: 0, count: 0, stats: 0, query: 0
};


function sealQuery(builder, namespace, prefix) {
  return new Proxy(builder, {
    get(target, property, receiver) {
      if (property === 'prefix') {
        return (value) => {
          const requested = String(value);
          if (prefix !== null && !requested.startsWith(prefix)) {
            throw new QeedError(`This handle only reaches keys starting with "${prefix}"`, 'QEED_SCOPE', { prefix, requested });
          }
          target.prefix(requested);
          return receiver;
        };
      }
      if (property === 'namespaces') {
        return (list) => {
          if (namespace !== undefined) {
            const allowed = Array.isArray(list) && list.length === 1 && list[0] === namespace;
            if (!allowed) {
              throw new QeedError(`This handle only reaches the "${namespace}" namespace`, 'QEED_SCOPE', { namespace, requested: list });
            }
          }
          target.namespaces(list);
          return receiver;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

function createScope(handle, options = {}) {
  if (handle === null || typeof handle !== 'object') throw new ValidationError('scope needs a database handle');
  if (options.namespace === undefined && options.prefix === undefined && options.readonly !== true) {
    throw new ValidationError('scope needs a namespace, a key prefix or readonly: true, or it would be the same handle');
  }
  const namespace = options.namespace;
  const prefix = options.prefix === undefined ? null : String(options.prefix);
  const readonly = options.readonly === true;

  const checkKey = (key) => {
    if (prefix !== null && (typeof key !== 'string' || !key.startsWith(prefix))) {
      throw new QeedError(`This handle only reaches keys starting with "${prefix}"`, 'QEED_SCOPE', { prefix, key });
    }
    return key;
  };
  const checkNamespace = (given) => {
    if (namespace === undefined) return given;
    if (given !== undefined && given !== namespace) {
      throw new QeedError(`This handle only reaches the "${namespace}" namespace`, 'QEED_SCOPE', { namespace, requested: given });
    }
    return namespace;
  };
  const withOptions = (optionsIn) => {
    const merged = { ...(optionsIn || {}) };
    merged.namespace = checkNamespace(merged.namespace);
    return merged;
  };

  const checkPayload = (method, payload) => {
    if (payload === null || typeof payload !== 'object') return;
    const keys = [];
    if (method === 'mget') {
      if (!Array.isArray(payload)) throw new ValidationError('mget needs an array of keys');
      keys.push(...payload);
    } else if (Array.isArray(payload)) {
      for (const entry of payload) {
        if (Array.isArray(entry)) keys.push(entry[0]);
        else if (entry && typeof entry === 'object') {
          if (entry.key !== undefined) keys.push(entry.key);
          if (entry.options && entry.options.namespace !== undefined) checkNamespace(entry.options.namespace);
          if (entry.namespace !== undefined) checkNamespace(entry.namespace);
        }
      }
    } else if (method === 'seed') {
      for (const [name, rows] of Object.entries(payload)) {
        if (namespace !== undefined && name !== namespace) {
          throw new QeedError(`This handle only reaches the "${namespace}" namespace`, 'QEED_SCOPE', { namespace, requested: name });
        }
        if (rows && typeof rows === 'object' && !Array.isArray(rows)) keys.push(...Object.keys(rows));
      }
    } else {
      keys.push(...Object.keys(payload));
    }
    for (const key of keys) checkKey(key);
  };

  const guard = (method, args) => {
    if (readonly && WRITE_METHODS.has(method)) {
      throw new QeedError(`This handle is read-only, so ${method} is refused`, 'QEED_READONLY', { scope: 'readonly', method });
    }
    if (!READ_METHODS.has(method) && !WRITE_METHODS.has(method)) {
      throw new QeedError(`This handle does not expose ${method}`, 'QEED_SCOPE', { method });
    }
    const copy = [...args];
    if (KEY_INDEX[method] !== undefined) copy[KEY_INDEX[method]] = checkKey(copy[KEY_INDEX[method]]);
    if (method === 'mset' || method === 'bulkLoad' || method === 'seed' || method === 'mget') checkPayload(method, copy[0]);
    const optionsIndex = OPTIONS_INDEX[method];
    if (optionsIndex !== undefined) {
      while (copy.length < optionsIndex) copy.push(undefined);
      const merged = withOptions(copy[optionsIndex]);
      if (prefix !== null && LIST_METHODS.has(method)) {
        if (merged.prefix !== undefined && !String(merged.prefix).startsWith(prefix)) {
          throw new QeedError(`This handle only reaches keys starting with "${prefix}"`, 'QEED_SCOPE', { prefix, requested: merged.prefix });
        }
        merged.prefix = merged.prefix === undefined ? prefix : merged.prefix;
      }
      copy[optionsIndex] = merged;
    }
    return copy;
  };

  const call = (method, args) => {
    if (typeof handle[method] !== 'function') {
      throw new QeedError(`This handle does not expose ${method}`, 'QEED_SCOPE', { method });
    }
    const guarded = guard(method, args);
    if (method === 'query') {
      const builder = handle.query(...guarded);
      if (prefix !== null) builder.prefix(prefix);
      return sealQuery(builder, namespace, prefix);
    }
    return handle[method](...guarded);
  };

  const scoped = {
    namespace: namespace ?? handle.namespace,
    prefix,
    readonly,
    scope: options,
    get: (...args) => call('get', args),
    getRaw: (...args) => call('getRaw', args),
    has: (...args) => call('has', args),
    inspect: (...args) => call('inspect', args),
    set: (...args) => call('set', args),
    setIf: (...args) => call('setIf', args),
    delete: (...args) => call('delete', args),
    inc: (...args) => call('inc', args),
    dec: (...args) => call('dec', args),
    push: (...args) => call('push', args),
    pop: (...args) => call('pop', args),
    merge: (...args) => call('merge', args),
    update: (...args) => call('update', args),
    mget: (...args) => call('mget', args),
    mset: (...args) => call('mset', args),
    bulkLoad: (...args) => call('bulkLoad', args),
    seed: (...args) => call('seed', args),
    keys: (...args) => call('keys', args),
    values: (...args) => call('values', args),
    entries: (...args) => call('entries', args),
    count: (...args) => call('count', args),
    stats: (...args) => call('stats', args),
    search: (...args) => call('search', args),
    query: (...args) => call('query', args),
    migrate: (...args) => call('migrate', args),
    clear: () => {
      throw new QeedError('A scoped handle cannot clear a namespace, because clear takes no key', 'QEED_SCOPE', { method: 'clear' });
    },
    close: () => {
      throw new QeedError('A scoped handle cannot close the database', 'QEED_SCOPE', { method: 'close' });
    }
  };

  const prefixNote = prefix === null ? 'every key in its namespace' : `keys starting with "${prefix}"`;
  scoped.describe = () => `a ${readonly ? 'read-only ' : ''}handle over ${namespace === undefined ? 'every namespace' : `the "${namespace}" namespace`} reaching ${prefixNote}`;
  return scoped;
}

module.exports = { createScope };
