'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('the injected clock decides when a ttl expires', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('a', 1, { ttl: 100 });
  assert.equal(db.get('a'), 1);
  clock = 1_200;
  assert.equal(db.get('a'), undefined);
  assert.equal(db.has('a'), false);
  db.close();
});

test('the clock is what a written timestamp records', () => {
  let clock = 5_000;
  const db = new Qeed(':memory:', { now: () => clock });
  const written = db.set('a', 1);
  assert.equal(db.stat('a').createdAt, 5_000);
  clock = 9_000;
  const replaced = db.set('a', 2);
  assert.equal(db.stat('a').updatedAt, 9_000);
  assert.ok(written);
  assert.ok(replaced);
  db.close();
});

test('the query builder filters expiry by the same clock', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('short', 1, { ttl: 50 });
  db.set('long', 2, { ttl: 10_000 });
  assert.deepEqual(db.query().get().map((row) => row.key).sort(), ['long', 'short']);
  clock = 2_000;
  assert.deepEqual(db.query().get().map((row) => row.key), ['long']);
  db.close();
});

test('stats counts expired rows by the injected clock', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('a', 1, { ttl: 10 });
  assert.equal(db.stats().expired, 0);
  clock = 2_000;
  assert.equal(db.stats().expired, 1);
  db.close();
});

test('without the option the real clock is used', () => {
  const db = new Qeed(':memory:');
  const before = Date.now();
  db.set('a', 1);
  const after = Date.now();
  const createdAt = db.stat('a').createdAt;
  assert.ok(createdAt >= before && createdAt <= after);
  db.close();
});

test('a clock that is not a function is refused', () => {
  assert.throws(() => new Qeed(':memory:', { now: 1000 }), /now must be a function/);
});

test('a query builder built without a clock falls back to the real one', () => {
  const { QueryBuilder } = require('../src/query/builder');
  const db = new Qeed(':memory:');
  const builder = new QueryBuilder(db, 'default');
  const value = builder.now();
  assert.equal(typeof value, 'number');
  assert.ok(Math.abs(value - Date.now()) < 60000);
  db.close();
});

test('an injected clock also decides the query deadline', () => {
  const db = new Qeed(':memory:', { now: () => 5000 });
  db.mset({ a: 1, b: 2, c: 3 });
  assert.equal(db.query().deadline(2).get().length, 3);
  db.close();
});
