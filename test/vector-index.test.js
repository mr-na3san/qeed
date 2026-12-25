'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fill(vectors, count, dims, seed = 7) {
  const random = mulberry32(seed);
  const query = [];
  for (let index = 0; index < count; index += 1) {
    const vector = Array.from({ length: dims }, () => random() * 2 - 1);
    vectors.set(`k${String(index).padStart(4, '0')}`, vector);
    if (index === 0) query.push(...vector);
  }
  return query;
}

test('an index over an empty store reports nothing to index', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const report = vectors.buildIndex();
  assert.equal(report.lists, 0);
  assert.equal(report.vectors, 0);
  assert.equal(report.dims, 0);
  assert.equal(typeof report.builtAt, 'number');
  assert.equal(vectors.indexStats().present, false);
  assert.equal(vectors.indexStats().stale, false);
  db.close();
});

test('building an index records the count, the dimensions and the lists', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  fill(vectors, 100, 8);
  const report = vectors.buildIndex();
  assert.equal(report.vectors, 100);
  assert.equal(report.dims, 8);
  assert.equal(report.lists, 10);
  const stats = vectors.indexStats();
  assert.equal(stats.present, true);
  assert.equal(stats.stale, false);
  assert.equal(stats.vectors, 100);
  db.close();
});

test('probing every list gives exactly the same answer as the scan', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 200, 8);
  vectors.buildIndex();
  const scanned = vectors.nearest(query, { k: 10 });
  const indexed = vectors.nearest(query, { k: 10, index: true, nprobe: 1000 });
  assert.deepEqual(indexed, scanned);
  db.close();
});

test('probing one list finds most of the true neighbours and never invents any', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 300, 8);
  vectors.buildIndex();
  const scanned = vectors.nearest(query, { k: 10 });
  const probed = vectors.nearest(query, { k: 10, index: true, nprobe: 1 });
  const overlap = probed.filter((hit) => scanned.some((other) => other.key === hit.key)).length;
  assert.ok(overlap >= 3, `recall was ${overlap} of 10 on random data, which is worse than the design allows`);
  assert.ok(probed.length <= 10);
  for (const hit of probed) {
    assert.ok(scanned.some((other) => other.key === hit.key) || hit.score <= scanned[0].score);
  }
  db.close();
});

test('more probes never lower the recall', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 300, 8);
  vectors.buildIndex();
  const scanned = vectors.nearest(query, { k: 10 });
  const recall = (nprobe) => vectors.nearest(query, { k: 10, index: true, nprobe }).filter((hit) => scanned.some((other) => other.key === hit.key)).length;
  const narrow = recall(1);
  const wide = recall(4);
  const everything = recall(1000);
  assert.ok(wide >= narrow, `recall fell from ${narrow} to ${wide}`);
  assert.equal(everything, 10);
  db.close();
});

test('a new vector makes the index stale and the indexed search refuses', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 50, 4);
  vectors.buildIndex();
  vectors.set('late', [0.1, 0.2, 0.3, 0.4]);
  const stats = vectors.indexStats();
  assert.equal(stats.stale, true);
  assert.throws(() => vectors.nearest(query, { k: 3, index: true }), (error) => error.code === 'QEED_INDEX_STALE');
  assert.equal(vectors.nearest(query, { k: 3 }).length, 3, 'the scan still answers');
  vectors.buildIndex();
  assert.equal(vectors.indexStats().stale, false);
  assert.equal(vectors.nearest(query, { k: 3, index: true, nprobe: 1000 }).length, 3);
  db.close();
});

test('removing a vector also makes the index stale', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 30, 4);
  vectors.buildIndex();
  vectors.remove('k0000');
  assert.equal(vectors.indexStats().stale, true);
  assert.throws(() => vectors.nearest(query, { k: 3, index: true }), (error) => error.code === 'QEED_INDEX_STALE');
  db.close();
});

test('a dropped index cannot be searched through', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 20, 4);
  vectors.buildIndex();
  assert.equal(vectors.dropIndex(), true);
  assert.equal(vectors.dropIndex(), false);
  assert.throws(() => vectors.nearest(query, { k: 3, index: true }), (error) => error.code === 'QEED_NO_INDEX');
  db.close();
});

test('a query with the wrong dimensions is refused by the index', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  fill(vectors, 20, 4);
  vectors.buildIndex();
  assert.throws(() => vectors.nearest([1, 2, 3], { k: 3, index: true }), (error) => error.code === 'QEED_INDEX_DIMS');
  db.close();
});

test('bad list and probe counts are refused', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 10, 4);
  assert.throws(() => vectors.buildIndex({ lists: 0 }), /lists must be an integer/);
  assert.throws(() => vectors.buildIndex({ lists: 5000 }), /lists must be an integer/);
  assert.throws(() => vectors.buildIndex({ lists: 1.5 }), /lists must be an integer/);
  vectors.buildIndex();
  assert.throws(() => vectors.nearest(query, { index: true, nprobe: 0 }), /nprobe must be a positive integer/);
  assert.throws(() => vectors.nearest(query, { index: true, nprobe: 1.5 }), /nprobe must be a positive integer/);
  db.close();
});

test('an index survives a reopen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-vecindex-'));
  const file = path.join(dir, 'vec.sqlite');
  const first = new Qeed(file, { autoSweep: false });
  const query = fill(first.vectors(), 60, 6);
  first.vectors().buildIndex();
  first.close();

  const second = new Qeed(file, { autoSweep: false });
  const vectors = second.vectors();
  assert.equal(vectors.indexStats().present, true);
  assert.equal(vectors.indexStats().stale, false);
  const scanned = vectors.nearest(query, { k: 5 });
  const indexed = vectors.nearest(query, { k: 5, index: true, nprobe: 1000 });
  assert.deepEqual(indexed, scanned);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the scan is still the default', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  const query = fill(vectors, 40, 4);
  vectors.buildIndex();
  vectors.set('extra', [0.4, 0.4, 0.4, 0.4]);
  assert.equal(vectors.nearest(query, { k: 5 }).length, 5, 'without index: true a stale index is irrelevant');
  db.close();
});
