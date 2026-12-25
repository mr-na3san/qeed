'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function setup(fromCount = 4, toCount = 2) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-rebalance-'));
  const from = [];
  const to = [];
  for (let index = 0; index < fromCount; index += 1) from.push(path.join(dir, `old-${index}.sqlite`));
  for (let index = 0; index < toCount; index += 1) to.push(path.join(dir, `new-${index}.sqlite`));
  const open = (files) => Qeed.sharded(files, { autoSweep: false });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { from, to, open, cleanup };
}

test('every key lands in the new shard set with its value', () => {
  const { from, to, open, cleanup } = setup();
  const source = open(from);
  for (let index = 0; index < 50; index += 1) source.set(`k${index}`, { n: index });
  const report = source.rebalance(to);
  assert.deepEqual(report, { from: 4, to: 2, keys: 50, written: 50, skipped: 0, verified: 0 });
  const target = open(to);
  assert.equal(target.stats().keys, 50);
  assert.deepEqual(target.get('k7'), { n: 7 });
  assert.equal(target.stats().perShard.length, 2);
  source.close();
  target.close();
  cleanup();
});

test('verifying reads every value back and checks the count', () => {
  const { from, to, open, cleanup } = setup(3, 5);
  const source = open(from);
  for (let index = 0; index < 20; index += 1) source.set(`k${index}`, `value-${index}`);
  const report = source.rebalance(to, { verify: true });
  assert.equal(report.verified, 20);
  assert.equal(report.written, 20);
  source.close();
  cleanup();
});

test('a target that already holds data is refused unless overwrite is asked for', () => {
  const { from, to, open, cleanup } = setup();
  const source = open(from);
  source.set('a', 1);
  const target = open(to);
  target.set('existing', true);
  assert.throws(() => source.rebalance(to), (error) => {
    assert.equal(error.code, 'QEED_NOT_EMPTY');
    assert.equal(error.details.keys, 1);
    return true;
  });
  const report = source.rebalance(to, { overwrite: true });
  assert.equal(report.written, 1);
  assert.equal(open(to).get('a'), 1);
  source.close();
  target.close();
  cleanup();
});

test('overwrite replaces a value the target already has', () => {
  const { from, to, open, cleanup } = setup();
  const source = open(from);
  source.set('shared', 'from source');
  const target = open(to);
  target.set('shared', 'from target');
  const report = source.rebalance(to, { overwrite: true });
  assert.equal(report.written, 1);
  assert.equal(target.get('shared'), 'from source');
  source.close();
  target.close();
  cleanup();
});

test('namespaces travel with the keys', () => {
  const { from, to, open, cleanup } = setup();
  const source = open(from);
  source.set('k', 'default');
  source.set('k', 'other', { namespace: 'two' });
  source.rebalance(to);
  const target = open(to);
  assert.equal(target.get('k'), 'default');
  assert.equal(target.get('k', { namespace: 'two' }), 'other');
  source.close();
  target.close();
  cleanup();
});

test('an empty source and a bad target are handled', () => {
  const { from, to, open, cleanup } = setup();
  const source = open(from);
  const empty = source.rebalance(to);
  assert.equal(empty.keys, 0);
  assert.equal(empty.written, 0);
  assert.throws(() => source.rebalance([]), /rebalance needs a non-empty array/);
  assert.throws(() => source.rebalance('nope'), /rebalance needs a non-empty array/);
  source.close();
  cleanup();
});
