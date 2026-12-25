'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a sample carries the counters and a timestamp', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const sample = db.sampleStats();
  assert.equal(sample.keys, 1);
  assert.ok(sample.bytes > 0);
  assert.equal(sample.expired, 0);
  assert.equal(typeof sample.freePages, 'number');
  assert.equal(typeof sample.fragmentation, 'number');
  assert.equal(typeof sample.cacheEntries, 'number');
  assert.equal(typeof sample.hitRate, 'number');
  assert.ok(Number.isFinite(sample.at));
  db.close();
});

test('samples come back in the order they were taken', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.sampleStats();
  db.set('b', 2);
  db.sampleStats();
  const history = db.statsHistory();
  assert.equal(history.length, 2);
  assert.deepEqual(history.map((sample) => sample.keys), [1, 2]);
  assert.ok(history[1].at >= history[0].at);
  db.close();
});

test('a limit returns the newest samples', () => {
  const db = new Qeed(':memory:');
  for (let i = 0; i < 5; i += 1) {
    db.set(`k:${i}`, i);
    db.sampleStats();
  }
  const newest = db.statsHistory({ limit: 2 });
  assert.deepEqual(newest.map((sample) => sample.keys), [4, 5]);
  db.close();
});

test('the history keeps the newest hundred samples', () => {
  const db = new Qeed(':memory:');
  for (let i = 0; i < 130; i += 1) db.sampleStats();
  assert.equal(db.statsHistory().length, 100);
  db.close();
});

test('clearing returns how many samples went', () => {
  const db = new Qeed(':memory:');
  db.sampleStats();
  db.sampleStats();
  assert.equal(db.clearStatsHistory(), 2);
  assert.deepEqual(db.statsHistory(), []);
  db.close();
});

test('a sample records the namespace it was scoped to', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { namespace: 'one' });
  db.set('b', 2, { namespace: 'two' });
  const sample = db.sampleStats({ namespace: 'one' });
  assert.equal(sample.namespace, 'one');
  assert.equal(sample.keys, 1);
  assert.equal(db.statsHistory()[0].namespace, 'one');
  db.close();
});

test('a returned sample cannot be used to change the history', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const sample = db.sampleStats();
  sample.keys = 999;
  db.statsHistory()[0].keys = 999;
  assert.equal(db.statsHistory()[0].keys, 1);
  db.close();
});

test('the history needs an open handle', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.sampleStats(), /closed/i);
  assert.throws(() => db.statsHistory(), /closed/i);
  assert.throws(() => db.clearStatsHistory(), /closed/i);
});

test('a bad limit is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.statsHistory({ limit: 0 }), /limit/);
  assert.throws(() => db.statsHistory({ limit: 'all' }), /limit/);
  db.close();
});
