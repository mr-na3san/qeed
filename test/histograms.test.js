'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a histogram counts values into cumulative buckets', () => {
  const db = new Qeed(':memory:');
  const histogram = db.metrics.histogram('op_duration_milliseconds');
  histogram.observe(0.5);
  histogram.observe(7);
  histogram.observe(1200);
  const recorded = db.metrics.histograms().op_duration_milliseconds;
  assert.equal(recorded.count, 3);
  assert.equal(recorded.sum, 1207.5);
  assert.deepEqual(recorded.buckets.map((bucket) => bucket.le), [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000]);
  assert.deepEqual(recorded.buckets.map((bucket) => bucket.count), [1, 1, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3]);
  db.close();
});

test('custom buckets are sorted and used as given', () => {
  const db = new Qeed(':memory:');
  const histogram = db.metrics.histogram('bytes', [100, 10, 1000]);
  histogram.observe(50);
  histogram.observe(500);
  const recorded = db.metrics.histograms().bytes;
  assert.deepEqual(recorded.buckets, [{ le: 10, count: 0 }, { le: 100, count: 1 }, { le: 1000, count: 2 }]);
  db.close();
});

test('a value past the last bucket is still counted, and lands in +Inf', () => {
  const db = new Qeed(':memory:');
  const histogram = db.metrics.histogram('big', [1, 2]);
  histogram.observe(1000);
  const recorded = db.metrics.histograms().big;
  assert.deepEqual(recorded.buckets.map((bucket) => bucket.count), [0, 0]);
  assert.equal(recorded.count, 1);
  db.close();
});

test('a value that is not a number is ignored', () => {
  const db = new Qeed(':memory:');
  const histogram = db.metrics.histogram('odd');
  histogram.observe(undefined);
  histogram.observe(Number.NaN);
  histogram.observe('12');
  assert.equal(db.metrics.histograms().odd.count, 0);
  db.close();
});

test('the same name returns the same histogram', () => {
  const db = new Qeed(':memory:');
  db.metrics.histogram('shared').observe(3);
  db.metrics.histogram('shared').observe(4);
  assert.equal(db.metrics.histograms().shared.count, 2);
  db.close();
});

test('a histogram is exposed as a Prometheus histogram, not as gauges', () => {
  const db = new Qeed(':memory:');
  db.metrics.histogram('op_duration_milliseconds').observe(0.5);
  db.metrics.histogram('op_duration_milliseconds').observe(1200);
  const text = db.prometheus();
  assert.match(text, /# TYPE qeed_op_duration_milliseconds histogram/);
  assert.match(text, /qeed_op_duration_milliseconds_bucket\{le="1"\} 1/);
  assert.match(text, /qeed_op_duration_milliseconds_bucket\{le="2500"\} 2/);
  assert.match(text, /qeed_op_duration_milliseconds_bucket\{le="\+Inf"\} 2/);
  assert.match(text, /qeed_op_duration_milliseconds_sum 1200\.5/);
  assert.match(text, /qeed_op_duration_milliseconds_count 2/);
  assert.equal(text.match(/# TYPE qeed_op_duration_milliseconds histogram/g).length, 1);
  db.close();
});

test('the +Inf bucket equals the count, so a scraper can trust it', () => {
  const db = new Qeed(':memory:');
  const histogram = db.metrics.histogram('spread', [10, 20]);
  for (const value of [1, 15, 19, 25, 400]) histogram.observe(value);
  const text = db.prometheus();
  assert.match(text, /qeed_spread_bucket\{le="\+Inf"\} 5/);
  assert.match(text, /qeed_spread_count 5/);
  db.close();
});

test('reset clears the histograms with the counters', () => {
  const db = new Qeed(':memory:');
  db.metrics.histogram('gone').observe(5);
  db.metrics.reset();
  assert.deepEqual(db.metrics.histograms(), {});
  db.close();
});

test('a bad histogram definition is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.metrics.histogram(''), /name/);
  assert.throws(() => db.metrics.histogram('x', []), /buckets/);
  assert.throws(() => db.metrics.histogram('x', [1, 'two']), /numbers/);
  db.close();
});
