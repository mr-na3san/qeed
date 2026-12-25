'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const KNOWN = new Set([
  'qeed_keys',
  'qeed_bytes',
  'qeed_expired',
  'qeed_pages',
  'qeed_free_pages',
  'qeed_fragmentation_ratio',
  'qeed_cache_entries',
  'qeed_cache_hit_rate',
  'qeed_uptime_milliseconds',
  'qeed_namespace_keys',
  'qeed_errors',
  'qeed_operations',
  'qeed_operation_count',
  'qeed_operation_duration_milliseconds'
]);

const names = (text) => [...text.matchAll(/^# TYPE (\S+) (\S+)$/gm)].map((match) => [match[1], match[2]]);

test('every metric it prints is one the handle actually records', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.get('a');
  db.metrics.time('write')();
  db.metrics.increment('error.QEED_TEST');
  const text = db.prometheus();
  const printed = names(text);
  assert.ok(printed.length > 0);
  for (const [name] of printed) assert.ok(KNOWN.has(name), `${name} is not a metric the handle records`);
  db.close();
});

test('nothing is claimed as a monotonic counter, because reset() can zero them', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const text = db.prometheus();
  for (const [name, type] of names(text)) {
    assert.equal(type, 'gauge', `${name} is exposed as ${type}`);
    assert.ok(!name.endsWith('_total'), `${name} ends in _total, which promises monotonicity`);
  }
  assert.match(text, /# HELP qeed_operations Operations by name .*reset\(\) can zero it/);
  db.close();
});

test('a duration says milliseconds in its name and matches the recorded timing', () => {
  const db = new Qeed(':memory:');
  db.metrics.observe('write', 4);
  db.metrics.observe('write', 8);
  const text = db.prometheus();
  assert.match(text, /qeed_operation_duration_milliseconds\{op="write",stat="avg"\} 6/);
  assert.match(text, /qeed_operation_duration_milliseconds\{op="write",stat="min"\} 4/);
  assert.match(text, /qeed_operation_duration_milliseconds\{op="write",stat="max"\} 8/);
  assert.match(text, /qeed_operation_count\{op="write"\} 2/);
  db.close();
});

test('errors are labelled by code, without the error prefix', () => {
  const db = new Qeed(':memory:');
  db.metrics.increment('error.QEED_CLOSED');
  assert.match(db.prometheus(), /qeed_errors\{code="QEED_CLOSED"\} 1/);
  db.close();
});

test('the namespace breakdown is a labelled metric', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { namespace: 'one' });
  db.set('b', 2, { namespace: 'two' });
  const text = db.prometheus();
  assert.match(text, /qeed_namespace_keys\{namespace="one"\} 1/);
  assert.match(text, /qeed_namespace_keys\{namespace="two"\} 1/);
  db.close();
});

test('the prefix can be changed, and an empty one drops it', () => {
  const db = new Qeed(':memory:');
  assert.match(db.prometheus({ prefix: 'store' }), /^# HELP store_keys /m);
  assert.match(db.prometheus({ prefix: '' }), /^# HELP keys /m);
  db.close();
});

test('every name has one HELP and one TYPE line', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.metrics.observe('write', 1);
  const text = db.prometheus();
  const helps = [...text.matchAll(/^# HELP (\S+) /gm)].map((match) => match[1]);
  const types = names(text).map(([name]) => name);
  assert.deepEqual(helps, types);
  assert.equal(new Set(helps).size, helps.length);
  db.close();
});

test('the output ends with a newline and has no blank lines', () => {
  const db = new Qeed(':memory:');
  const text = db.prometheus();
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.includes('\n\n'));
  db.close();
});

test('prometheus needs an open handle', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.prometheus(), /closed/i);
});
