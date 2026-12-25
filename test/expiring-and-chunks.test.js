'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('expiring lists keys with a ttl, soonest first', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('soon', 1, { ttl: 100 });
  db.set('later', 2, { ttl: 5_000 });
  db.set('forever', 3);
  assert.deepEqual(db.expiring().map((row) => row.key), ['soon', 'later']);
  assert.deepEqual(db.expiring()[0], { key: 'soon', namespace: 'default', expiresAt: 1_100, inMs: 100 });
  db.close();
});

test('a window narrows the list to what expires inside it', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('soon', 1, { ttl: 100 });
  db.set('later', 2, { ttl: 5_000 });
  assert.deepEqual(db.expiring({ withinMs: 200 }).map((row) => row.key), ['soon']);
  assert.deepEqual(db.expiring({ withinMs: 0 }).map((row) => row.key), []);
  db.close();
});

test('a key that has passed its expiry is not listed, because it is gone', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('gone', 1, { ttl: 100 });
  clock = 2_000;
  assert.deepEqual(db.expiring(), []);
  db.close();
});

test('a namespace narrows it further', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { ttl: 60_000, namespace: 'one' });
  db.set('b', 2, { ttl: 60_000, namespace: 'two' });
  assert.deepEqual(db.expiring({ namespace: 'one' }).map((row) => row.key), ['a']);
  assert.equal(db.expiring().length, 2);
  db.close();
});

test('the list is bounded and validated', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 5; index += 1) db.set(`k:${index}`, index, { ttl: 60_000 });
  assert.equal(db.expiring({ limit: 2 }).length, 2);
  assert.throws(() => db.expiring({ limit: 0 }), /limit/);
  assert.throws(() => db.expiring({ withinMs: -1 }), /withinMs/);
  db.close();
});

test('a chunked mset writes everything and commits in pieces', () => {
  const db = new Qeed(':memory:');
  const entries = [];
  for (let index = 0; index < 10; index += 1) entries.push([`k:${index}`, { index }]);
  const results = db.mset(entries, { chunkSize: 3 });
  assert.equal(results.length, 10);
  assert.equal(db.keys({ limit: 100 }).length, 10);
  assert.equal(db.get('k:9').index, 9);
  db.close();
});

test('a chunked write is not atomic, and leaves the chunks that committed', () => {
  const db = new Qeed(':memory:', { allowKeys: ['ok:*'] });
  const entries = [['ok:1', 1], ['ok:2', 2], ['bad:1', 3], ['ok:4', 4]];
  assert.throws(() => db.mset(entries, { chunkSize: 2 }), /allowlist|outside/i);
  assert.deepEqual(db.keys({ limit: 10 }), ['ok:1', 'ok:2']);
  db.close();
});

test('an unchunked write of the same entries leaves nothing behind', () => {
  const db = new Qeed(':memory:', { allowKeys: ['ok:*'] });
  const entries = [['ok:1', 1], ['ok:2', 2], ['bad:1', 3], ['ok:4', 4]];
  assert.throws(() => db.mset(entries));
  assert.deepEqual(db.keys({ limit: 10 }), []);
  db.close();
});

test('the chunk size is validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.mset([['a', 1]], { chunkSize: 0 }), /chunkSize/);
  assert.throws(() => db.mset([['a', 1]], { chunkSize: 'many' }), /chunkSize/);
  db.close();
});
