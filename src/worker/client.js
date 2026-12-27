'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { QeedError, ServerError, ValidationError } = require('../core/errors');
const { assertSupportedNode } = require('../core/engine');

const ERROR_CLASSES = {
  QEED_INVALID_KEY: 'InvalidKeyError',
  QEED_INVALID_VALUE: 'InvalidValueError',
  QEED_VALIDATION: 'ValidationError',
  QEED_TRANSACTION: 'TransactionError',
  QEED_QUERY: 'QueryError',
  QEED_BACKUP: 'BackupError',
  QEED_CACHE: 'CacheError',
  QEED_DECRYPT: 'DecryptionError',
  QEED_LOCK: 'LockError',
  QEED_SEARCH: 'SearchError',
  QEED_INTEGRITY: 'IntegrityError'
};

function assertCloneable(value, depth = 0) {
  if (depth > 32) return;
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new ValidationError('Worker arguments must be cloneable across threads; functions and symbols cannot cross');
  }
  if (value === null || typeof value !== 'object') return;
  if (Buffer.isBuffer(value)) return;
  if (value instanceof Promise) throw new ValidationError('Worker arguments must be cloneable across threads; a Promise cannot cross');
  if (Array.isArray(value)) {
    for (const item of value) assertCloneable(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) assertCloneable(value[key], depth + 1);
}

const OPERATIONS = [
  'get', 'has', 'set', 'delete', 'clear', 'ensure', 'update', 'merge', 'inc', 'dec', 'push', 'pull',
  'setIf', 'mget', 'mset', 'batch', 'keys', 'values', 'entries', 'stats', 'search', 'query', 'count',
  'history', 'revert', 'changes', 'verify', 'repair', 'backup', 'export', 'import', 'optimize', 'vacuum'
];

class QeedWorker {

  constructor(file, options = {}) {
    assertSupportedNode();
    if (typeof file !== 'string' || file.length === 0) {
      throw new ValidationError('QeedWorker needs a database file');
    }
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.worker = new Worker(path.join(__dirname, 'thread.js'), { workerData: { file, options } });
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyPromise.catch(() => {});
    this.worker.on('message', (message) => this.#onMessage(message));
    this.worker.on('error', (error) => this.#failAll(error));
    this.worker.on('exit', (code) => {
      if (code !== 0) this.#failAll(new ServerError(`Worker stopped with exit code ${code}`, { code }));
    });
  }

  ready() {
    return this.readyPromise;
  }

  #onMessage(message) {
    if (message === null || typeof message !== 'object') return;
    if (message.type === 'ready') {
      if (message.ok === false) {
        this.closed = true;
        this.rejectReady(this.#error(message.error));
        return;
      }
      this.resolveReady();
      return;
    }
    if (message.type !== 'result') return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.ok) {
      entry.resolve(message.result);
      return;
    }
    entry.reject(this.#error(message.error));
  }

  #error(payload) {
    const { Qeed } = require('../index');
    const name = ERROR_CLASSES[payload && payload.code];
    const Class = (name && Qeed.errors[name]) || QeedError;
    const error = new Class(payload.message);
    if (payload.code) error.code = payload.code;
    if (payload.details !== undefined) error.details = payload.details;
    return error;
  }

  #failAll(error) {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.rejectReady(error);
  }

  invoke(op, args = []) {
    if (this.closed) return Promise.reject(new QeedError('Database is closed', 'QEED_CLOSED'));
    try {
      assertCloneable(args);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'call', id, op, args });
    });
  }

  async close() {
    if (this.closed) return true;
    try {
      await this.invoke('close');
    } finally {
      this.closed = true;
      await this.worker.terminate();
      this.pending.clear();
    }
    return true;
  }
}

for (const operation of OPERATIONS) {
  QeedWorker.prototype[operation] = function call(...args) {
    return this.invoke(operation, args);
  };
}

module.exports = { QeedWorker };
