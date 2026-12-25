'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a recorder keeps the events that happened, newest last', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record();
  db.set('a', 1);
  db.set('b', 2);
  db.delete('a');
  const entries = recorder.entries();
  assert.deepEqual(entries.map((entry) => entry.type), ['set', 'set', 'delete']);
  assert.equal(entries[2].payload.key, 'a');
  assert.equal(typeof entries[0].at, 'number');
  assert.deepEqual(recorder.counts(), { set: 2, delete: 1 });
  recorder.stop();
  db.close();
});

test('a recorder keeps only the last entries when it hits its cap', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record({ max: 3 });
  for (let index = 0; index < 6; index += 1) db.set(`key${index}`, index);
  const entries = recorder.entries();
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((entry) => entry.payload.key), ['key3', 'key4', 'key5']);
  assert.equal(recorder.counts().set, 6);
  recorder.stop();
  db.close();
});

test('a recorder can be limited to the events you care about', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record({ types: ['delete'] });
  db.set('a', 1);
  db.delete('a');
  assert.deepEqual(recorder.entries().map((entry) => entry.type), ['delete']);
  assert.deepEqual(recorder.counts(), { delete: 1 });
  recorder.stop();
  db.close();
});

test('stopping a recorder leaves the database working and records nothing more', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record();
  db.set('a', 1);
  assert.equal(recorder.entries().length, 1);
  recorder.stop();
  db.set('b', 2);
  assert.equal(recorder.entries().length, 1);
  assert.equal(db.get('b'), 2);
  db.close();
});

test('clearing a recorder keeps it attached', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record();
  db.set('a', 1);
  recorder.clear();
  assert.deepEqual(recorder.entries(), []);
  assert.deepEqual(recorder.counts(), {});
  db.set('b', 2);
  assert.equal(recorder.entries().length, 1);
  recorder.stop();
  db.close();
});

test('two recorders do not see each other or disturb listeners', () => {
  const db = new Qeed(':memory:');
  const first = db.record({ types: ['set'] });
  const second = db.record({ types: ['delete'] });
  const listened = [];
  db.on('set', (event) => listened.push(event.key));
  db.set('a', 1);
  db.delete('a');
  assert.deepEqual(first.entries().map((entry) => entry.type), ['set']);
  assert.deepEqual(second.entries().map((entry) => entry.type), ['delete']);
  assert.deepEqual(listened, ['a']);
  first.stop();
  second.stop();
  db.close();
});

test('a recorder sees the events a transaction produces, including a rollback', () => {
  const db = new Qeed(':memory:');
  const recorder = db.record();
  db.set('kept', 1);
  assert.throws(() => db.transaction(() => {
    db.set('inside', 2);
    throw new Error('stop');
  }));
  const types = recorder.entries().map((entry) => entry.type);
  assert.deepEqual(types, ['set', 'set']);
  assert.equal(db.get('inside'), undefined);
  recorder.stop();
  db.close();
});

test('a recorder argument is validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.record({ max: 0 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.record({ max: 'many' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.record({ types: [] }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.record({ types: [5] }), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a recorder reports the time it started', () => {
  const db = new Qeed(':memory:');
  const before = Date.now();
  const recorder = db.record();
  assert.ok(recorder.startedAt >= before);
  assert.ok(recorder.startedAt <= Date.now());
  recorder.stop();
  db.close();
});
