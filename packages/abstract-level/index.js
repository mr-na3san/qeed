'use strict';

const fs = require('node:fs');
const { AbstractLevel, AbstractIterator, AbstractKeyIterator, AbstractValueIterator } = require('abstract-level');
const Qeed = require('@na3san/qeed');

const DEFAULT_NAMESPACE = 'level';
const DEFAULT_PAGE_SIZE = 10_000;

function bytes(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(String(value), 'utf8');
}

function keyText(value) {
  if (typeof value === 'string') return value;
  const raw = bytes(value);
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) {
    throw new TypeError('Qeed keys are text: a key that is not valid UTF-8 is refused, because the store holds text keys and an encoding chosen here would put two different keys on one');
  }
  return text;
}

function valueBytes(value) {
  if (value === undefined || value === null) return value;
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(String(value), 'utf8');
}

function lowerBound(options) {
  if (options.gte !== undefined) return { key: bytes(options.gte), inclusive: true };
  if (options.gt !== undefined) return { key: bytes(options.gt), inclusive: false };
  return null;
}

function upperBound(options) {
  if (options.lte !== undefined) return { key: bytes(options.lte), inclusive: true };
  if (options.lt !== undefined) return { key: bytes(options.lt), inclusive: false };
  return null;
}

function inRange(key, lower, upper) {
  const mine = bytes(key);
  if (lower !== null) {
    const order = Buffer.compare(mine, lower.key);
    if (lower.inclusive ? order < 0 : order <= 0) return false;
  }
  if (upper !== null) {
    const order = Buffer.compare(mine, upper.key);
    if (upper.inclusive ? order > 0 : order >= 0) return false;
  }
  return true;
}

function firstAtLeast(pairs, wanted) {
  let low = 0;
  let high = pairs.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (Buffer.compare(bytes(pairs[mid][0]), wanted) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

function firstAbove(pairs, wanted) {
  let low = 0;
  let high = pairs.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (Buffer.compare(bytes(pairs[mid][0]), wanted) <= 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

function limitOf(options) {
  return Number.isInteger(options.limit) && options.limit >= 0 ? options.limit : -1;
}

function pageSizeOf(options) {
  const size = options === null || options === undefined ? undefined : options.pageSize;
  return Number.isInteger(size) && size > 0 ? size : DEFAULT_PAGE_SIZE;
}

class Cursor {
  constructor(pairs, options) {
    this.pairs = pairs;
    this.reverse = options.reverse === true;
    this.limit = limitOf(options);
    this.position = this.reverse ? pairs.length - 1 : 0;
    this.count = 0;
  }

  next() {
    if (this.limit >= 0 && this.count >= this.limit) return undefined;
    if (this.position < 0 || this.position >= this.pairs.length) return undefined;
    const entry = this.pairs[this.position];
    this.position += this.reverse ? -1 : 1;
    this.count += 1;
    return entry;
  }

  seek(target) {
    const wanted = bytes(target);
    this.position = this.reverse ? firstAbove(this.pairs, wanted) - 1 : firstAtLeast(this.pairs, wanted);
    this.count = 0;
  }

  close() {
    this.pairs = [];
    this.position = -1;
  }
}

class QeedLevel extends AbstractLevel {
  constructor(location, options = {}) {
    super({ encodings: { utf8: true }, batch: true, snapshots: false, seek: true, createIfMissing: true }, options);
    this.location = location;
    this.namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace);
    this.ownsHandle = options.db === undefined || options.db === null;
    this.db = options.db === undefined || options.db === null ? null : options.db;
    this.pageSize = pageSizeOf(options);
  }

  async _open(options = {}) {
    const settings = { ...(this.options || {}), ...options };
    this.pageSize = pageSizeOf(settings);
    if (this.db !== null) return;
    if (settings.createIfMissing === false && this.location !== ':memory:' && !fs.existsSync(this.location)) {
      throw new Error(`Database file does not exist: ${this.location}`);
    }
    this.db = new Qeed(this.location, settings.createIfMissing === false ? { fileMustExist: true } : {});
  }

  async _close() {
    if (this.ownsHandle && this.db !== null) {
      this.db.close();
      this.db = null;
    }
  }

  #entries() {
    const rows = [];
    let after = null;
    for (;;) {
      const options = { namespace: this.namespace, limit: this.pageSize };
      if (after !== null) options.after = after;
      const page = this.db.page(options);
      for (const [key, value] of page.entries) rows.push([key, value]);
      if (page.hasMore !== true || page.cursor === null) break;
      after = page.cursor;
    }
    return rows;
  }

  #snapshot(options = {}) {
    const lower = lowerBound(options);
    const upper = upperBound(options);
    return this.#entries().filter(([key]) => inRange(key, lower, upper));
  }

  async _get(key) {
    return this.db.get(keyText(key), { namespace: this.namespace });
  }

  async _has(key) {
    return this.db.get(keyText(key), { namespace: this.namespace }) !== undefined;
  }

  _getSync(key) {
    return this.db.get(keyText(key), { namespace: this.namespace });
  }

  async _getMany(keys) {
    return keys.map((key) => this.db.get(keyText(key), { namespace: this.namespace }));
  }

  async _put(key, value) {
    this.db.set(keyText(key), value, { namespace: this.namespace });
  }

  async _del(key) {
    this.db.delete(keyText(key), { namespace: this.namespace });
  }

  async _batch(operations) {
    const namespace = this.namespace;
    this.db.transaction(() => {
      for (const operation of operations) {
        if (operation.type === 'put') this.db.set(keyText(operation.key), operation.value, { namespace });
        else if (operation.type === 'del') this.db.delete(keyText(operation.key), { namespace });
      }
    });
  }

  async _clear(options = {}) {
    let keys = this.#snapshot(options).map(([key]) => key);
    if (options.reverse === true) keys.reverse();
    const limit = limitOf(options);
    if (limit >= 0) keys = keys.slice(0, limit);
    const namespace = this.namespace;
    this.db.transaction(() => {
      for (const key of keys) this.db.delete(key, { namespace });
    });
    return keys.length;
  }

  _iterator(options = {}) {
    return new QeedIterator(this, options, this.#snapshot(options));
  }

  _keys(options = {}) {
    return new QeedKeyIterator(this, options, this.#snapshot(options));
  }

  _values(options = {}) {
    return new QeedValueIterator(this, options, this.#snapshot(options));
  }
}

class QeedIterator extends AbstractIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.cursor = new Cursor(pairs, options);
  }

  async _next() {
    const entry = this.cursor.next();
    if (entry === undefined) return undefined;
    return [entry[0], entry[1]];
  }

  _seek(target) {
    this.cursor.seek(target);
  }

  async _close() {
    this.cursor.close();
  }
}

class QeedKeyIterator extends AbstractKeyIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.cursor = new Cursor(pairs, options);
  }

  async _next() {
    const entry = this.cursor.next();
    return entry === undefined ? undefined : entry[0];
  }

  _seek(target) {
    this.cursor.seek(target);
  }

  async _close() {
    this.cursor.close();
  }
}

class QeedValueIterator extends AbstractValueIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.cursor = new Cursor(pairs, options);
  }

  async _next() {
    const entry = this.cursor.next();
    return entry === undefined ? undefined : entry[1];
  }

  _seek(target) {
    this.cursor.seek(target);
  }

  async _close() {
    this.cursor.close();
  }
}

module.exports = { QeedLevel };
module.exports.default = QeedLevel;
