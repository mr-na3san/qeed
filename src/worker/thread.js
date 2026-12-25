'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const Qeed = require('../index');

let store = null;

function open() {
  if (store === null) store = new Qeed(workerData.file, workerData.options);
  return store;
}

function describe(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string') {
    return { name: error.name, code: error.code, message: error.message, details: error.details };
  }
  return { name: 'Error', code: 'QEED_ERROR', message: String(error && error.message ? error.message : error) };
}

function buildQuery(spec) {
  const builder = store.query({ namespace: spec.namespace, limit: spec.limit });
  if (spec.prefix) builder.prefix(spec.prefix);
  for (const [field, operator, value] of spec.where || []) builder.where(field, operator, value);
  for (const [field, direction] of spec.sort || []) builder.sort(field, direction);
  if (spec.offset !== undefined) builder.offset(spec.offset);
  if (spec.select) builder.select(...spec.select);
  if (spec.pluck) builder.pluck(spec.pluck);
  return builder;
}

const handlers = {
  get: (args) => store.get(args[0], args[1] || {}),
  has: (args) => store.has(args[0], args[1] || {}),
  set: (args) => store.set(args[0], args[1], args[2] || {}),
  delete: (args) => store.delete(args[0], args[1] || {}),
  clear: (args) => store.clear(args[0] || {}),
  ensure: (args) => store.ensure(args[0], args[1], args[2] || {}),
  update: (args) => store.update(args[0], args[1], args[2] || {}),
  merge: (args) => store.merge(args[0], args[1], args[2] || {}),
  inc: (args) => store.inc(args[0], args[1], args[2] || {}),
  dec: (args) => store.dec(args[0], args[1], args[2] || {}),
  push: (args) => store.push(args[0], args[1], args[2] || {}),
  pull: (args) => store.pull(args[0], args[1], args[2] || {}),
  setIf: (args) => store.setIf(args[0], args[1], args[2], args[3] || {}),
  mget: (args) => store.mget(args[0], args[1] || {}),
  mset: (args) => store.mset(args[0], args[1] || {}),
  batch: (args) => store.batch(args[0]),
  keys: (args) => store.keys(args[0] || {}),
  values: (args) => store.values(args[0] || {}),
  entries: (args) => store.entries(args[0] || {}),
  stats: (args) => store.stats(args[0] || {}),
  search: (args) => store.search(args[0], args[1] || {}),
  query: (args) => buildQuery(args[0] || {}).get(),
  count: (args) => buildQuery(args[0] || {}).count(),
  history: (args) => store.history(args[0], args[1] || {}),
  revert: (args) => store.revert(args[0], args[1] || {}),
  changes: (args) => store.changes(args[0] || {}),
  verify: (args) => store.verify(args[0] || {}),
  repair: (args) => store.repair(args[0] || {}),
  backup: (args) => store.backup(args[0], args[1] || {}),
  export: (args) => store.export(args[0], args[1] || {}),
  import: (args) => store.import(args[0], args[1] || {}),
  optimize: () => store.optimize(),
  vacuum: () => store.vacuum(),
  close: () => store.close()
};

parentPort.on('message', (message) => {
  if (message === null || typeof message !== 'object' || message.type !== 'call') return;
  try {
    open();
  } catch (error) {
    parentPort.postMessage({ type: 'result', id: message.id, ok: false, error: describe(error) });
    return;
  }
  const handler = Object.hasOwn(handlers, message.op) ? handlers[message.op] : undefined;
  if (typeof handler !== 'function') {
    parentPort.postMessage({ type: 'result', id: message.id, ok: false, error: { name: 'Error', code: 'QEED_UNSUPPORTED', message: `Unknown worker operation "${String(message.op)}"` } });
    return;
  }
  try {
    const result = handler(Array.isArray(message.args) ? message.args : []);
    parentPort.postMessage({ type: 'result', id: message.id, ok: true, result });
  } catch (error) {
    parentPort.postMessage({ type: 'result', id: message.id, ok: false, error: describe(error) });
  }
});

try {
  open();
  parentPort.postMessage({ type: 'ready' });
} catch (error) {
  parentPort.postMessage({ type: 'ready', ok: false, error: describe(error) });
  parentPort.close();
}
