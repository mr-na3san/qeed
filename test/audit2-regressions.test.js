'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit2-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const bulk = (count = 250) => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < count; index += 1) db.set(`k:${String(index).padStart(4, '0')}`, { n: index });
  return db;
};

test('updateAll touches every matched row, not the display limit', () => {
  const db = bulk(250);
  assert.equal(db.query().updateAll({ flag: true }), 250);
  assert.equal(db.query().where('flag', 'eq', true).count(), 250);
  db.close();
});

test('deleteAll removes every matched row, not the display limit', () => {
  const db = bulk(250);
  assert.equal(db.query().deleteAll(), 250);
  assert.equal(db.query().count(), 0);
  db.close();
});

test('aggregate and groupBy read every matched row', () => {
  const db = bulk(250);
  const result = db.query().aggregate('n');
  assert.equal(result.count, 250);
  assert.equal(result.sum, (249 * 250) / 2);
  assert.equal(result.min, 0);
  assert.equal(result.max, 249);
  assert.equal(db.query().countDistinct('n'), 250);
  assert.equal(db.query().distinct('n').length, 250);
  db.close();
});

test('each walks every matched row without a raised limit', () => {
  const db = bulk(250);
  let seen = 0;
  assert.equal(db.query().each(() => { seen += 1; }), 250);
  assert.equal(seen, 250);
  db.close();
});

test('an explicit limit still caps a bulk write and an aggregate', () => {
  const db = bulk(250);
  assert.equal(db.query().limit(10).updateAll({ flag: true }), 10);
  assert.equal(db.query().limit(10).aggregate('n').count, 10);
  db.close();
});

test('bulk operations at five thousand rows still see all of them', () => {
  const db = bulk(5000);
  assert.equal(db.query().aggregate('n').count, 5000);
  assert.equal(db.query().deleteAll(), 5000);
  db.close();
});

test('aggregate on a column field reports the real timestamps, not zeros', () => {
  const db = bulk(5);
  const result = db.query().aggregate('createdAt');
  assert.equal(result.count, 5);
  assert.ok(result.min > 1_000_000_000_000, 'the minimum is a real timestamp');
  assert.ok(result.max >= result.min);
  db.close();
});

test('rename onto the same key is refused and leaves the key alone', () => {
  const db = new Qeed(':memory:');
  db.set('a', { keep: true });
  assert.equal(db.rename('a', 'a', { overwrite: true }), false);
  assert.deepEqual(db.get('a'), { keep: true });
  assert.equal(db.move('a', 'default', { overwrite: true }), false);
  assert.deepEqual(db.get('a'), { keep: true });
  db.close();
});

test('swap carries meta and the ttl of each side', () => {
  const db = new Qeed(':memory:');
  db.set('x', 1, { meta: { tag: 'x' }, ttl: 60_000 });
  db.set('y', 2, { meta: { tag: 'y' } });
  assert.equal(db.swap('x', 'y'), true);
  assert.equal(db.get('x'), 2);
  assert.deepEqual(db.inspect('x').meta, { tag: 'y' });
  assert.equal(db.inspect('x').ttl, null);
  assert.equal(db.get('y'), 1);
  assert.deepEqual(db.inspect('y').meta, { tag: 'x' });
  assert.ok(db.inspect('y').ttl > 0);
  db.close();
});

test('updateAll keeps meta and the ttl of every row it writes', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 }, { meta: { tier: 'gold' }, ttl: 60_000 });
  db.set('b', { n: 2 }, { meta: { tier: 'silver' } });
  assert.equal(db.query().updateAll({ seen: true }), 2);
  assert.deepEqual(db.inspect('a').meta, { tier: 'gold' });
  assert.ok(db.inspect('a').ttl > 0);
  assert.deepEqual(db.inspect('b').meta, { tier: 'silver' });
  assert.equal(db.inspect('b').ttl, null);
  db.close();
});

test('the convenience pack treats an expired key as missing', async () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  db.set('gone', 1, { ttl: 20, meta: { tier: 'gold' } });
  await sleep(40);
  assert.equal(db.touch('gone', 60_000), false);
  assert.equal(db.expire('gone', 60_000), false);
  assert.equal(db.persist('gone'), false);
  assert.equal(db.setMeta('gone', { tier: 'x' }), false);
  assert.equal(db.getMeta('gone'), undefined);
  assert.equal(db.inspect('gone'), undefined);
  assert.equal(db.stat('gone'), undefined);
  assert.equal(db.has('gone'), false);
  db.close();
});

test('page keeps its prefix on continuation pages', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 3; index += 1) db.set(`p:${index}`, index);
  for (let index = 0; index < 5; index += 1) db.set(`q:${index}`, index);
  const first = db.page({ prefix: 'p:', limit: 2 });
  assert.deepEqual(first.entries.map((entry) => entry[0]), ['p:0', 'p:1']);
  const second = db.page({ prefix: 'p:', limit: 2, after: first.cursor });
  assert.deepEqual(second.entries.map((entry) => entry[0]), ['p:2']);
  assert.equal(second.hasMore, false);
  db.close();
});

test('a multi-namespace query labels each row with its own namespace', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  const rows = db.query().namespaces(['default', 'other']).select('namespace').get();
  assert.deepEqual(rows, [{ key: 'a', namespace: 'default' }, { key: 'b', namespace: 'other' }]);
  db.close();
});

test('whereText is refused on an encrypted handle like the other value filters', () => {
  const db = new Qeed(':memory:', { encryptionKey: 'a-strong-passphrase' });
  db.set('a', 'secret words');
  assert.throws(() => db.query().whereText('secret'), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().where('body', 'contains', 'secret'), (error) => error.code === 'QEED_QUERY');
  db.close();
});

test('a failed job with no delay is charged one attempt per drain', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('jobs', { delay: 0, maxAttempts: 3 });
  queue.add({ task: 'x' });
  const first = queue.process(() => {
    throw new Error('boom');
  });
  assert.equal(first.retried, 1);
  assert.equal(queue.list()[0].attempts, 1);
  const second = queue.process(() => {
    throw new Error('boom');
  });
  assert.equal(second.retried, 1);
  assert.equal(queue.list()[0].attempts, 2);
  db.close();
});

test('a sharded query refuses rather than truncating past its per-shard ceiling', () => {
  const dir = tmp();
  const sharded = Qeed.sharded([path.join(dir, 'one.sqlite')]);
  for (let index = 0; index < 12_000; index += 1) sharded.set(`k:${String(index).padStart(5, '0')}`, index);
  assert.equal(sharded.query().count(), 12_000);
  assert.throws(() => sharded.query().get(), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => sharded.query().offset(11_000).limit(5).get(), (error) => error.code === 'QEED_QUERY');
  const page = sharded.query().offset(0).limit(5).get();
  assert.equal(page.length, 5);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a seq-less operation with a zero clock is applied once', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'crdt.sqlite'));
  const crdt = db.crdt({ replicaId: 'r1' });
  const op = { kind: 'seq-insert', doc: 'board', field: 'list', id: 'z1', after: null, value: 'A', clock: { ts: 0, counter: 0, replica: 'r1' } };
  crdt.applyOps([op]);
  crdt.applyOps([op]);
  crdt.applyOps([op]);
  assert.deepEqual(crdt.doc('board').list('list').map((entry) => entry.value), ['A']);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
