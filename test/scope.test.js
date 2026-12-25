'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded() {
  const db = new Qeed(':memory:');
  db.set('user:1', { name: 'Ada' });
  db.set('user:2', { name: 'Grace' });
  db.set('other:1', { name: 'Linus' });
  return db;
}

test('a scoped handle reaches only its key prefix', () => {
  const db = seeded();
  const users = db.scope({ prefix: 'user:' });
  assert.deepEqual(users.get('user:1'), { name: 'Ada' });
  assert.deepEqual(users.keys(), ['user:1', 'user:2']);
  assert.equal(users.count(), 2);
  assert.deepEqual(users.query().get().map((row) => row.key), ['user:1', 'user:2']);
  assert.throws(() => users.has('other:1'), (error) => error.code === 'QEED_SCOPE');
  db.close();
});

test('a key outside the prefix is refused rather than ignored', () => {
  const db = seeded();
  const users = db.scope({ prefix: 'user:' });
  for (const attempt of [
    () => users.get('other:1'),
    () => users.set('other:2', 1),
    () => users.delete('other:1'),
    () => users.inc('other:count'),
    () => users.keys({ prefix: 'other:' })
  ]) {
    assert.throws(attempt, (error) => error.code === 'QEED_SCOPE');
  }
  assert.equal(db.get('other:1').name, 'Linus');
  db.close();
});

test('a read-only handle refuses every write and allows every read', () => {
  const db = seeded();
  const reader = db.scope({ prefix: 'user:', readonly: true });
  assert.deepEqual(reader.get('user:1'), { name: 'Ada' });
  assert.equal(reader.has('user:2'), true);
  assert.throws(() => reader.has('other:1'), (error) => error.code === 'QEED_SCOPE');
  assert.equal(reader.keys().length, 2);
  for (const attempt of [
    () => reader.set('user:3', 1),
    () => reader.delete('user:1'),
    () => reader.mset([['user:3', 1]]),
    () => reader.inc('user:count')
  ]) {
    assert.throws(attempt, (error) => error.code === 'QEED_READONLY');
  }
  assert.throws(() => reader.clear(), (error) => error.code === 'QEED_SCOPE');
  assert.equal(db.get('user:1').name, 'Ada');
  db.close();
});

test('a scoped handle pins the namespace', () => {
  const db = seeded();
  const app = db.scope({ namespace: 'app' });
  app.set('key', 1);
  assert.equal(db.get('key', { namespace: 'app' }), 1);
  assert.equal(db.get('key'), undefined);
  assert.throws(() => app.get('key', { namespace: 'other' }), (error) => error.code === 'QEED_SCOPE');
  db.close();
});

test('a scope needs a boundary', () => {
  const db = seeded();
  assert.throws(() => db.scope({}), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.scope({ readonly: false }), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a scoped handle cannot close the database or reach an unlisted method', () => {
  const db = seeded();
  const users = db.scope({ prefix: 'user:' });
  assert.throws(() => users.close(), (error) => error.code === 'QEED_SCOPE');
  assert.equal(db.get('user:1').name, 'Ada');
  assert.match(users.describe(), /keys starting with "user:"/);
  db.close();
});

test('a scope is a boundary for code, not for someone holding the parent handle', () => {
  const db = seeded();
  const users = db.scope({ prefix: 'user:', readonly: true });
  assert.throws(() => users.set('user:9', 1), (error) => error.code === 'QEED_READONLY');
  db.set('user:9', 1);
  assert.equal(db.get('user:9'), 1);
  db.close();
});

test('mget and mset work inside a scope and refuse a key outside it', () => {
  const db = seeded();
  const users = db.scope({ prefix: 'user:' });
  assert.deepEqual(users.mget(['user:1', 'user:2']).map((value) => value.name), ['Ada', 'Grace']);
  users.mset([['user:3', { name: 'Barbara' }]]);
  assert.deepEqual(db.get('user:3'), { name: 'Barbara' });
  assert.throws(() => users.mset([['other:3', 1]]), (error) => error.code === 'QEED_SCOPE');
  db.close();
});

test('a scope checks every key in a seed and refuses one outside its prefix', () => {
  const db = new Qeed(':memory:');
  const users = db.scope({ prefix: 'user:' });
  users.seed({ default: { 'user:1': { name: 'Ada' } } });
  assert.equal(db.get('user:1').name, 'Ada');
  assert.throws(() => users.seed({ default: { 'user:2': 1, 'other:1': 1 } }), (error) => error.code === 'QEED_SCOPE');
  assert.equal(db.get('user:2'), undefined, 'the whole seed was refused, not half applied');
  db.close();
});

test('mget cannot read outside the prefix', () => {
  const db = seeded();
  const users = db.scope({ namespace: 'default', prefix: 'user:' });
  assert.deepEqual(users.mget(['user:1']).map((value) => value.name), ['Ada']);
  assert.throws(() => users.mget(['user:1', 'other:1']), (error) => error.code === 'QEED_SCOPE');
  db.close();
});

test('a per-entry namespace in mset, bulkLoad or seed cannot escape the scope', () => {
  const db = seeded();
  const users = db.scope({ namespace: 'default', prefix: 'user:' });
  assert.throws(() => users.mset([{ key: 'user:4', value: 'x', options: { namespace: 'elsewhere' } }]), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => users.bulkLoad([{ key: 'user:5', value: 'x', options: { namespace: 'elsewhere' } }]), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => users.seed([{ key: 'user:6', value: 'x', namespace: 'elsewhere' }]), (error) => error.code === 'QEED_SCOPE');
  assert.equal(db.get('user:4'), undefined);
  assert.equal(db.get('user:5'), undefined);
  assert.equal(db.get('user:6'), undefined);
  db.close();
});

test('a scoped query cannot widen its prefix or reach another namespace', () => {
  const db = seeded();
  const users = db.scope({ namespace: 'default', prefix: 'user:' });
  assert.deepEqual(users.query().get().map((row) => row.key), ['user:1', 'user:2']);
  assert.throws(() => users.query().prefix('other:'), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => users.query().namespaces(['other']), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => users.query().namespaces(['default', 'other']), (error) => error.code === 'QEED_SCOPE');
  assert.equal(users.query().namespaces(['default']).get().length, 2);
  assert.equal(users.query().prefix('user:2').get().length, 1);
  db.close();
});

test('a read-only scope still reads with mget', () => {
  const db = seeded();
  const reader = db.scope({ namespace: 'default', prefix: 'user:', readonly: true });
  assert.deepEqual(reader.mget(['user:1']).map((value) => value.name), ['Ada']);
  db.close();
});
