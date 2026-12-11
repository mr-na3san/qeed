'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('inc creates at zero and adds', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.inc('n'), 1);
  assert.equal(db.inc('n', 4), 5);
  assert.equal(db.inc('n', -10), -5);
  assert.equal(db.get('n'), -5);
  db.close();
});

test('dec subtracts', () => {
  const db = new Qeed(':memory:');
  db.set('n', 10);
  assert.equal(db.dec('n', 3), 7);
  assert.equal(db.dec('n'), 6);
  db.close();
});

test('inc rejects non numeric values', () => {
  const db = new Qeed(':memory:');
  db.set('s', 'text');
  assert.throws(() => db.inc('s'), Qeed.InvalidValueError);
  assert.throws(() => db.inc('n', 'x'), Qeed.InvalidValueError);
  db.close();
});

test('push appends single values and arrays', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.push('list', 1), 1);
  assert.equal(db.push('list', [2, 3]), 3);
  assert.deepEqual(db.get('list'), [1, 2, 3]);
  db.close();
});

test('push rejects non arrays', () => {
  const db = new Qeed(':memory:');
  db.set('obj', { a: 1 });
  assert.throws(() => db.push('obj', 1), Qeed.InvalidValueError);
  db.close();
});

test('pull removes by deep equality', () => {
  const db = new Qeed(':memory:');
  db.set('list', [{ id: 1 }, { id: 2 }, { id: 1 }]);
  assert.equal(db.pull('list', { id: 1 }), 1);
  assert.deepEqual(db.get('list'), [{ id: 2 }]);
  db.close();
});

test('pull removes by predicate', () => {
  const db = new Qeed(':memory:');
  db.set('list', [1, 2, 3, 4]);
  assert.equal(db.pull('list', (n) => n % 2 === 0), 2);
  assert.deepEqual(db.get('list'), [1, 3]);
  assert.equal(db.pull('missing', 1), 0);
  db.close();
});

test('merge deep merges into fresh objects', () => {
  const db = new Qeed(':memory:');
  const original = { a: 1, nested: { x: 1, y: 2 }, list: [1] };
  db.set('k', original);
  const merged = db.merge('k', { nested: { y: 3, z: 4 }, list: [2] });
  assert.deepEqual(merged, { a: 1, nested: { x: 1, y: 3, z: 4 }, list: [2] });
  assert.deepEqual(original, { a: 1, nested: { x: 1, y: 2 }, list: [1] });
  assert.notEqual(merged.nested, original.nested);
  db.close();
});

test('merge creates missing keys', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.merge('fresh', { a: 1 }), { a: 1 });
  assert.deepEqual(db.get('fresh'), { a: 1 });
  db.close();
});

test('merge rejects non objects', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.merge('k', [1, 2]), Qeed.InvalidValueError);
  assert.throws(() => db.merge('k', 'text'), Qeed.InvalidValueError);
  db.close();
});

test('update returns false for missing keys', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.update('missing', 1), false);
  assert.equal(db.has('missing'), false);
  db.close();
});

test('update replaces the value', () => {
  const db = new Qeed(':memory:');
  db.set('k', { a: 1 });
  assert.equal(db.update('k', { b: 2 }), true);
  assert.deepEqual(db.get('k'), { b: 2 });
  db.close();
});

test('concurrent counters inside a transaction stay consistent', () => {
  const db = new Qeed(':memory:');
  db.transaction(() => {
    for (let i = 0; i < 100; i += 1) db.inc('n');
  });
  assert.equal(db.get('n'), 100);
  db.close();
});
