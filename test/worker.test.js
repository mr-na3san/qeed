'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { QeedWorker } = require('../src/worker/client');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-worker-'));

test('a worker stores and reads values', async (t) => {
  const worker = new QeedWorker(':memory:');
  t.after(() => worker.close().catch(() => {}));
  await worker.ready();
  await worker.set('a', { nested: [1, 2] });
  assert.deepEqual(await worker.get('a'), { nested: [1, 2] });
  assert.equal(await worker.has('a'), true);
  assert.equal(await worker.has('b'), false);
  await worker.close();
});

test('a worker reports the same errors as the main thread', async (t) => {
  const worker = new QeedWorker(':memory:');
  t.after(() => worker.close().catch(() => {}));
  await worker.ready();
  await assert.rejects(worker.get(''), (error) => error instanceof Qeed.errors.InvalidKeyError && error.code === 'QEED_INVALID_KEY');
  await assert.rejects(worker.set('k', () => 1), (error) => error.code === 'QEED_VALIDATION');
  await assert.rejects(worker.set('k', 1, { ttl: -1 }), (error) => error.code === 'QEED_VALIDATION');
});

test('two workers on one file add up', async () => {
  const dir = tmp();
  const file = path.join(dir, 'w.sqlite');
  const first = new QeedWorker(file, { cacheConsistency: 'file' });
  const second = new QeedWorker(file, { cacheConsistency: 'file' });
  await first.ready();
  await second.ready();
  await first.set('n', 0);
  for (let i = 0; i < 50; i += 1) {
    await first.inc('n');
    await second.inc('n');
  }
  assert.equal(await first.get('n'), 100);
  await first.close();
  await second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a worker runs queries, batches and stats', async () => {
  const worker = new QeedWorker(':memory:');
  await worker.ready();
  await worker.mset([['a', { age: 20 }], ['b', { age: 40 }]]);
  const rows = await worker.query({ where: [['age', 'gte', 30]], pluck: 'key' });
  assert.deepEqual(rows, ['b']);
  assert.equal(await worker.count({ where: [['age', 'gte', 30]] }), 1);
  const stats = await worker.stats();
  assert.equal(stats.keys, 2);
  await worker.close();
});

test('a closed worker refuses work', async () => {
  const worker = new QeedWorker(':memory:');
  await worker.ready();
  await worker.close();
  await assert.rejects(worker.get('a'), (error) => error.code === 'QEED_CLOSED');
});

test('a worker that cannot open its file rejects ready', async () => {
  const dir = tmp();
  const worker = new QeedWorker(path.join(dir, 'missing', 'x.sqlite'));
  await assert.rejects(worker.ready(), /could not be opened/);
  await worker.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a worker keeps its own options', async () => {
  const worker = new QeedWorker(':memory:', { namespace: 'jobs', history: true });
  await worker.ready();
  await worker.set('a', 1);
  await worker.set('a', 2);
  assert.equal((await worker.get('a', { namespace: 'jobs' })), 2);
  assert.equal((await worker.history('a', { namespace: 'jobs' })).length, 1);
  await worker.close();
});
