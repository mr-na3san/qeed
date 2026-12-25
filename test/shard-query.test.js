'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function setup(count = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-shard-q-'));
  const files = [];
  for (let index = 0; index < count; index += 1) files.push(path.join(dir, `shard-${index}.sqlite`));
  const open = () => Qeed.sharded(files, { autoSweep: false });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, files, open, cleanup };
}

test('count sums every shard', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 30; index += 1) sharded.set(`k${index}`, { n: index });
  assert.equal(sharded.query().count(), 30);
  assert.equal(sharded.query().exists(), true);
  sharded.close();
  cleanup();
});

test('get merges rows from every shard in key order', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 12; index += 1) sharded.set(`k${index}`, { n: index });
  const rows = sharded.query().get();
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.map((row) => row.key), [...rows.map((row) => row.key)].sort());
  assert.deepEqual(rows[0].value, { n: rows[0].key === 'k0' ? 0 : rows[0].value.n });
  sharded.close();
  cleanup();
});

test('limit and offset apply to the merged result, not per shard', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 30; index += 1) sharded.set(`k${index}`, { n: index });
  const firstThree = sharded.query().limit(3).get();
  assert.equal(firstThree.length, 3);
  assert.deepEqual(firstThree.map((row) => row.key), ['k0', 'k1', 'k10']);
  const tail = sharded.query().offset(28).limit(5).get();
  assert.deepEqual(tail.map((row) => row.key), ['k8', 'k9']);
  sharded.close();
  cleanup();
});

test('sort orders across shards', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 10; index += 1) sharded.set(`k${index}`, { n: index });
  const descending = sharded.query().sort('n', 'desc').limit(3).get();
  assert.deepEqual(descending.map((row) => row.value.n), [9, 8, 7]);
  const ascending = sharded.query().sort('n', 'asc').limit(3).get();
  assert.deepEqual(ascending.map((row) => row.value.n), [0, 1, 2]);
  sharded.close();
  cleanup();
});

test('where filters inside each shard', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 20; index += 1) sharded.set(`k${index}`, { even: index % 2 === 0 });
  const rows = sharded.query().where('even', true).get();
  assert.equal(rows.length, 10);
  assert.equal(rows.every((row) => row.value.even === true), true);
  sharded.close();
  cleanup();
});

test('first returns the first merged row and pluck narrows the result', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  for (let index = 0; index < 9; index += 1) sharded.set(`k${index}`, { n: index });
  assert.equal(sharded.query().first().key, 'k0');
  const plucked = sharded.query().pluck('n').limit(3).get();
  assert.equal(plucked.length, 3);
  assert.equal(plucked.every((value) => typeof value === 'number'), true);
  sharded.close();
  cleanup();
});

test('a lock name routes to one shard, so two handles agree', () => {
  const { open, cleanup } = setup();
  const first = open();
  const second = open();
  const held = first.acquireLock('job:1', { ttl: 5000 });
  assert.ok(held, 'the first handle should get the lock');
  assert.equal(second.acquireLock('job:1', { ttl: 5000 }), null);
  assert.equal(second.shardFor('job:1'), first.shardFor('job:1'));
  assert.equal(first.releaseLock('job:1', held.token), true);
  const again = second.acquireLock('job:1', { ttl: 5000 });
  assert.ok(again, 'the second handle should get it after the release');
  second.releaseLock('job:1', again.token);
  first.close();
  second.close();
  cleanup();
});

test('withLock runs the callback and releases the lock', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  const result = sharded.withLock('job:2', () => 'done', { ttl: 5000 });
  assert.equal(result, 'done');
  assert.equal(sharded.locks().length, 0);
  sharded.close();
  cleanup();
});

test('locks and purgeLocks cover every shard', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
  const held = names.map((name) => sharded.acquireLock(name, { ttl: 60 }));
  assert.equal(held.every((lock) => lock !== null), true);
  assert.equal(sharded.locks().length, names.length);
  const until = Date.now() + 90;
  while (Date.now() < until) {}
  assert.equal(sharded.purgeLocks(), names.length);
  assert.equal(sharded.locks().length, 0);
  sharded.close();
  cleanup();
});

test('releasing with the wrong token does nothing', () => {
  const { open, cleanup } = setup();
  const sharded = open();
  const held = sharded.acquireLock('job:3', { ttl: 5000 });
  assert.equal(sharded.releaseLock('job:3', 'not-the-token'), false);
  assert.equal(sharded.locks().length, 1);
  assert.equal(sharded.releaseLock('job:3', held.token), true);
  sharded.close();
  cleanup();
});
