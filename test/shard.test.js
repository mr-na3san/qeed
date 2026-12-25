'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { hashKey } = require('../src/shard');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-shard-'));

function sharded(count = 4) {
  const dir = tmp();
  const files = Array.from({ length: count }, (_, index) => path.join(dir, `shard-${index}.sqlite`));
  const store = Qeed.sharded(files);
  return { dir, files, store };
}

test('keys land on one shard and read back', () => {
  const { dir, store } = sharded();
  for (let i = 0; i < 50; i += 1) store.set(`k${i}`, i);
  for (let i = 0; i < 50; i += 1) assert.equal(store.get(`k${i}`), i);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('keys spread over the shards', () => {
  const { dir, store } = sharded(4);
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < 400; i += 1) {
    store.set(`key-${i}`, i);
    counts[store.shardFor(`key-${i}`)] += 1;
  }
  assert.equal(counts.reduce((sum, value) => sum + value, 0), 400);
  for (const count of counts) assert.ok(count > 50, `shard distribution was ${counts.join(',')}`);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the hash is stable', () => {
  assert.equal(hashKey('user:1'), hashKey('user:1'));
  assert.notEqual(hashKey('user:1'), hashKey('user:2'));
  assert.equal(hashKey(''), 0x811c9dc5);
});

test('mget and mset work across shards', () => {
  const { dir, store } = sharded(3);
  const entries = Array.from({ length: 20 }, (_, index) => [`k${index}`, index]);
  const results = store.mset(entries);
  assert.equal(results.length, 20);
  assert.equal(results[0].created, true);
  const values = store.mget(['k0', 'missing', 'k19']);
  assert.deepEqual(values, [0, undefined, 19]);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('keys and entries merge and sort across shards', () => {
  const { dir, store } = sharded(3);
  store.mset([['b', 2], ['a', 1], ['d', 4], ['c', 3]]);
  assert.deepEqual(store.keys(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(store.entries().map((entry) => entry[0]), ['a', 'b', 'c', 'd']);
  assert.deepEqual(store.values(), [1, 2, 3, 4]);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('inc, push and setIf stay on the owning shard', () => {
  const { dir, store } = sharded(3);
  assert.equal(store.inc('n'), 1);
  assert.equal(store.inc('n'), 2);
  assert.equal(store.push('list', 'a'), 1);
  assert.equal(store.setIf('n', 2, 3), true);
  assert.equal(store.setIf('n', 2, 4), false);
  assert.equal(store.get('n'), 3);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stats adds up every shard', () => {
  const { dir, store } = sharded(3);
  for (let i = 0; i < 30; i += 1) store.set(`k${i}`, i);
  const stats = store.stats();
  assert.equal(stats.shards, 3);
  assert.equal(stats.keys, 30);
  assert.equal(stats.perShard.length, 3);
  assert.equal(stats.perShard.reduce((sum, shard) => sum + shard.keys, 0), 30);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('delete and has reach the owning shard', () => {
  const { dir, store } = sharded(2);
  store.set('gone', 1);
  assert.equal(store.has('gone'), true);
  assert.equal(store.delete('gone'), true);
  assert.equal(store.has('gone'), false);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('bad shard lists are refused', () => {
  assert.throws(() => Qeed.sharded([]), /non-empty array/);
  assert.throws(() => Qeed.sharded(['']), /file path/);
  assert.throws(() => Qeed.sharded(['/tmp/same.sqlite', '/tmp/same.sqlite']), /own file/);
  const { dir, store } = sharded(2);
  assert.throws(() => store.shardFor(''), /non-empty string/);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
