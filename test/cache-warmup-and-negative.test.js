'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-warm-'));

test('a warm pass reads the keys it was asked for and says how many', () => {
  const db = new Qeed(':memory:', { cacheEntries: 100 });
  for (let index = 0; index < 20; index += 1) db.set(`k:${index}`, index);
  db.cache.clear();
  const warmed = db.warmCache({ limit: 10 });
  assert.equal(warmed.keys, 10);
  assert.equal(warmed.warmed, 10);
  assert.equal(warmed.skipped, 0);
  assert.equal(db.stats().cache.entries, 10);
  db.close();
});

test('a warm pass can be limited to a prefix', () => {
  const db = new Qeed(':memory:', { cacheEntries: 100 });
  for (let index = 0; index < 10; index += 1) db.set(`a:${index}`, index);
  for (let index = 0; index < 10; index += 1) db.set(`b:${index}`, index);
  db.cache.clear();
  assert.equal(db.warmCache({ prefix: 'a:' }).warmed, 10);
  assert.equal(db.stats().cache.entries, 10);
  db.close();
});

test('a key that expired before the warm pass is never in the list to warm', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('gone', 1, { ttl: 10 });
  db.set('stays', 2);
  db.cache.clear();
  clock = 2_000;
  const warmed = db.warmCache();
  assert.equal(warmed.keys, 1);
  assert.equal(warmed.warmed, 1);
  assert.equal(warmed.skipped, 0);
  assert.equal(db.stats().cache.entries, 1);
  db.close();
});

test('a warm pass validates its limit', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.warmCache({ limit: 0 }), /limit/);
  assert.throws(() => db.warmCache({ limit: 'all' }), /limit/);
  db.close();
});

test('nothing is cached negatively unless the window is set', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.metrics.snapshot().counters['cache.negativeHits'], undefined);
  db.close();
});

test('a miss inside the window is answered without asking SQLite again', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock, negativeCacheMs: 500 });
  assert.equal(db.get('missing'), undefined);
  const missesAfterFirst = db.metrics.snapshot().counters['cache.misses'];
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.metrics.snapshot().counters['cache.misses'], missesAfterFirst);
  assert.equal(db.metrics.snapshot().counters['cache.negativeHits'], 2);
  db.close();
});

test('a write clears the negative entry, so the key is visible immediately', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock, negativeCacheMs: 60_000 });
  assert.equal(db.get('later'), undefined);
  db.set('later', 42);
  assert.equal(db.get('later'), 42);
  db.delete('later');
  assert.equal(db.get('later'), undefined);
  db.close();
});

test('the window expires, and a write from another handle becomes visible', () => {
  const dir = tmp();
  try {
    let clock = 1_000;
    const file = path.join(dir, 'app.sqlite');
    const reader = new Qeed(file, { now: () => clock, negativeCacheMs: 500 });
    assert.equal(reader.get('k'), undefined);
    const writer = new Qeed(file);
    writer.set('k', 'from the other handle');
    assert.equal(reader.get('k'), undefined, 'still inside the window');
    clock = 2_000;
    assert.equal(reader.get('k'), 'from the other handle');
    writer.close();
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refresh drops the negative entries with the rest of the cache', () => {
  const dir = tmp();
  try {
    let clock = 1_000;
    const file = path.join(dir, 'app.sqlite');
    const reader = new Qeed(file, { now: () => clock, negativeCacheMs: 60_000 });
    assert.equal(reader.get('k'), undefined);
    const writer = new Qeed(file);
    writer.set('k', 'written elsewhere');
    writer.close();
    reader.refresh();
    assert.equal(reader.get('k'), 'written elsewhere');
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the negative window is validated', () => {
  assert.throws(() => new Qeed(':memory:', { negativeCacheMs: -1 }), /negativeCacheMs/);
  assert.throws(() => new Qeed(':memory:', { negativeCacheMs: 'soon' }), /negativeCacheMs/);
});

test('a negative hit does not move the miss counters', () => {
  const db = new Qeed(':memory:', { negativeCacheMs: 60000 });
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.get('missing'), undefined);
  assert.equal(db.get('missing'), undefined);
  const cache = db.stats().cache;
  assert.equal(cache.misses, 1);
  assert.equal(db.metrics.get('cache.misses'), 1);
  assert.equal(db.metrics.get('cache.negativeHits'), 2);
  db.close();
});
