'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { QeedError } = require('../src/core/errors');
const { walkOptions } = require('./helpers/options-walk');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');

test('every method that takes options refuses a non-object in that position', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-options-'));
  const db = new Qeed(path.join(dir, 'app.sqlite'), { history: true });
  try {
    db.set('k', 1);
    db.set('k', 2);
    const calls = [
      ['set', () => db.set('x', 1, 42)],
      ['get', () => db.get('k', 42)],
      ['has', () => db.has('k', 'ns')],
      ['delete', () => db.delete('k', 42)],
      ['keys', () => db.keys(-1)],
      ['values', () => db.values([])],
      ['count', () => db.count('all')],
      ['page', () => db.page(1)],
      ['stats', () => db.stats(42)],
      ['changes', () => db.changes(1)],
      ['history', () => db.history('k', 42)],
      ['revert', () => db.revert('k', -1)],
      ['at', () => db.at(Date.now(), -1)],
      ['purgeLocks', () => db.purgeLocks(-1)],
      ['acquireLock', () => db.acquireLock('name', 42)],
      ['queue', () => db.queue('jobs', 42)],
      ['collection', () => db.collection('users', 'shape')],
      ['search', () => db.search('text', 'limit')],
      ['exportCSV', () => db.exportCSV(path.join(dir, 'x.csv'), 42)],
      ['flushMetrics', () => db.flushMetrics('now')],
      ['derivedKeys', () => db.derivedKeys('all')]
    ];
    for (const [name, call] of calls) {
      assert.throws(
        call,
        (error) => error instanceof QeedError && error.code === 'QEED_INVALID_VALUE' && error.message.includes(name),
        `${name} accepted a non-object options argument`
      );
    }
    assert.equal(db.get('k'), 2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the guard is in every method that declares an options argument', () => {
  const methods = [...walkOptions(SOURCE).keys()];
  assert.ok(methods.length >= 90, `expected the public surface to be large, found ${methods.length}`);
  const missing = methods.filter((name) => !SOURCE.includes(`optionsObject(options, '${name}'`));
  assert.deepEqual(missing, [], `these methods take options without checking the argument: ${missing.join(', ')}`);
});

test('the walker sees a plain method, a static, an async method, a generator and one without a default', () => {
  const mutation = `
  async zzzAsync(options = {}) {
  }

  static zzzNoDefault(options) {
  }

  *zzzGenerator(options = {}) {
  }

  static zzzStatic(options = {}) {
  }
`;
  const walked = walkOptions(SOURCE + mutation);
  for (const name of ['zzzAsync', 'zzzGenerator', 'zzzStatic', 'zzzNoDefault']) {
    assert.ok(walked.has(name), `the walker did not see ${name}, so a method of that shape could skip the guard`);
    assert.ok(!SOURCE.includes(`optionsObject(options, '${name}'`), `${name} is already guarded in the real source`);
  }
});

test('the metrics histogram refuses a bad name or bucket list with a coded error', () => {
  const db = new Qeed(':memory:');
  try {
    for (const [label, call] of [
      ['empty name', () => db.metrics.histogram('')],
      ['non-string name', () => db.metrics.histogram(42)],
      ['empty buckets', () => db.metrics.histogram('ok', [])],
      ['non-numeric buckets', () => db.metrics.histogram('ok', ['wide'])],
      ['buckets not a list', () => db.metrics.histogram('ok', 5)]
    ]) {
      assert.throws(
        call,
        (error) => error instanceof QeedError && error.code === 'QEED_VALIDATION',
        `histogram accepted ${label}`
      );
    }
    const histogram = db.metrics.histogram('latency', [10, 100]);
    histogram.observe(50);
    assert.equal(histogram.observe(200).count, 2);
  } finally {
    db.close();
  }
});
