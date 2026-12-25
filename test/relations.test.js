'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a relation resolves the values it points at', () => {
  const db = new Qeed(':memory:');
  db.set('order:1', { id: 1, total: 20 });
  db.set('line:1', { id: 1 });
  db.set('line:2', { id: 2 });
  db.setReferences('order:1', ['line:1', 'line:2'], { type: 'has-line' });
  assert.deepEqual(db.related('order:1'), [
    { key: 'line:1', type: 'has-line', value: { id: 1 }, missing: false },
    { key: 'line:2', type: 'has-line', value: { id: 2 }, missing: false }
  ]);
  db.close();
});

test('a relation to a deleted key is marked missing rather than dropped', () => {
  const db = new Qeed(':memory:');
  db.set('order:1', 1);
  db.set('line:1', 2);
  db.setReferences('order:1', ['line:1'], { type: 'has-line' });
  db.delete('line:1');
  assert.deepEqual(db.related('order:1'), [{ key: 'line:1', type: 'has-line', value: null, missing: true }]);
  db.close();
});

test('types keep two relations on one key apart', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3);
  db.setReferences('a', ['b'], { type: 'owns' });
  db.setReferences('a', ['c'], { type: 'watches' });
  assert.deepEqual(db.related('a', { type: 'owns' }).map((item) => item.key), ['b']);
  assert.deepEqual(db.referencedBy('c', { type: 'watches' }), ['a']);
  assert.deepEqual(db.referencedBy('c', { type: 'owns' }), []);
  db.close();
});

test('a typed relation is followed by the cascade delete', () => {
  const db = new Qeed(':memory:');
  for (const key of ['a', 'b', 'c']) db.set(key, key);
  db.setReferences('b', ['a'], { type: 'depends-on' });
  db.setReferences('c', ['b'], { type: 'depends-on' });
  const result = db.delete('a', { cascade: true });
  assert.deepEqual(result.keys, ['a', 'b', 'c']);
  db.close();
});

test('a relation type is validated', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.throws(() => db.setReferences('a', ['b'], { type: 'not a type!' }), /relation type/);
  assert.throws(() => db.setReferences('a', ['b'], { type: 7 }), /relation type/);
  db.close();
});

test('a key with no relation resolves to an empty list', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.related('nothing'), []);
  assert.deepEqual(db.related('nothing', { type: 'owns' }), []);
  db.close();
});
