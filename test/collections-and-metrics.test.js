'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

test('a collection reads and writes its own namespace', () => {
  const db = new Qeed(':memory:');
  const users = db.collection('users');
  users.set('u:1', { id: 1 });
  assert.deepEqual(users.get('u:1'), { id: 1 });
  assert.equal(users.has('u:1'), true);
  assert.equal(db.get('u:1'), undefined);
  assert.deepEqual(db.get('u:1', { namespace: 'users' }), { id: 1 });
  assert.equal(users.count(), 1);
  db.close();
});

test('a collection lists its own keys and entries', () => {
  const db = new Qeed(':memory:');
  const users = db.collection('users');
  users.set('u:1', 1);
  users.set('u:2', 2);
  db.set('outside', 3);
  assert.deepEqual(users.keys(), ['u:1', 'u:2']);
  assert.deepEqual(users.all(), [{ key: 'u:1', value: 1 }, { key: 'u:2', value: 2 }]);
  assert.deepEqual(users.keys({ prefix: 'u:1' }), ['u:1']);
  db.close();
});

test('a collection deletes without touching anything else', () => {
  const db = new Qeed(':memory:');
  const users = db.collection('users');
  users.set('u:1', 1);
  assert.equal(users.delete('u:1'), true);
  assert.equal(users.delete('u:1'), false);
  assert.equal(users.get('u:1'), undefined);
  db.close();
});

test('a shape is enforced on write, and nothing is stored when it fails', () => {
  const db = new Qeed(':memory:');
  const users = db.collection('users', { shape: { id: 'number', name: 'string' } });
  users.set('u:1', { id: 1, name: 'ada' });
  assert.throws(() => users.set('u:2', { id: 'one', name: 'grace' }), /does not match|expected/i);
  assert.equal(users.get('u:2'), undefined);
  assert.equal(users.count(), 1);
  db.close();
});

test('a validate function is called before the write', () => {
  const db = new Qeed(':memory:');
  const seen = [];
  const users = db.collection('users', {
    validate(value) {
      seen.push(value);
      if (typeof value !== 'string') throw new Error('not a string');
    }
  });
  users.set('k', 'fine');
  assert.throws(() => users.set('k2', 5), /not a string/);
  assert.deepEqual(seen, ['fine', 5]);
  assert.equal(users.get('k2'), undefined);
  db.close();
});

test('a collection name is a namespace and a bad one is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.collection('not a namespace'), /Namespace/);
  assert.throws(() => db.collection('users', { validate: 5 }), /validate must be a function/);
  assert.throws(() => db.collection('users', 'nope'), /options object/);
  db.close();
});

test('flushing metrics writes a snapshot the store keeps', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const snapshot = db.flushMetrics();
  assert.equal(typeof snapshot.at, 'number');
  assert.equal(typeof snapshot.metrics, 'object');
  const stored = db.storedMetrics();
  assert.deepEqual(stored.metrics.counters, snapshot.metrics.counters);
  db.close();
});

test('nothing is stored until a flush', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.equal(db.storedMetrics(), null);
  db.flushMetrics();
  assert.notEqual(db.storedMetrics(), null);
  db.close();
});

test('metricsStore flushes on close, so a later handle can read the snapshot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-metrics-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file, { metricsStore: true });
    first.set('a', 1);
    first.close();
    const second = new Qeed(file);
    const stored = second.storedMetrics();
    assert.notEqual(stored, null);
    assert.ok(Object.keys(stored.metrics.counters).length > 0);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a metrics snapshot lives in its own namespace, not among the keys', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.flushMetrics();
  assert.deepEqual(db.keys({ limit: 10 }), ['a']);
  assert.deepEqual(db.keys({ namespace: 'metrics', limit: 10 }), ['snapshot']);
  assert.equal(db.flushMetrics({ namespace: 'elsewhere' }).at > 0, true);
  db.close();
});
