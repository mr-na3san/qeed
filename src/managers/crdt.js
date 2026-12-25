'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { QeedError, ValidationError } = require('../core/errors');

const OP_PREFIX = 'crdt:op:';
const DOC_PREFIX = 'crdt:doc:';
const REPLICA_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const KINDS = new Set(['register', 'set-add', 'set-remove', 'seq-insert', 'seq-delete']);

function compareClocks(a, b) {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.counter !== b.counter) return a.counter - b.counter;
  if (a.replica === b.replica) return 0;
  return a.replica < b.replica ? -1 : 1;
}

class Clock {
  constructor(replica) {
    this.replica = replica;
    this.ts = 0;
    this.counter = 0;
  }

  tick(now = Date.now()) {
    if (now > this.ts) {
      this.ts = now;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return { ts: this.ts, counter: this.counter, replica: this.replica };
  }

  observe(clock) {
    if (clock.ts > this.ts || (clock.ts === this.ts && clock.counter > this.counter)) {
      this.ts = clock.ts;
      this.counter = clock.counter;
    }
  }
}

function validateDocName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(name)) {
    throw new ValidationError('Document name must be 1-128 characters of letters, digits, dot, colon, underscore or hyphen');
  }
  return name;
}

function validateField(field) {
  if (typeof field !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(field)) {
    throw new ValidationError('Field name must be 1-128 characters of letters, digits, dot, underscore or hyphen');
  }
  return field;
}

function seqOrder(a, b) {
  const clock = compareClocks(b.clock, a.clock);
  if (clock !== 0) return clock;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

class CrdtDoc {
  constructor(crdt, name) {
    this.crdt = crdt;
    this.name = validateDocName(name);
  }

  #emit(op) {
    return this.crdt.applyOps([{ ...op, doc: this.name, replica: this.crdt.replica }]);
  }

  set(field, value) {
    validateField(field);
    return this.#emit({ kind: 'register', field, value, clock: this.crdt.clock.tick() });
  }

  get(field) {
    const state = this.crdt.state(this.name);
    return state[validateField(field)];
  }

  add(field, element) {
    validateField(field);
    return this.#emit({ kind: 'set-add', field, element, tag: crypto.randomUUID(), clock: this.crdt.clock.tick() });
  }

  remove(field, element) {
    validateField(field);
    const tags = this.crdt.tagsFor(this.name, field, element);
    return this.#emit({ kind: 'set-remove', field, element, tags, clock: this.crdt.clock.tick() });
  }

  insert(field, index, value) {
    validateField(field);
    const list = this.list(field);
    const position = Math.max(0, Math.min(list.length, Number(index) || 0));
    const after = position === 0 ? null : list[position - 1].id;
    return this.#emit({
      kind: 'seq-insert',
      field,
      id: `${this.crdt.replica}:${crypto.randomUUID()}`,
      after,
      value,
      clock: this.crdt.clock.tick()
    });
  }

  deleteAt(field, index) {
    validateField(field);
    const list = this.list(field);
    const entry = list[Number(index)];
    if (!entry) return null;
    return this.#emit({ kind: 'seq-delete', field, id: entry.id, clock: this.crdt.clock.tick() });
  }

  list(field) {
    return this.crdt.sequence(this.name, validateField(field));
  }

  value() {
    return this.crdt.state(this.name);
  }

  ops() {
    return this.crdt.ops({ doc: this.name });
  }

  conflicts() {
    return this.crdt.conflicts({ doc: this.name });
  }
}

class Crdt {
  constructor(store, options = {}) {
    this.store = store;
    this.confine = typeof options.confine === 'function' ? options.confine : null;
    this.namespace = options.namespace === undefined ? store.namespace : options.namespace;
    const replica = options.replicaId === undefined ? crypto.randomBytes(6).toString('hex') : options.replicaId;
    if (typeof replica !== 'string' || !REPLICA_PATTERN.test(replica)) {
      throw new ValidationError('replicaId must be 1-32 characters of letters, digits, dot, underscore or hyphen');
    }
    this.replica = replica;
    this.clock = new Clock(replica);
    this.cache = new Map();
    for (const op of this.ops()) this.clock.observe(op.clock);
  }

  doc(name) {
    return new CrdtDoc(this, name);
  }

  #opKey(op) {
    return `${OP_PREFIX}${op.replica}:${String(op.seq).padStart(12, '0')}`;
  }


  applyOps(ops) {
    if (!Array.isArray(ops)) throw new ValidationError('applyOps needs an array of operations');
    let applied = 0;
    let skipped = 0;
    const touched = new Set();
    this.store.transaction(() => {
      for (const incoming of ops) {
        if (incoming === null || typeof incoming !== 'object') {
          skipped += 1;
          continue;
        }
        if (!KINDS.has(incoming.kind) || typeof incoming.doc !== 'string' || typeof incoming.field !== 'string') {
          skipped += 1;
          continue;
        }
        const clock = incoming.clock;
        if (!clock || !Number.isFinite(clock.ts) || !Number.isFinite(clock.counter) || typeof clock.replica !== 'string') {
          skipped += 1;
          continue;
        }
        const replica = REPLICA_PATTERN.test(clock.replica) ? clock.replica : this.replica;
        let op;
        try {
          op = {
            kind: incoming.kind,
            doc: validateDocName(incoming.doc),
            field: validateField(incoming.field),
            replica,
            seq: Number.isInteger(incoming.seq) && incoming.seq > 0
              ? incoming.seq
              : Math.max(1, Math.floor(clock.ts) * 1000 + Math.floor(clock.counter)),
            clock: { ts: clock.ts, counter: clock.counter, replica }
          };
        } catch (error) {
          if (error instanceof ValidationError) {
            skipped += 1;
            continue;
          }
          throw error;
        }
        if (op.kind === 'register') op.value = incoming.value;
        if (op.kind === 'set-add') {
          op.element = incoming.element;
          op.tag = typeof incoming.tag === 'string' ? incoming.tag : crypto.randomUUID();
        }
        if (op.kind === 'set-remove') {
          op.element = incoming.element;
          op.tags = Array.isArray(incoming.tags) ? incoming.tags.filter((tag) => typeof tag === 'string') : [];
        }
        if (op.kind === 'seq-insert') {
          op.id = typeof incoming.id === 'string' ? incoming.id : `${replica}:${crypto.randomUUID()}`;
          op.after = typeof incoming.after === 'string' ? incoming.after : null;
          op.value = incoming.value;
        }
        if (op.kind === 'seq-delete') op.id = String(incoming.id);
        const key = this.#opKey(op);
        if (this.store.has(key, { namespace: this.namespace })) {
          skipped += 1;
          continue;
        }
        this.store.set(key, op, { namespace: this.namespace });
        this.clock.observe(op.clock);
        touched.add(op.doc);
        applied += 1;
      }
      for (const doc of touched) this.#materialise(doc);
    });
    return { applied, skipped };
  }

  ops(options = {}) {
    const prefix = options.doc === undefined ? OP_PREFIX : `${OP_PREFIX}`;
    const rows = this.store._rawEntries({ namespace: this.namespace, prefix });
    const ops = rows
      .map((entry) => entry[1])
      .filter((op) => op && typeof op === 'object' && KINDS.has(op.kind))
      .filter((op) => options.doc === undefined || op.doc === options.doc)
      .filter((op) => options.since === undefined || op.clock.ts > options.since);
    return ops.sort((a, b) => compareClocks(a.clock, b.clock) || (a.seq - b.seq));
  }

  exportOps(options = {}) {
    return this.ops(options);
  }

  sync(other, options = {}) {
    if (!(other instanceof Crdt)) throw new ValidationError('sync needs another Crdt replica');
    const toOther = other.applyOps(this.exportOps(options));
    const toSelf = this.applyOps(other.exportOps(options));
    return { sent: toOther.applied, received: toSelf.applied };
  }

  exportTo(file, options = {}) {
    if (typeof file !== 'string' || file.trim() === '') throw new ValidationError('exportTo needs a file path');
    if (this.confine !== null) file = this.confine(file);
    const ops = this.exportOps(options);
    const header = JSON.stringify({ qeed: 'crdt', version: 1, replica: this.replica, exportedAt: Date.now(), ops: ops.length });
    const body = ops.map((op) => JSON.stringify(op)).join('\n');
    const text = `${header}\n${body}${body === '' ? '' : '\n'}`;
    try {
      if (options.append === true) fs.appendFileSync(file, text, 'utf8');
      else fs.writeFileSync(file, text, 'utf8');
    } catch (error) {
      throw new QeedError(`Could not write the CRDT export to "${file}"`, 'QEED_WRITE', {
        reason: 'io',
        path: file,
        cause: error && error.code ? error.code : String(error)
      });
    }
    return { file, ops: ops.length, appended: options.append === true };
  }

  applyFrom(file, options = {}) {
    if (typeof file !== 'string' || file.trim() === '') throw new ValidationError('applyFrom needs a file path');
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      throw new QeedError('The transport file could not be read', 'QEED_CRDT_FILE', { reason: 'unreadable' });
    }
    const lines = text.split('\n').filter((line) => line.trim() !== '');
    if (lines.length === 0) throw new QeedError('The transport file is empty', 'QEED_CRDT_FILE', { reason: 'empty' });
    let applied = 0;
    let skipped = 0;
    let malformed = 0;
    let headers = 0;
    const ops = [];
    for (const line of lines) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        malformed += 1;
        continue;
      }
      if (parsed && parsed.qeed === 'crdt') {
        if (parsed.version !== 1) {
          throw new QeedError('The transport file was written by another version', 'QEED_CRDT_FILE', { reason: 'version', version: parsed.version });
        }
        headers += 1;
        continue;
      }
      ops.push(parsed);
    }
    if (headers === 0) throw new QeedError('The transport file has no crdt header', 'QEED_CRDT_FILE', { reason: 'header' });
    const result = this.applyOps(ops);
    applied = result.applied;
    skipped = result.skipped;
    return { file, applied, skipped, malformed, headers };
  }

  compact(options = {}) {
    return this.store.transaction(() => {
      const docs = options.doc === undefined ? this.documents() : [validateDocName(options.doc)];
      let kept = 0;
      let dropped = 0;
      for (const doc of docs) {
        const ops = this.ops({ doc });
        if (ops.length === 0) continue;
        const keep = new Set();
        const winners = new Map();
        const removedTags = new Map();
        const deleted = new Set();
        const inserts = new Map();
        for (const op of ops) {
          const field = `${op.kind === 'set-add' || op.kind === 'set-remove' ? 'set' : op.kind === 'seq-insert' || op.kind === 'seq-delete' ? 'seq' : 'reg'}:${op.field}`;
          if (op.kind === 'register') {
            const current = winners.get(field);
            if (!current || compareClocks(op.clock, current.clock) > 0) winners.set(field, op);
          } else if (op.kind === 'set-remove') {
            if (!removedTags.has(field)) removedTags.set(field, new Set());
            for (const tag of op.tags) removedTags.get(field).add(tag);
          } else if (op.kind === 'seq-insert') {
            inserts.set(op.id, op);
          } else if (op.kind === 'seq-delete') {
            deleted.add(op.id);
          }
        }
        for (const op of ops) {
          let survive = true;
          if (op.kind === 'register') survive = winners.get(`reg:${op.field}`) === op;
          else if (op.kind === 'set-add') survive = !(removedTags.get(`set:${op.field}`) || new Set()).has(op.tag);
          else if (op.kind === 'seq-insert') survive = true;
          if (survive) {
            keep.add(op);
            kept += 1;
          } else {
            dropped += 1;
          }
        }
        for (const op of ops) {
          if (keep.has(op)) continue;
          this.store.delete(this.#opKey(op), { namespace: this.namespace });
        }
        this.#materialise(doc);
      }
      return { documents: docs.length, kept, dropped };
    });
  }

  conflicts(options = {}) {
    const docs = options.doc === undefined ? this.documents() : [validateDocName(options.doc)];
    const found = [];
    for (const doc of docs) {
      const latest = new Map();
      for (const op of this.ops({ doc })) {
        if (op.kind !== 'register') continue;
        if (!latest.has(op.field)) latest.set(op.field, new Map());
        const perReplica = latest.get(op.field);
        const current = perReplica.get(op.replica);
        if (!current || compareClocks(op.clock, current.clock) > 0) perReplica.set(op.replica, op);
      }
      for (const [field, perReplica] of latest) {
        if (perReplica.size < 2) continue;
        const ordered = [...perReplica.values()].sort((a, b) => compareClocks(b.clock, a.clock));
        const winner = ordered[0];
        found.push({
          doc,
          field,
          winner: { replica: winner.replica, value: winner.value, clock: winner.clock },
          discarded: ordered.slice(1).map((op) => ({ replica: op.replica, value: op.value, clock: op.clock }))
        });
      }
    }
    return found;
  }

  tagsFor(doc, field, element) {
    const tags = [];
    for (const op of this.ops({ doc })) {
      if (op.field !== field || op.kind !== 'set-add') continue;
      if (JSON.stringify(op.element) === JSON.stringify(element)) tags.push(op.tag);
    }
    return tags;
  }

  state(name) {
    const doc = validateDocName(name);
    const ops = this.ops({ doc });
    const state = {};
    const sets = new Map();
    for (const op of ops) {
      if (op.kind === 'register') {
        state[op.field] = op.value;
        continue;
      }
      if (op.kind === 'set-add') {
        if (!sets.has(op.field)) sets.set(op.field, { tags: new Map(), removed: new Set() });
        sets.get(op.field).tags.set(op.tag, op.element);
        continue;
      }
      if (op.kind === 'set-remove') {
        if (!sets.has(op.field)) sets.set(op.field, { tags: new Map(), removed: new Set() });
        for (const tag of op.tags) sets.get(op.field).removed.add(tag);
      }
    }
    for (const [field, set] of sets) {
      const present = [];
      for (const [tag, element] of set.tags) {
        if (set.removed.has(tag)) continue;
        if (!present.some((value) => JSON.stringify(value) === JSON.stringify(element))) present.push(element);
      }
      state[field] = present;
    }
    for (const field of this.#sequenceFields(doc)) {
      state[field] = this.sequence(doc, field).map((entry) => entry.value);
    }
    return state;
  }

  #sequenceFields(doc) {
    const fields = new Set();
    for (const op of this.ops({ doc })) {
      if (op.kind === 'seq-insert' || op.kind === 'seq-delete') fields.add(op.field);
    }
    return fields;
  }

  sequence(name, field) {
    const doc = validateDocName(name);
    const ops = this.ops({ doc });
    const children = new Map();
    const deleted = new Set();
    const values = new Map();
    const known = new Set();
    for (const op of ops) {
      if (op.field === field && op.kind === 'seq-insert') known.add(op.id);
    }
    for (const op of ops) {
      if (op.field !== field) continue;
      if (op.kind === 'seq-insert') {

        const parent = op.after !== null && known.has(op.after) ? op.after : null;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(op);
        values.set(op.id, op.value);
      } else if (op.kind === 'seq-delete') {
        deleted.add(op.id);
      }
    }
    const out = [];
    const walk = (parent) => {
      const siblings = (children.get(parent) || []).slice().sort(seqOrder);
      for (const op of siblings) {
        if (!deleted.has(op.id)) out.push({ id: op.id, value: values.get(op.id) });
        walk(op.id);
      }
    };
    walk(null);
    return out;
  }

  #materialise(doc) {
    this.store.set(`${DOC_PREFIX}${doc}`, this.state(doc), { namespace: this.namespace });
    this.cache.delete(doc);
  }

  size() {
    return this.ops().length;
  }

  documents() {
    const names = new Set();
    for (const op of this.ops()) names.add(op.doc);
    return [...names].sort();
  }
}

module.exports = { Crdt, CrdtDoc, Clock, compareClocks, OP_PREFIX, DOC_PREFIX };
