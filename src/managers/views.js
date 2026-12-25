'use strict';

const { ValidationError } = require('../core/errors');
const { validateNamespace } = require('../core/validator');

class View {
  constructor(store, name, predicate, options) {
    this.store = store;
    this.name = name;
    this.namespace = options.namespace;
    this.predicate = predicate;
    this.rows = new Map();
    this.stats = { added: 0, removed: 0, updated: 0, refreshes: 0, writes: 0 };
    this.closed = false;
    this.listeners = null;
    this.seed();
    this.listen();
  }

  seed() {
    this.rows.clear();
    for (const [key, value] of this.store._rawEntries({ namespace: this.namespace })) {
      if (this.#matches(key, value)) this.rows.set(key, value);
    }
    this.stats.refreshes += 1;
  }

  refresh() {
    this.#assertOpen();
    this.seed();
    return this.snapshot();
  }

  listen() {
    const onSet = (event) => {
      if (this.closed) return;
      if (event.namespace !== this.namespace) return;
      this.stats.writes += 1;
      if (this.#matches(event.key, event.value)) {
        if (this.rows.has(event.key)) this.stats.updated += 1;
        else this.stats.added += 1;
        this.rows.set(event.key, event.value);
        return;
      }
      if (this.rows.delete(event.key)) this.stats.removed += 1;
    };
    const onDelete = (event) => {
      if (this.closed) return;
      if (event.namespace !== this.namespace) return;
      this.stats.writes += 1;
      if (this.rows.delete(event.key)) this.stats.removed += 1;
    };
    const onClear = (event) => {
      if (this.closed) return;
      this.stats.writes += 1;
      if (event.all === true || event.namespace === this.namespace) {
        this.stats.removed += this.rows.size;
        this.rows.clear();
      }
    };
    const onExpire = (event) => {
      if (this.closed) return;
      for (const entry of event.keys || []) {
        if (entry.namespace !== this.namespace) continue;
        if (this.rows.delete(entry.key)) this.stats.removed += 1;
      }
    };
    this.store.on('set', onSet);
    this.store.on('delete', onDelete);
    this.store.on('clear', onClear);
    this.store.on('expire', onExpire);
    this.listeners = { onSet, onDelete, onClear, onExpire };
  }

  #matches(key, value) {
    try {
      return this.predicate(value, key) === true;
    } catch {
      return false;
    }
  }

  #assertOpen() {
    if (this.closed) throw new ValidationError(`View "${this.name}" is closed`);
  }

  get size() {
    return this.rows.size;
  }

  keys() {
    return [...this.rows.keys()].sort();
  }

  has(key) {
    return this.rows.has(key);
  }

  get(key) {
    return this.rows.get(key);
  }

  entries() {
    return this.keys().map((key) => [key, this.rows.get(key)]);
  }

  values() {
    return this.keys().map((key) => this.rows.get(key));
  }

  snapshot() {
    return { name: this.name, namespace: this.namespace, size: this.rows.size, stats: { ...this.stats } };
  }

  close() {
    if (this.closed) return false;
    this.closed = true;
    if (this.listeners !== null) {
      this.store.off('set', this.listeners.onSet);
      this.store.off('delete', this.listeners.onDelete);
      this.store.off('clear', this.listeners.onClear);
      this.store.off('expire', this.listeners.onExpire);
      this.listeners = null;
    }
    this.rows.clear();
    return true;
  }
}

class Views {
  constructor(store) {
    this.store = store;
    this.open = new Map();
  }

  create(name, predicate, options = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new ValidationError('A view needs a name');
    if (typeof predicate !== 'function') throw new ValidationError('A view needs a predicate function of (value, key)');
    if (this.open.has(name)) throw new ValidationError(`View "${name}" already exists on this handle`);
    const namespace = options.namespace === undefined ? this.store.namespace : validateNamespace(options.namespace);
    const view = new View(this.store, name, predicate, { namespace });
    this.open.set(name, view);
    return view;
  }

  get(name) {
    return this.open.get(name) || null;
  }

  list() {
    return [...this.open.values()].map((view) => view.snapshot());
  }

  drop(name) {
    const view = this.open.get(name);
    if (view === undefined) return false;
    view.close();
    this.open.delete(name);
    return true;
  }

  closeAll() {
    for (const view of this.open.values()) view.close();
    this.open.clear();
  }
}

module.exports = { Views, View };
