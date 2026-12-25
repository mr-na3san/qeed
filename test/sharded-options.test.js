'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const withShards = (fn, count = 3) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-sharded-'));
  const files = [];
  for (let index = 0; index < count; index += 1) files.push(path.join(dir, `shard-${index}.sqlite`));
  const store = Qeed.sharded(files);
  try {
    return fn(store, dir);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('a sharded query limit caps the merged result, not each shard', () => {
  withShards((store) => {
    for (let index = 1; index <= 3; index += 1) store.set(`k${index}`, index);
    assert.equal(store.query().get().length, 3);
    assert.equal(store.query({ limit: 1 }).get().length, 1);
    assert.equal(store.query({ limit: 2 }).get().length, 2);
    assert.deepEqual(store.query({ limit: 0 }).get(), []);
    assert.deepEqual(store.query({ limit: 1 }).sort('key', 'desc').get().map((row) => row.key), ['k3']);
    assert.equal(store.query({ offset: 2 }).get().length, 1);
    assert.equal(store.query({ limit: 1, offset: 1 }).get().length, 1);
    assert.equal(store.query().limit(2).get().length, 2);
  });
});

test('a sharded query refuses a key it does not declare and a bad window', () => {
  withShards((store) => {
    store.set('k1', 1);
    assert.throws(() => store.query({ limitt: 1 }), (error) => error.code === 'QEED_INVALID_VALUE' && error.message.includes('limitt'));
    assert.throws(() => store.query(42), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.throws(() => store.query([]), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.throws(() => store.query({ limit: -1 }), (error) => error.code === 'QEED_VALIDATION');
    assert.throws(() => store.query({ offset: -1 }), (error) => error.code === 'QEED_VALIDATION');
    assert.throws(() => store.query({ limit: 1.5 }), (error) => error.code === 'QEED_VALIDATION');
  });
});

test('rebalance refuses a key it does not declare', () => {
  withShards((store, dir) => {
    store.set('k1', 1);
    assert.throws(
      () => store.rebalance([path.join(dir, 'target.sqlite')], { overwrit: true }),
      (error) => error.code === 'QEED_INVALID_VALUE' && error.message.includes('overwrit')
    );
    assert.throws(() => store.rebalance([path.join(dir, 'target.sqlite')], 42), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.equal(store.rebalance([path.join(dir, 'target.sqlite')]).keys, 1);
  });
});

test('the sharded methods that forward still validate at the shard', () => {
  withShards((store) => {
    store.set('k1', 1);
    assert.throws(() => store.get('k1', { namespac: 'x' }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.throws(() => store.mget(['k1'], { namespac: 'x' }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.throws(() => store.mset([['k2', 2]], { chunkSiz: 1 }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.throws(() => store.keys({ limitt: 1 }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.equal(store.get('k1'), 1);
    assert.deepEqual(store.mget(['k1']), [1]);
  });
});

test('the same typo raises the same code on the plain and the sharded handle', () => {
  withShards((store, dir) => {
    const plain = new Qeed(path.join(dir, 'plain.sqlite'));
    try {
      const pairs = [
        ['set', () => plain.set('k', 1, { ttll: 1 }), () => store.set('k', 1, { ttll: 1 })],
        ['get', () => plain.get('k', { ns: 'x' }), () => store.get('k', { ns: 'x' })],
        ['query', () => plain.query({ limitt: 1 }), () => store.query({ limitt: 1 })],
        ['rebalance', () => plain.export('/tmp/never.json', { overwrit: true }), () => store.rebalance([path.join(dir, 't.sqlite')], { overwrit: true })]
      ];
      for (const [label, onPlain, onSharded] of pairs) {
        let plainCode = null;
        let shardedCode = null;
        try {
          onPlain();
        } catch (error) {
          plainCode = error.code;
        }
        try {
          onSharded();
        } catch (error) {
          shardedCode = error.code;
        }
        assert.equal(plainCode, 'QEED_INVALID_VALUE', `${label} on the plain handle`);
        assert.equal(shardedCode, 'QEED_INVALID_VALUE', `${label} on the sharded handle`);
      }
    } finally {
      plain.close();
    }
  });
});
