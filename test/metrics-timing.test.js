const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

test('metrics.time feeds the timings block of stats', () => {
  const db = new Qeed(':memory:');
  const stop = db.metrics.time('read');
  stop();
  stop();
  const timings = db.stats().metrics.timings;
  assert.equal(timings.read.count, 2);
  assert.ok(timings.read.avgMs >= 0);
  assert.ok(timings.read.maxMs >= timings.read.minMs);
  db.close();
});

test('metrics.observe records min, max and average', () => {
  const db = new Qeed(':memory:');
  db.metrics.observe('write', 10);
  db.metrics.observe('write', 30);
  const entry = db.stats().metrics.timings.write;
  assert.equal(entry.count, 2);
  assert.equal(entry.minMs, 10);
  assert.equal(entry.maxMs, 30);
  assert.equal(entry.avgMs, 20);
  db.close();
});

test('observe ignores a duration that is not a finite number', () => {
  const db = new Qeed(':memory:');
  db.metrics.observe('bad', Number.NaN);
  db.metrics.observe('bad', Number.POSITIVE_INFINITY);
  assert.equal(db.stats().metrics.timings.bad, undefined);
  db.close();
});

test('metrics.get reads a counter and metrics.reset clears the maps', () => {
  const db = new Qeed(':memory:');
  db.metrics.increment('custom', 3);
  assert.equal(db.metrics.get('custom'), 3);
  assert.equal(db.metrics.get('absent'), 0);
  db.metrics.observe('write', 5);
  db.metrics.reset();
  assert.equal(db.metrics.get('custom'), 0);
  assert.deepEqual(db.stats().metrics.timings, {});
  db.close();
});

test('a timing survives alongside the counters the library records', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.metrics.observe('write', 2);
  const metrics = db.stats().metrics;
  assert.ok(Object.keys(metrics.counters).length > 0);
  assert.equal(metrics.timings.write.count, 1);
  db.close();
});
