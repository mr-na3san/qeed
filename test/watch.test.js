'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Qeed = require('..');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-watch-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return false;
}

test('watchShared reports writes made through another handle', async () => {
  const dir = tmp();
  const file = path.join(dir, 'w.sqlite');
  const writer = new Qeed(file, { changeLog: true, autoSweep: false });
  const reader = new Qeed(file, { autoSweep: false });
  const seen = [];
  const stop = reader.watchShared('user:*', (entry) => seen.push(entry), { interval: 20 });
  writer.set('user:1', 1);
  writer.set('other', 2);
  writer.set('user:2', 3);
  assert.equal(await until(() => seen.length === 2), true);
  assert.deepEqual(seen.map((entry) => entry.key), ['user:1', 'user:2']);
  assert.deepEqual(seen.map((entry) => entry.op), ['set', 'set']);
  stop();
  writer.set('user:3', 4);
  await sleep(80);
  assert.equal(seen.length, 2);
  writer.close();
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('watchShared sees deletes and namespace filters', async () => {
  const dir = tmp();
  const file = path.join(dir, 'w.sqlite');
  const writer = new Qeed(file, { changeLog: true, autoSweep: false });
  const reader = new Qeed(file, { autoSweep: false });
  const seen = [];
  reader.watchShared('*', (entry) => seen.push(entry), { interval: 20, namespace: 'jobs' });
  writer.set('a', 1, { namespace: 'jobs' });
  writer.set('a', 2);
  writer.delete('a', { namespace: 'jobs' });
  assert.equal(await until(() => seen.length === 2), true);
  assert.deepEqual(seen.map((entry) => entry.op), ['set', 'delete']);
  writer.close();
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('watchShared sees a write made by another process', async () => {
  const dir = tmp();
  const file = path.join(dir, 'w.sqlite');
  const db = new Qeed(file, { changeLog: true, autoSweep: false });
  db.set('seed', 1);
  const seen = [];
  const stop = db.watchShared('*', (entry) => seen.push(entry.key), { interval: 20 });
  execFileSync(process.execPath, ['-e', `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { changeLog: true, autoSweep: false });
db.set('from-child', 1);
db.close();
`, root, file], { cwd: root });
  assert.equal(await until(() => seen.includes('from-child')), true);
  stop();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('liveQuery reports a new result when the data changes', async () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const updates = [];
  const live = db.liveQuery(() => db.keys(), (next, previous) => updates.push([previous, next]));
  db.set('b', 2);
  assert.equal(await until(() => updates.length === 1), true);
  assert.deepEqual(updates[0], [['a'], ['a', 'b']]);
  live.stop();
  db.set('c', 3);
  await sleep(30);
  assert.equal(updates.length, 1);
  db.close();
});

test('liveQuery runs a query builder and can be refreshed by hand', () => {
  const db = new Qeed(':memory:');
  db.set('a', { age: 20 });
  const builder = db.query().where('age', 'gte', 18);
  const updates = [];
  const live = db.liveQuery(builder, (rows) => updates.push(rows.length), { immediate: true });
  assert.deepEqual(updates, [1]);
  db.set('b', { age: 30 });
  live.refresh();
  assert.deepEqual(updates, [1, 2]);
  live.stop();
  db.close();
});

test('liveQuery can poll the change log for other processes', async () => {
  const dir = tmp();
  const file = path.join(dir, 'live.sqlite');
  const reader = new Qeed(file, { autoSweep: false });
  const writer = new Qeed(file, { changeLog: true, autoSweep: false });
  const counts = [];
  const live = reader.liveQuery(() => reader.keys(), (keys) => counts.push(keys.length), { poll: 20 });
  writer.set('x', 1);
  assert.equal(await until(() => counts.length === 1), true);
  assert.deepEqual(counts, [1]);
  live.stop();
  writer.close();
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('liveQuery validates its arguments', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.liveQuery(() => 1, 'nope'), /listener/);
  assert.throws(() => db.liveQuery(() => 1, () => {}, { poll: 5 }), /poll/);
  assert.throws(() => db.liveQuery('k*', () => {}), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});
