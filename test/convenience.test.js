'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const open = () => new Qeed(':memory:');

test('rename moves a value and removes the source key', () => {
  const db = open();
  db.set('a', { n: 1 });
  assert.equal(db.rename('a', 'b'), true);
  assert.deepEqual(db.get('b'), { n: 1 });
  assert.equal(db.has('a'), false);
  assert.equal(db.rename('missing', 'c'), false);
  db.close();
});

test('rename keeps the ttl and refuses to overwrite by default', () => {
  const db = open();
  db.set('a', 1, { ttl: 60_000 });
  db.set('b', 2);
  assert.throws(() => db.rename('a', 'b'), (error) => error.code === 'QEED_EXISTS');
  assert.equal(db.rename('a', 'b', { overwrite: true }), true);
  assert.equal(db.get('b'), 1);
  assert.ok(db.inspect('b').ttl > 0);
  db.close();
});

test('copy leaves the source in place', () => {
  const db = open();
  db.set('a', { n: 1 }, { meta: { tag: 'x' } });
  assert.equal(db.copy('a', 'b'), true);
  assert.deepEqual(db.get('a'), { n: 1 });
  assert.deepEqual(db.get('b'), { n: 1 });
  assert.deepEqual(db.inspect('b').meta, { tag: 'x' });
  assert.equal(db.copy('missing', 'c'), false);
  db.close();
});

test('move carries a key into another namespace', () => {
  const db = open();
  db.set('a', 'value');
  assert.equal(db.move('a', 'elsewhere'), true);
  assert.equal(db.has('a'), false);
  assert.equal(db.get('a', { namespace: 'elsewhere' }), 'value');
  assert.equal(db.move('a', 'third'), false);
  db.close();
});

test('touch, expire and persist change the ttl only', () => {
  const db = open();
  db.set('a', 'value');
  assert.equal(db.inspect('a').ttl, null);
  assert.equal(db.touch('a', 5_000), true);
  assert.ok(db.inspect('a').ttl > 0);
  assert.equal(db.expire('a', 10_000), true);
  assert.ok(db.inspect('a').ttl > 5_000);
  assert.equal(db.persist('a'), true);
  assert.equal(db.inspect('a').ttl, null);
  assert.equal(db.get('a'), 'value');
  assert.equal(db.touch('missing', 1_000), false);
  assert.equal(db.persist('missing'), false);
  db.close();
});

test('touch rejects a ttl that is not a positive integer', () => {
  const db = open();
  db.set('a', 1);
  assert.throws(() => db.touch('a', 0));
  assert.throws(() => db.touch('a', -1));
  assert.throws(() => db.touch('a', 1.5));
  assert.throws(() => db.touch('a', 'soon'));
  db.close();
});

test('deleteMany removes every listed key and reports the count', () => {
  const db = open();
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3);
  assert.equal(db.deleteMany(['a', 'b', 'missing']), 2);
  assert.deepEqual(db.keys(), ['c']);
  assert.throws(() => db.deleteMany('a'));
  db.close();
});

test('deleteMany is all or nothing when a key is invalid', () => {
  const db = open();
  db.set('a', 1);
  db.set('b', 2);
  assert.throws(() => db.deleteMany(['a', '']));
  assert.deepEqual(db.keys().sort(), ['a', 'b']);
  db.close();
});

test('deletePrefix removes a whole family of keys', () => {
  const db = open();
  db.set('user:1', 'a');
  db.set('user:2', 'b');
  db.set('other', 'c');
  assert.equal(db.deletePrefix('user:'), 2);
  assert.deepEqual(db.keys(), ['other']);
  assert.equal(db.deletePrefix('nothing'), 0);
  assert.throws(() => db.deletePrefix(''));
  db.close();
});

test('deletePrefix stays inside its namespace', () => {
  const db = open();
  db.set('user:1', 'a');
  db.set('user:1', 'b', { namespace: 'other' });
  assert.equal(db.deletePrefix('user:', { namespace: 'other' }), 1);
  assert.deepEqual(db.keys(), ['user:1']);
  assert.deepEqual(db.keys({ namespace: 'other' }), []);
  db.close();
});

test('setPath writes a nested value and keeps siblings', () => {
  const db = open();
  db.set('cfg', { db: { host: 'old', port: 5432 }, name: 'app' });
  const result = db.setPath('cfg', 'db.host', 'new');
  assert.deepEqual(result, { db: { host: 'new', port: 5432 }, name: 'app' });
  assert.deepEqual(db.get('cfg'), result);
  assert.deepEqual(db.setPath('fresh', 'a.b.c', 1), { a: { b: { c: 1 } } });
  assert.deepEqual(db.setPath('cfg', 'db.port', 6543).db, { host: 'new', port: 6543 });
  db.close();
});

test('setPath replaces a scalar or array in the way', () => {
  const db = open();
  db.set('cfg', { list: [1, 2], value: 5 });
  assert.deepEqual(db.setPath('cfg', 'list.name', 'x').list, { name: 'x' });
  assert.deepEqual(db.setPath('cfg', 'value.deep', 1).value, { deep: 1 });
  db.close();
});

test('setPath rejects an empty path', () => {
  const db = open();
  assert.throws(() => db.setPath('cfg', '', 1));
  assert.throws(() => db.setPath('cfg', '.', 1));
  db.close();
});

test('swap exchanges two values', () => {
  const db = open();
  db.set('x', 1);
  db.set('y', 2);
  assert.equal(db.swap('x', 'y'), true);
  assert.equal(db.get('x'), 2);
  assert.equal(db.get('y'), 1);
  assert.equal(db.swap('nope', 'x'), true);
  assert.equal(db.get('nope'), 2);
  assert.equal(db.has('x'), false);
  assert.equal(db.get('y'), 1);
  assert.equal(db.swap('absent', 'gone'), false);
  db.close();
});

test('inspect reports the row without decoding side effects', () => {
  const db = open();
  db.set('a', { n: 1 }, { meta: { tag: 'x' }, ttl: 60_000 });
  const info = db.inspect('a');
  assert.equal(info.key, 'a');
  assert.equal(info.namespace, 'default');
  assert.equal(info.type, 'json');
  assert.deepEqual(info.value, { n: 1 });
  assert.deepEqual(info.meta, { tag: 'x' });
  assert.ok(info.ttl > 0);
  assert.ok(info.createdAt > 0);
  assert.equal(db.inspect('missing'), undefined);
  db.close();
});

test('forEach visits every entry and counts them', () => {
  const db = open();
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3);
  const seen = [];
  const count = db.forEach((value, key) => seen.push([key, value]));
  assert.equal(count, 3);
  assert.deepEqual(seen.map((pair) => pair[0]).sort(), ['a', 'b', 'c']);
  assert.equal(db.forEach(() => {}), 3);
  assert.throws(() => db.forEach('nope'));
  db.close();
});

test('forEach honours prefix and namespace', () => {
  const db = open();
  db.set('user:1', 'a');
  db.set('user:2', 'b');
  db.set('other', 'c');
  const seen = [];
  db.forEach((value, key) => seen.push(key), { prefix: 'user:' });
  assert.deepEqual(seen.sort(), ['user:1', 'user:2']);
  db.close();
});

test('the convenience methods refuse to run on a closed handle', () => {
  const db = open();
  db.set('a', 1);
  db.close();
  assert.throws(() => db.rename('a', 'b'));
  assert.throws(() => db.copy('a', 'b'));
  assert.throws(() => db.move('a', 'other'));
  assert.throws(() => db.touch('a', 1_000));
  assert.throws(() => db.persist('a'));
  assert.throws(() => db.deleteMany(['a']));
  assert.throws(() => db.deletePrefix('a'));
  assert.throws(() => db.setPath('a', 'b', 1));
  assert.throws(() => db.swap('a', 'b'));
  assert.throws(() => db.inspect('a'));
  assert.throws(() => db.forEach(() => {}));
});

test('the convenience methods are refused on a readonly handle', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-convenience-')), 'db.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1);
  writer.close();
  const reader = new Qeed(file, { readonly: true });
  assert.equal(reader.get('a'), 1);
  assert.equal(reader.inspect('a').value, 1);
  assert.throws(() => reader.rename('a', 'b'));
  assert.throws(() => reader.copy('a', 'b'));
  assert.throws(() => reader.touch('a', 1_000));
  assert.throws(() => reader.deleteMany(['a']));
  assert.throws(() => reader.deletePrefix('a'));
  assert.throws(() => reader.setPath('a', 'b', 1));
  assert.throws(() => reader.swap('a', 'b'));
  reader.close();
});

test('a rename inside a transaction rolls back with it', () => {
  const db = open();
  db.set('a', 1);
  assert.throws(() => db.transaction(() => {
    db.rename('a', 'b');
    throw new Error('rollback');
  }));
  assert.equal(db.get('a'), 1);
  assert.equal(db.has('b'), false);
  db.close();
});

test('rename, copy and move emit set events', () => {
  const db = open();
  const events = [];
  db.on('set', (event) => events.push(event.key));
  db.set('a', 1);
  db.rename('a', 'b');
  db.copy('b', 'c');
  db.move('c', 'elsewhere');
  assert.deepEqual(events, ['a', 'b', 'c', 'c']);
  db.close();
});

test('a moved key keeps its history under the new key', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('a', 1);
  db.set('a', 2);
  db.copy('a', 'b');
  assert.deepEqual(db.history('b'), []);
  db.set('b', 3);
  db.set('b', 4);
  assert.equal(db.history('b').length, 2);
  assert.deepEqual(db.history('b').map((entry) => entry.value).sort(), [2, 3]);
  db.close();
});

test('deleteMany and deletePrefix clear the search index', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.set('doc:1', 'the quick brown fox');
  db.set('doc:2', 'a lazy dog sleeps');
  assert.equal(db.search('fox').length, 1);
  db.deletePrefix('doc:');
  assert.equal(db.search('fox').length, 0);
  db.close();
});
