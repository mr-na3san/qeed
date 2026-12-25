'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const fill = (db, count) => {
  for (let index = 0; index < count; index += 1) db.set(`k:${index}`, { index });
};

test('with no reads to judge by, the size does not move', () => {
  const db = new Qeed(':memory:', { cacheEntries: 10 });
  fill(db, 20);
  const adapted = db.adaptCache();
  assert.equal(adapted.changed, false);
  assert.equal(adapted.reason, 'no reads to judge by');
  assert.equal(db.stats().cache.maxEntries, 10);
  db.close();
});

test('a low hit rate with a full cache grows it', () => {
  const db = new Qeed(':memory:', { cacheEntries: 10 });
  fill(db, 100);
  for (let index = 0; index < 50; index += 1) db.get(`k:${index}`);
  const adapted = db.adaptCache();
  assert.equal(adapted.from, 10);
  assert.equal(adapted.to, 20);
  assert.equal(adapted.changed, true);
  assert.match(adapted.reason, /hit rate under target/);
  assert.equal(db.stats().cache.maxEntries, 20);
  db.close();
});

test('a high hit rate with a mostly empty cache shrinks it', () => {
  const db = new Qeed(':memory:', { cacheEntries: 100 });
  fill(db, 5);
  for (let index = 0; index < 40; index += 1) db.get('k:0');
  const adapted = db.adaptCache();
  assert.equal(adapted.from, 100);
  assert.equal(adapted.to, 50);
  assert.match(adapted.reason, /mostly empty/);
  db.close();
});

test('growth stops at the ceiling and shrinking stops at the floor', () => {
  const db = new Qeed(':memory:', { cacheEntries: 10 });
  fill(db, 100);
  for (let index = 0; index < 50; index += 1) db.get(`k:${index}`);
  assert.equal(db.adaptCache({ maxEntries: 12 }).to, 12);
  const small = new Qeed(':memory:', { cacheEntries: 8 });
  fill(small, 2);
  for (let index = 0; index < 40; index += 1) small.get('k:0');
  assert.equal(small.adaptCache({ minEntries: 6 }).to, 6);
  db.close();
  small.close();
});

test('a hit rate over the target with a full cache does not grow', () => {
  const db = new Qeed(':memory:', { cacheEntries: 10 });
  fill(db, 10);
  for (let index = 0; index < 40; index += 1) db.get(`k:${index % 10}`);
  const adapted = db.adaptCache({ targetHitRate: 0.5 });
  assert.equal(adapted.changed, false);
  assert.equal(adapted.reason, 'inside the target');
  assert.equal(adapted.to, 10);
  db.close();
});

test('the arguments are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.adaptCache({ targetHitRate: 0 }), /targetHitRate/);
  assert.throws(() => db.adaptCache({ targetHitRate: 2 }), /targetHitRate/);
  assert.throws(() => db.adaptCache({ minEntries: 0 }), /minEntries/);
  assert.throws(() => db.adaptCache({ minEntries: 10, maxEntries: 5 }), /must not be greater/);
  db.close();
});
