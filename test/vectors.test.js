'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a vector round trips as a Float32Array', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  vectors.set('a', [1, 2, 3]);
  const stored = vectors.get('a');
  assert.ok(stored instanceof Float32Array);
  assert.deepEqual([...stored], [1, 2, 3]);
  assert.equal(vectors.get('missing'), undefined);
  db.close();
});

test('nearest finds the closest vector by cosine', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  vectors.set('x', [1, 0, 0]);
  vectors.set('y', [0, 1, 0]);
  vectors.set('z', [0.9, 0.1, 0]);
  const hits = vectors.nearest([1, 0, 0], { k: 2 });
  assert.deepEqual(hits.map((hit) => hit.key), ['x', 'z']);
  assert.ok(hits[0].score > hits[1].score);
  db.close();
});

test('nearest can use euclidean distance', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors({ metric: 'euclidean' });
  vectors.set('near', [0, 0]);
  vectors.set('far', [10, 10]);
  const hits = vectors.nearest([0.1, 0.1], { k: 1 });
  assert.equal(hits[0].key, 'near');
  db.close();
});

function seedVector(db, prefix, key, values) {
  const vector = Float32Array.from(values);
  db.set(`${prefix}${key}`, Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength));
}

test('a mixed-length store refuses nearest instead of skipping', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors({ prefix: 'v' });
  seedVector(db, 'v', 'two', [1, 1]);
  seedVector(db, 'v', 'three', [1, 1, 1]);
  assert.throws(() => vectors.nearest([1, 1], { k: 10 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => vectors.nearest([1, 1, 1], { k: 10 }), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a write of a different length is refused and names both lengths', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  vectors.set('a', [1, 0, 0]);
  assert.throws(
    () => vectors.set('bad', [1, 0]),
    (error) => error.code === 'QEED_VALIDATION' && /3/.test(error.message) && /2/.test(error.message)
  );
  assert.equal(vectors.count(), 1);
  assert.equal(vectors.get('bad'), undefined);
  assert.equal(vectors.nearest([1, 0, 0], { k: 5 }).length, 1);
  const built = vectors.buildIndex({});
  assert.equal(built.lists, 1);
  assert.equal(built.vectors, 1);
  assert.equal(built.dims, 3);
  vectors.set('b', [0, 1, 0]);
  assert.equal(vectors.count(), 2);
  db.close();
});

test('a second prefix keeps its own length', () => {
  const db = new Qeed(':memory:');
  const three = db.vectors({ prefix: 'a' });
  const two = db.vectors({ prefix: 'b' });
  three.set('k', [1, 0, 0]);
  two.set('k', [1, 0]);
  assert.equal(three.get('k').length, 3);
  assert.equal(two.get('k').length, 2);
  db.close();
});

test('vectors can be removed and counted', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  vectors.set('a', [1, 0]);
  vectors.set('b', [0, 1]);
  assert.equal(vectors.count(), 2);
  assert.equal(vectors.remove('a'), true);
  assert.equal(vectors.count(), 1);
  assert.equal(vectors.remove('a'), false);
  db.close();
});

test('vector keys are namespaced by the prefix', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors({ prefix: 'embedding:' });
  vectors.set('doc-1', [1, 0]);
  assert.ok(db.has('embedding:doc-1'));
  assert.equal(db.has('vec:doc-1'), false);
  db.close();
});

test('bad vectors are refused', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  assert.throws(() => vectors.set('a', []), /non-empty array/);
  assert.throws(() => vectors.set('a', [1, 'x']), /finite number/);
  assert.throws(() => vectors.set('a', [1, NaN]), /finite number/);
  assert.throws(() => vectors.nearest([1], { k: -1 }), /k must be/);
  assert.deepEqual(vectors.nearest([1], { k: 0 }), []);
  assert.throws(() => vectors.nearest([1], { metric: 'manhattan' }), /metric/);
  db.close();
});

test('a Float32Array can be stored directly', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors();
  vectors.set('a', Float32Array.from([0.5, 0.5]));
  assert.deepEqual([...vectors.get('a')], [0.5, 0.5]);
  db.close();
});

test('bookkeeping never counts as a vector, whatever the prefix', () => {
  for (const prefix of ['v', 've', 'vec', 'vecd', 'vecdims', 'vecindex']) {
    const db = new Qeed(':memory:');
    const vectors = db.vectors({ prefix });
    vectors.set('a', [1, 0, 0]);
    vectors.set('b', [0, 1, 0]);
    assert.equal(vectors.count(), 2, `count with prefix ${prefix}`);
    assert.deepEqual(vectors.nearest([1, 0, 0], { k: 2 }).map((hit) => hit.key), ['a', 'b'], `scan with prefix ${prefix}`);
    const built = vectors.buildIndex({});
    assert.equal(built.vectors, 2, `buildIndex with prefix ${prefix}`);
    assert.equal(built.dims, 3);
    assert.deepEqual(vectors.nearest([1, 0, 0], { k: 2, index: true }).map((hit) => hit.key), ['a', 'b'], `indexed search with prefix ${prefix}`);
    assert.equal(vectors.indexStats().stale, false);
    assert.equal(vectors.remove('a'), true, `remove with prefix ${prefix}`);
    assert.equal(vectors.count(), 1);
    db.close();
  }
});

test('two stores on prefixes that nest count keys, never bookkeeping', () => {
  const db = new Qeed(':memory:');
  const wide = db.vectors({ prefix: 'v' });
  const narrow = db.vectors({ prefix: 've' });
  wide.set('a', [1, 0]);
  narrow.set('a', [1, 0, 0]);
  assert.equal(wide.count(), 2, 'a prefix sees the keys under it, which includes the narrower store\'s one key');
  assert.equal(narrow.count(), 1);
  assert.deepEqual(wide.nearest([1, 0], { k: 5, skipMismatched: true }).map((hit) => hit.key), ['a'], 'the narrower store\'s 3-dimension vector is skipped, not misread');
  assert.equal(narrow.nearest([1, 0, 0], { k: 5 }).length, 1);
  db.close();
});

test('a key that would land on a reserved name is refused', () => {
  const db = new Qeed(':memory:');
  const vectors = db.vectors({ prefix: 'v' });
  assert.throws(
    () => vectors.set('ecdims:v', [1, 2, 3]),
    (error) => error.code === 'QEED_VALIDATION' && /vecdims:/.test(error.message)
  );
  assert.throws(
    () => vectors.set('ecindex:v', [1, 2, 3]),
    (error) => error.code === 'QEED_VALIDATION' && /vecindex:/.test(error.message)
  );
  assert.throws(() => vectors.remove('ecindex:v'), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(vectors.count(), 0);
  assert.deepEqual(vectors.set('ok', [1, 2, 3]), { key: 'ok', dims: 3 });
  assert.equal(vectors.count(), 1);
  db.close();
});
