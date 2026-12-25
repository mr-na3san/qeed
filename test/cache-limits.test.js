'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('cacheMaxBytes evicts least recently used entries', () => {
  const db = new Qeed(':memory:', { cacheEntries: 100, cacheMaxBytes: 200 });
  for (let i = 0; i < 10; i += 1) db.set(`k${i}`, 'x'.repeat(40));
  const stats = db.cache.stats();
  assert.ok(stats.entries < 10);
  assert.ok(stats.bytes <= 200);
  assert.equal(db.get('k9'), 'x'.repeat(40));
  db.close();
});

test('a cache entry is kept warm by a read', () => {
  const db = new Qeed(':memory:', { cacheEntries: 2, cacheMaxBytes: 0 });
  db.set('a', 1);
  db.set('b', 2);
  db.get('a');
  db.set('c', 3);
  assert.equal(db.cache.stats().entries, 2);
  assert.equal(db.get('a'), 1);
  db.cache.clear();
  assert.equal(db.get('b'), 2);
  db.close();
});

test('maxKeys evicts the oldest keys in a namespace', () => {
  const db = new Qeed(':memory:', { maxKeys: 3 });
  const evicted = [];
  db.on('evict', ({ key }) => evicted.push(key));
  for (let i = 0; i < 6; i += 1) db.set(`k${i}`, i);
  assert.deepEqual(db.keys(), ['k3', 'k4', 'k5']);
  assert.deepEqual(evicted, ['k0', 'k1', 'k2']);
  db.close();
});

test('maxKeys never evicts the key that was just written', () => {
  const db = new Qeed(':memory:', { maxKeys: 1 });
  db.set('first', 1);
  db.set('second', 2);
  assert.equal(db.get('second'), 2);
  assert.equal(db.has('first'), false);
  db.close();
});

test('maxKeys leaves other namespaces alone', () => {
  const db = new Qeed(':memory:', { maxKeys: 1, namespace: 'small' });
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3, { namespace: 'big' });
  db.set('d', 4, { namespace: 'big' });
  assert.equal(db.keys({ namespace: 'big' }).length, 1);
  assert.equal(db.keys().length, 1);
  db.close();
});

test('maxKeys of zero means no eviction at all', () => {
  const db = new Qeed(':memory:', { maxKeys: 0 });
  for (let i = 0; i < 50; i += 1) db.set(`k${i}`, i);
  assert.equal(db.stats().keys, 50);
  db.close();
});

test('an evicted key is gone from the file, not only from the cache', () => {
  const db = new Qeed(':memory:', { maxKeys: 2 });
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3);
  db.cache.clear();
  assert.equal(db.get('a'), undefined);
  assert.equal(db.get('c'), 3);
  db.close();
});
