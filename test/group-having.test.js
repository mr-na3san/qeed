'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded(rows) {
  const db = new Qeed(':memory:');
  rows.forEach((row, index) => db.set(`row${index}`, row));
  return db;
}

const ORDERS = [
  { team: 'a', amount: 10 },
  { team: 'a', amount: 30 },
  { team: 'b', amount: 5 },
  { team: 'c', amount: 100 },
  { team: 'c', amount: null },
  { team: 'c', amount: 'free' }
];

test('groupBy aggregates a numeric field per group', () => {
  const db = seeded(ORDERS);
  const groups = db.query().groupBy('team', { aggregate: 'amount' });
  assert.deepEqual(groups, [
    { value: 'c', count: 3, sum: 100, avg: 100, min: 100, max: 100 },
    { value: 'a', count: 2, sum: 40, avg: 20, min: 10, max: 30 },
    { value: 'b', count: 1, sum: 5, avg: 5, min: 5, max: 5 }
  ]);
});

test('a group with no numeric values keeps its count and reports an empty aggregate', () => {
  const db = seeded([{ team: 'x', amount: 'free' }, { team: 'x', amount: null }]);
  const [group] = db.query().groupBy('team', { aggregate: 'amount' });
  assert.equal(group.count, 2);
  assert.equal(group.sum, 0);
  assert.equal(group.avg, null);
  assert.equal(group.min, null);
  assert.equal(group.max, null);
});

test('having filters on the group count', () => {
  const db = seeded(ORDERS);
  assert.deepEqual(db.query().groupBy('team', { having: { count: { gte: 2 } } }).map((row) => row.value), ['c', 'a']);
  assert.deepEqual(db.query().groupBy('team', { having: { count: 3 } }).map((row) => row.value), ['c']);
});

test('having filters on the aggregate, with word and symbol operators', () => {
  const db = seeded(ORDERS);
  const base = { aggregate: 'amount' };
  assert.deepEqual(db.query().groupBy('team', { ...base, having: { sum: { gt: 20 } } }).map((row) => row.value), ['c', 'a']);
  assert.deepEqual(db.query().groupBy('team', { ...base, having: { sum: { '>=': 40 } } }).map((row) => row.value), ['c', 'a']);
  assert.deepEqual(db.query().groupBy('team', { ...base, having: { avg: { '<': 15 } } }).map((row) => row.value), ['b']);
  assert.deepEqual(db.query().groupBy('team', { ...base, having: { min: { eq: 10 } } }).map((row) => row.value), ['a']);
  assert.deepEqual(db.query().groupBy('team', { ...base, having: { max: { ne: 100 } } }).map((row) => row.value), ['a', 'b']);
});

test('several having conditions all have to hold', () => {
  const db = seeded(ORDERS);
  const groups = db.query().groupBy('team', { aggregate: 'amount', having: { count: { gte: 2 }, sum: { gt: 20 } } });
  assert.deepEqual(groups.map((row) => row.value), ['c', 'a']);
  assert.deepEqual(db.query().groupBy('team', { aggregate: 'amount', having: { count: { gte: 2 }, sum: { gt: 50 } } }).map((row) => row.value), ['c']);
});

test('a group whose aggregate is empty never satisfies a having on it', () => {
  const db = seeded([{ team: 'x', amount: 'free' }, { team: 'y', amount: 1 }]);
  assert.deepEqual(db.query().groupBy('team', { aggregate: 'amount', having: { avg: { lt: 5 } } }).map((row) => row.value), ['y']);
});

test('having runs with minCount and limit, in that order', () => {
  const db = seeded(ORDERS);
  const groups = db.query().groupBy('team', { aggregate: 'amount', minCount: 2, having: { sum: { gt: 20 } }, limit: 1 });
  assert.deepEqual(groups.map((row) => row.value), ['c']);
});

test('having is refused when it cannot be evaluated', () => {
  const db = seeded(ORDERS);
  assert.throws(() => db.query().groupBy('team', { having: { sum: { gt: 1 } } }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: { count: { gt: 1, lt: 5 } } }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: { count: { like: 1 } } }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: { count: { gt: 'many' } } }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: {} }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: 5 }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { having: { total: { gt: 1 } } }), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.query().groupBy('team', { aggregate: 'amount', having: { sum: { gt: NaN } } }), (error) => error.code === 'QEED_INVALID_VALUE');
});

test('groupBy without the new options answers exactly as before', () => {
  const db = seeded(ORDERS);
  assert.deepEqual(db.query().groupBy('team'), [
    { value: 'c', count: 3 },
    { value: 'a', count: 2 },
    { value: 'b', count: 1 }
  ]);
});
