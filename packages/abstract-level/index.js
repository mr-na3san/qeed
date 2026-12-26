'use strict';

const { AbstractLevel, AbstractIterator, AbstractKeyIterator, AbstractValueIterator } = require('abstract-level');
const Qeed = require('@na3san/qeed');

const DEFAULT_NAMESPACE = 'level';

function bytes(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
}

function inRange(key, options) {
  const mine = bytes(key);
  if (options.gt !== undefined && Buffer.compare(mine, bytes(options.gt)) <= 0) return false;
  if (options.gte !== undefined && Buffer.compare(mine, bytes(options.gte)) < 0) return false;
  if (options.lt !== undefined && Buffer.compare(mine, bytes(options.lt)) >= 0) return false;
  if (options.lte !== undefined && Buffer.compare(mine, bytes(options.lte)) > 0) return false;
  return true;
}

function seekIndex(pairs, target, reverse) {
  const wanted = bytes(target);
  const found = pairs.findIndex(([key]) => {
    const mine = bytes(key);
    return reverse ? Buffer.compare(mine, wanted) <= 0 : Buffer.compare(mine, wanted) >= 0;
  });
  return found === -1 ? pairs.length : found;
}

class QeedLevel extends AbstractLevel {
  constructor(location, options = {}) {
    super({ encodings: { utf8: true, buffer: true }, batch: true, snapshots: false, seek: true, createIfMissing: true }, options);
    this.location = location;
    this.namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace);
    this.ownsHandle = options.db === undefined || options.db === null;
    this.db = options.db === undefined || options.db === null ? null : options.db;
  }

  async _open() {
    if (this.db === null) this.db = new Qeed(this.location);
  }

  async _close() {
    if (this.ownsHandle && this.db !== null) {
      this.db.close();
      this.db = null;
    }
  }

  #entries() {
    return this.db.entries({ namespace: this.namespace, limit: 1_000_000 });
  }

  #snapshot(options) {
    const pairs = this.#entries().filter(([key]) => inRange(key, options));
    if (options.reverse === true) pairs.reverse();
    if (Number.isInteger(options.limit) && options.limit >= 0) return pairs.slice(0, options.limit);
    return pairs;
  }

  #assertKey(key) {
    if (typeof key !== 'string') {
      throw new TypeError('Qeed keys are strings: this backend does not accept Buffer keys, because the store holds text keys and a buffer would need an encoding the package does not choose on behalf of the caller');
    }
    return key;
  }

  async _get(key) {
    this.#assertKey(key);
    const found = this.db.get(key, { namespace: this.namespace });
    return found === undefined ? undefined : found;
  }

  async _has(key) {
    return this.db.get(key, { namespace: this.namespace }) !== undefined;
  }

  _getSync(key) {
    this.#assertKey(key);
    const found = this.db.get(key, { namespace: this.namespace });
    return found === undefined ? undefined : found;
  }

  async _getMany(keys) {
    return keys.map((key) => {
      const found = this.db.get(key, { namespace: this.namespace });
      return found === undefined ? undefined : found;
    });
  }

  async _put(key, value) {
    this.#assertKey(key);
    this.db.set(key, value, { namespace: this.namespace });
  }

  async _del(key) {
    this.#assertKey(key);
    this.db.delete(key, { namespace: this.namespace });
  }

  async _batch(operations) {
    this.db.transaction(() => {
      for (const operation of operations) {
        if (operation.type === 'put') this.db.set(operation.key, operation.value, { namespace: this.namespace });
        else if (operation.type === 'del') this.db.delete(operation.key, { namespace: this.namespace });
      }
    });
  }

  async _clear(options = {}) {
    for (const [key] of this.#entries()) {
      if (inRange(key, options)) this.db.delete(key, { namespace: this.namespace });
    }
  }

  _iterator(options) {
    return new QeedIterator(this, options, this.#snapshot(options));
  }

  _keys(options) {
    return new QeedKeyIterator(this, options, this.#snapshot(options));
  }

  _values(options) {
    return new QeedValueIterator(this, options, this.#snapshot(options));
  }
}

class QeedIterator extends AbstractIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.pairs = pairs;
    this.position = 0;
    this.reverse = options.reverse === true;
  }

  async _next() {
    if (this.position >= this.pairs.length) return undefined;
    const [key, value] = this.pairs[this.position];
    this.position += 1;
    return [key, value];
  }

  _seek(target, options = {}) {
    this.position = seekIndex(this.pairs, target, options.reverse === true || this.reverse === true);
  }

  async _close() {
    this.pairs = [];
  }
}

class QeedKeyIterator extends AbstractKeyIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.pairs = pairs;
    this.position = 0;
    this.reverse = options.reverse === true;
  }

  async _next() {
    if (this.position >= this.pairs.length) return undefined;
    const [key] = this.pairs[this.position];
    this.position += 1;
    return key;
  }

  _seek(target, options = {}) {
    this.position = seekIndex(this.pairs, target, options.reverse === true || this.reverse === true);
  }

  async _close() {
    this.pairs = [];
  }
}

class QeedValueIterator extends AbstractValueIterator {
  constructor(db, options, pairs) {
    super(db, options);
    this.pairs = pairs;
    this.position = 0;
    this.reverse = options.reverse === true;
  }

  async _next() {
    if (this.position >= this.pairs.length) return undefined;
    const [, value] = this.pairs[this.position];
    this.position += 1;
    return value;
  }

  _seek(target, options = {}) {
    this.position = seekIndex(this.pairs, target, options.reverse === true || this.reverse === true);
  }

  async _close() {
    this.pairs = [];
  }
}

module.exports = { QeedLevel };
module.exports.default = QeedLevel;
