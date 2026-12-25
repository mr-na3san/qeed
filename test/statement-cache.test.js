'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a repeated statement is prepared once and then hits the cache', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 10; index += 1) db.set(`k:${index}`, { index });
  db.query().where('index', 'gte', 0).limit(5).get();
  db.query().where('index', 'gte', 0).limit(5).get();
  const cache = db.statementCache();
  assert.equal(cache.misses, 1);
  assert.equal(cache.hits, 1);
  assert.equal(cache.size, 1);
  assert.equal(cache.hitRate, 0.5);
  db.close();
});

test('the cache never holds more statements than the limit', () => {
  const db = new Qeed(':memory:', { statementCacheEntries: 2 });
  for (let index = 0; index < 10; index += 1) db.set(`k:${index}`, { index, other: index * 2 });
  db.query().where('index', 'gte', 0).get();
  db.query().where('other', 'gte', 0).get();
  db.query().where('index', 'lte', 5).get();
  const cache = db.statementCache();
  assert.equal(cache.limit, 2);
  assert.equal(cache.size, 2);
  assert.ok(cache.evictions >= 1);
  db.close();
});

test('the default limit is a hundred and is reported', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.statementCache().limit, 100);
  assert.deepEqual(db.statementCache(), { limit: 100, size: 0, hits: 0, misses: 0, evictions: 0, hitRate: 0 });
  db.close();
});

test('the limit is validated', () => {
  assert.throws(() => new Qeed(':memory:', { statementCacheEntries: 0 }), /statementCacheEntries/);
  assert.throws(() => new Qeed(':memory:', { statementCacheEntries: 'many' }), /statementCacheEntries/);
});

test('the report needs an open handle', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.statementCache(), /closed/i);
});
