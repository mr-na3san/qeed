'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const seed = () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  for (let index = 1; index <= 9; index += 1) db.set(`user:0${index}`, { n: index });
  db.set('other:1', 'x');
  return db;
};

test('count reports the live keys in a namespace', () => {
  const db = seed();
  assert.equal(db.count(), 10);
  assert.equal(db.count({ prefix: 'user:' }), 9);
  assert.equal(db.count({ namespace: 'other' }), 0);
  db.close();
});

test('count skips expired keys', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2, { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  assert.equal(db.count(), 1);
  db.close();
});

test('count takes a glob match and refuses both prefix and match', () => {
  const db = seed();
  assert.equal(db.count({ match: 'user:0[12]' }), 2);
  assert.equal(db.count({ match: 'user:*' }), 9);
  assert.throws(() => db.count({ prefix: 'user:', match: 'user:*' }), /prefix or match/);
  db.close();
});

test('scans can run in reverse key order', () => {
  const db = seed();
  assert.deepEqual(db.keys({ prefix: 'user:', reverse: true, limit: 3 }), ['user:09', 'user:08', 'user:07']);
  assert.deepEqual(db.keys({ reverse: true, limit: 1 }), ['user:09']);
  const values = db.values({ prefix: 'user:0', reverse: true, limit: 2 });
  assert.deepEqual(values, [{ n: 9 }, { n: 8 }]);
  db.close();
});

test('scans accept a glob match', () => {
  const db = seed();
  assert.deepEqual(db.keys({ match: 'other:*' }), ['other:1']);
  assert.deepEqual(db.keys({ match: 'user:0?' }), ['user:01', 'user:02', 'user:03', 'user:04', 'user:05', 'user:06', 'user:07', 'user:08', 'user:09']);
  assert.throws(() => db.keys({ prefix: 'user:', match: 'user:*' }), /prefix or match/);
  db.close();
});

test('page walks a keyset cursor forward', () => {
  const db = seed();
  const first = db.page({ prefix: 'user:', limit: 4 });
  assert.deepEqual(first.entries.map((entry) => entry[0]), ['user:01', 'user:02', 'user:03', 'user:04']);
  assert.equal(first.cursor, 'user:04');
  assert.equal(first.hasMore, true);
  const second = db.page({ prefix: 'user:', limit: 4, after: first.cursor });
  assert.deepEqual(second.entries.map((entry) => entry[0]), ['user:05', 'user:06', 'user:07', 'user:08']);
  const third = db.page({ prefix: 'user:', limit: 4, after: second.cursor });
  assert.deepEqual(third.entries.map((entry) => entry[0]), ['user:09']);
  assert.equal(third.hasMore, false);
  const empty = db.page({ prefix: 'user:', limit: 4, after: third.cursor });
  assert.deepEqual(empty.entries, []);
  assert.equal(empty.cursor, null);
  assert.equal(empty.hasMore, false);
  db.close();
});

test('a page does not shift when a row is inserted behind the cursor', () => {
  const db = seed();
  const first = db.page({ prefix: 'user:', limit: 3 });
  db.set('user:00', { n: 0 });
  const second = db.page({ prefix: 'user:', limit: 3, after: first.cursor });
  assert.deepEqual(second.entries.map((entry) => entry[0]), ['user:04', 'user:05', 'user:06']);
  db.close();
});

test('page walks backward in reverse order', () => {
  const db = seed();
  const first = db.page({ prefix: 'user:', limit: 3, reverse: true });
  assert.deepEqual(first.entries.map((entry) => entry[0]), ['user:09', 'user:08', 'user:07']);
  const second = db.page({ prefix: 'user:', limit: 3, reverse: true, after: first.cursor });
  assert.deepEqual(second.entries.map((entry) => entry[0]), ['user:06', 'user:05', 'user:04']);
  db.close();
});

test('page rejects a bad cursor and a bad size', () => {
  const db = seed();
  assert.throws(() => db.page({ after: '' }), /key to start after/);
  assert.throws(() => db.page({ after: 5 }), /key to start after/);
  assert.throws(() => db.page({ limit: 0 }), /limit/);
  db.close();
});

test('stat reports the stored size and timestamps of one key', () => {
  const db = seed();
  const info = db.stat('user:01');
  assert.equal(info.key, 'user:01');
  assert.equal(info.namespace, 'app');
  assert.equal(info.type, 'json');
  assert.ok(info.bytes > 0);
  assert.equal(info.metaBytes, 0);
  assert.equal(info.ttl, null);
  assert.ok(info.createdAt > 0);
  const blob = new Qeed(':memory:');
  blob.set('raw', Buffer.alloc(32, 1));
  assert.equal(blob.stat('raw').bytes, 32);
  assert.equal(blob.stat('raw').type, 'buffer');
  blob.close();
  db.close();
});

test('stat counts the meta bytes and reports the remaining ttl', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { meta: { tier: 'gold' }, ttl: 60_000 });
  const info = db.stat('a');
  assert.ok(info.metaBytes > 0);
  assert.ok(info.ttl > 0);
  assert.equal(db.stat('missing'), undefined);
  db.close();
});

test('stat hides an expired key', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  assert.equal(db.stat('a'), undefined);
  db.close();
});

test('getMeta and setMeta leave the value alone', () => {
  const db = new Qeed(':memory:');
  db.set('a', { keep: true }, { meta: { tier: 'gold' } });
  assert.deepEqual(db.getMeta('a'), { tier: 'gold' });
  assert.equal(db.setMeta('a', { tier: 'silver', owner: 'ada' }), true);
  assert.deepEqual(db.getMeta('a'), { tier: 'silver', owner: 'ada' });
  assert.deepEqual(db.get('a'), { keep: true });
  assert.equal(db.getMeta('missing'), undefined);
  assert.equal(db.setMeta('missing', { a: 1 }), false);
  db.close();
});

test('setMeta keeps an existing ttl', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { ttl: 60_000 });
  db.setMeta('a', { tier: 'gold' });
  const info = db.stat('a');
  assert.ok(info.ttl > 0);
  assert.deepEqual(db.getMeta('a'), { tier: 'gold' });
  db.close();
});

test('getMeta returns null when the key has no meta', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.equal(db.getMeta('a'), null);
  db.close();
});

test('the meta and stat calls refuse a closed handle', () => {
  const db = seed();
  db.close();
  assert.throws(() => db.count());
  assert.throws(() => db.page({}));
  assert.throws(() => db.stat('user:01'));
  assert.throws(() => db.getMeta('user:01'));
  assert.throws(() => db.setMeta('user:01', {}));
});

test('setMeta is refused on a readonly handle', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-meta-')), 'db.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1, { meta: { tier: 'gold' } });
  writer.close();
  const reader = new Qeed(file, { readonly: true });
  assert.deepEqual(reader.getMeta('a'), { tier: 'gold' });
  assert.throws(() => reader.setMeta('a', { tier: 'silver' }));
  reader.close();
});
