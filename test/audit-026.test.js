'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('F16 a limit of zero asks for no rows', () => {
  const db = new Qeed(':memory:');
  try {
    const vectors = db.vectors({ prefix: 'v' });
    vectors.set('a', [1, 0]);
    vectors.set('b', [0, 1]);
    assert.deepEqual(vectors.nearest([1, 0], { limit: 0 }), []);
    assert.deepEqual(vectors.nearest([1, 0], { k: 0 }), []);
    assert.equal(vectors.nearest([1, 0], { limit: 1 }).length, 1);
    assert.equal(vectors.nearest([1, 0], { k: 2 }).length, 2);
    assert.throws(() => vectors.nearest([1, 0], { limit: -1 }), (error) => error.code === 'QEED_VALIDATION');
    assert.throws(() => vectors.nearest([1, 0], { k: 2.5 }), (error) => error.code === 'QEED_VALIDATION');
  } finally {
    db.close();
  }
});

test('F15 nearest refuses a store with two vector lengths unless it is told to skip', () => {
  const db = new Qeed(':memory:');
  try {
    const vectors = db.vectors({ prefix: 'v' });
    for (const [key, values] of [['two', [1, 1]], ['three', [1, 1, 1]]]) {
      const vector = Float32Array.from(values);
      db.set(`v${key}`, Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength));
    }
    assert.throws(
      () => vectors.nearest([1, 1]),
      (error) => error.code === 'QEED_VALIDATION' && /8|2|3/.test(error.message)
    );
    assert.deepEqual(vectors.nearest([1, 1], { skipMismatched: true }).map((hit) => hit.key), ['two']);
    assert.deepEqual(vectors.nearest([1, 1, 1], { skipMismatched: true }).map((hit) => hit.key), ['three']);
  } finally {
    db.close();
  }
});

test('F19 purgeLocks honours a window and refuses a negative one', () => {
  const db = new Qeed(':memory:');
  try {
    const lock = db.acquireLock('job', { ttl: 20 });
    assert.ok(lock !== null);
    assert.equal(db.purgeLocks({ olderThanMs: 0 }), 0, 'a lock that has not expired yet is kept');
    assert.equal(db.releaseLock('job', lock.token), true);
    const short = db.acquireLock('short', { ttl: 5 });
    assert.ok(short !== null);
    const until = Date.now() + 60;
    while (Date.now() < until) {
      // wait for the lease to run out
    }
    assert.equal(db.purgeLocks({ olderThanMs: 0 }), 1);
    assert.equal(db.purgeLocks(), 0);
    assert.throws(() => db.purgeLocks({ olderThanMs: -1 }), (error) => error.code === 'QEED_VALIDATION');
    assert.throws(() => db.purgeLocks({ windowMs: -1 }), (error) => error.code === 'QEED_VALIDATION');
  } finally {
    db.close();
  }
});

test('F19 a window keeps a lock that expired recently', () => {
  const db = new Qeed(':memory:');
  try {
    const lock = db.acquireLock('job', { ttl: 5 });
    assert.ok(lock !== null);
    const until = Date.now() + 60;
    while (Date.now() < until) {
      // wait for the lease to run out
    }
    assert.equal(db.purgeLocks({ olderThanMs: 60_000 }), 0, 'a lock that expired less than a minute ago is kept');
    assert.equal(db.purgeLocks({ olderThanMs: 0 }), 1);
  } finally {
    db.close();
  }
});
