'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('mget keeps the order of the keys and reports missing ones', () => {
  const db = new Qeed(':memory:');
  db.mset([['a', 1], ['b', { x: 2 }], ['c', 'three']]);
  assert.deepEqual(db.mget(['c', 'missing', 'a']), ['three', undefined, 1]);
  db.close();
});

test('mget reads one namespace at a time', () => {
  const db = new Qeed(':memory:', { namespace: 'one' });
  db.set('k', 1);
  db.set('k', 2, { namespace: 'two' });
  assert.deepEqual(db.mget(['k']), [1]);
  assert.deepEqual(db.mget(['k'], { namespace: 'two' }), [2]);
  db.close();
});

test('mget refuses a non array and very large batches', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.mget('a'), /array of keys/);
  assert.throws(() => db.mget(new Array(100_001).fill('k')), /at most/);
  db.close();
});

test('mset accepts pairs, records and a plain object', () => {
  const db = new Qeed(':memory:');
  db.mset([['a', 1]]);
  db.mset([{ key: 'b', value: 2, options: { ttl: 60_000 } }]);
  db.mset({ c: 3 });
  assert.deepEqual(db.mget(['a', 'b', 'c']), [1, 2, 3]);
  assert.equal(db.setIf('b', 2, 2) , true);
  db.close();
});

test('mset reports one result per entry', () => {
  const db = new Qeed(':memory:');
  const results = db.mset([['a', 1], ['a', 2]]);
  assert.equal(results.length, 2);
  assert.equal(results[0].created, true);
  assert.equal(results[1].created, false);
  db.close();
});

test('mset is all or nothing', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.mset([['ok', 1], ['bad', () => 1]]));
  assert.equal(db.has('ok'), false);
  db.close();
});

test('batch runs mixed operations in order and reports each result', () => {
  const db = new Qeed(':memory:');
  const results = db.batch([
    { type: 'set', key: 'n', value: 1 },
    { type: 'inc', key: 'n', amount: 4 },
    { type: 'push', key: 'list', value: 'a' },
    { type: 'push', key: 'list', value: ['b', 'c'] },
    { type: 'merge', key: 'user', value: { name: 'Ada' } },
    { type: 'delete', key: 'n' }
  ]);
  assert.equal(results[1], 5);
  assert.equal(results[3], 3);
  assert.equal(results[5], true);
  assert.deepEqual(db.get('list'), ['a', 'b', 'c']);
  assert.deepEqual(db.get('user'), { name: 'Ada' });
  assert.equal(db.has('n'), false);
  db.close();
});

test('batch rolls back every operation when one fails', () => {
  const db = new Qeed(':memory:');
  db.set('list', 'not a list');
  assert.throws(() => db.batch([
    { type: 'set', key: 'a', value: 1 },
    { type: 'push', key: 'list', value: 1 }
  ]), /array/);
  assert.equal(db.has('a'), false);
  assert.equal(db.get('list'), 'not a list');
  db.close();
});

test('batch rejects an unknown operation', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.batch([{ type: 'explode', key: 'a' }]), /does not know/);
  assert.throws(() => db.batch('nope'), /array of operations/);
  assert.throws(() => db.batch([null]), /must be objects/);
  db.close();
});

test('many is an alias for batch', () => {
  const db = new Qeed(':memory:');
  db.many([{ type: 'set', key: 'a', value: 1 }]);
  assert.equal(db.get('a'), 1);
  db.close();
});

test('iterate walks keys in order with paging', async () => {
  const db = new Qeed(':memory:');
  db.mset([['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]]);
  const seen = [];
  for await (const [key, value] of db.iterate({ batchSize: 2 })) seen.push([key, value]);
  assert.deepEqual(seen, [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]]);
  db.close();
});

test('iterate can walk backwards, filter by prefix and stop at a limit', async () => {
  const db = new Qeed(':memory:');
  db.mset({ 'u:1': 1, 'u:2': 2, 'u:3': 3, 'v:1': 4 });
  const backwards = [];
  for await (const [key] of db.iterate({ reverse: true, batchSize: 1 })) backwards.push(key);
  assert.deepEqual(backwards, ['v:1', 'u:3', 'u:2', 'u:1']);
  const prefixed = [];
  for await (const [key] of db.iterate({ prefix: 'u:', limit: 2 })) prefixed.push(key);
  assert.deepEqual(prefixed, ['u:1', 'u:2']);
  db.close();
});

test('iterate skips expired keys', async () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  db.set('live', 1);
  db.set('dead', 2, { ttl: 5 });
  const until = Date.now() + 15;
  while (Date.now() < until) {  }
  const seen = [];
  for await (const [key] of db.iterate()) seen.push(key);
  assert.deepEqual(seen, ['live']);
  db.close();
});

test('iterate validates its options', async () => {
  const db = new Qeed(':memory:');
  await assert.rejects(async () => {
    for await (const entry of db.iterate({ batchSize: 0 })) entry;
  }, /batchSize/);
  await assert.rejects(async () => {
    for await (const entry of db.iterate({ limit: -1 })) entry;
  }, /limit/);
  db.close();
});
