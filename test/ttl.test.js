'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('expired values read as missing and are removed', async () => {
  const db = new Qeed(':memory:');
  db.set('k', 'v', { ttl: 20 });
  assert.equal(db.get('k'), 'v');
  await sleep(40);
  assert.equal(db.get('k'), undefined);
  assert.equal(db.stats().keys, 0);
  db.close();
});

test('set without ttl clears an existing expiry', async () => {
  const db = new Qeed(':memory:');
  db.set('k', 1, { ttl: 30 });
  db.set('k', 2);
  await sleep(50);
  assert.equal(db.get('k'), 2);
  db.close();
});

test('update keeps the existing expiry unless a ttl is passed', async () => {
  const db = new Qeed(':memory:');
  db.set('k', 1, { ttl: 40 });
  assert.equal(db.update('k', 2), true);
  await sleep(60);
  assert.equal(db.get('k'), undefined);
  db.set('k', 1, { ttl: 40 });
  db.update('k', 2, { ttl: 5000 });
  await sleep(60);
  assert.equal(db.get('k'), 2);
  db.close();
});

test('merge keeps the existing expiry', async () => {
  const db = new Qeed(':memory:');
  db.set('k', { a: 1 }, { ttl: 40 });
  db.merge('k', { b: 2 });
  await sleep(60);
  assert.equal(db.get('k'), undefined);
  db.close();
});

test('keys and entries skip expired rows', async () => {
  const db = new Qeed(':memory:');
  db.set('short', 1, { ttl: 20 });
  db.set('long', 2, { ttl: 5000 });
  await sleep(40);
  assert.deepEqual(db.keys(), ['long']);
  assert.deepEqual(db.entries(), [['long', 2]]);
  db.close();
});

test('the sweeper removes expired rows and emits expire', async () => {
  const db = new Qeed(':memory:', { sweeperInterval: 1000 });
  const seen = [];
  db.on('expire', (payload) => seen.push(payload.count));
  db.set('k', 1, { ttl: 10 });
  await sleep(30);
  const removed = db.database.sweep();
  assert.equal(removed, 1);
  assert.equal(db.stats().keys, 0);
  assert.equal(seen[0], 1);
  db.close();
});

test('stats counts rows that are expired but not yet swept', async () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  db.set('k', 1, { ttl: 10 });
  await sleep(30);
  assert.equal(db.stats().expired, 1);
  db.close();
});

test('expiry invalidates the read cache', async () => {
  const db = new Qeed(':memory:');
  db.set('k', 'v', { ttl: 20 });
  assert.equal(db.get('k'), 'v');
  await sleep(40);
  assert.equal(db.get('k'), undefined);
  assert.equal(db.has('k'), false);
  db.close();
});

test('ttl must be a positive integer', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('k', 1, { ttl: 0 }), Qeed.ValidationError);
  assert.throws(() => db.set('k', 1, { ttl: -5 }), Qeed.ValidationError);
  assert.throws(() => db.set('k', 1, { ttl: 1.5 }), Qeed.ValidationError);
  assert.throws(() => db.set('k', 1, { ttl: '10' }), Qeed.ValidationError);
  db.close();
});

test('expiry survives a reopen', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-ttl-'));
  const file = path.join(dir, 'ttl.sqlite');
  const first = new Qeed(file);
  first.set('k', 1, { ttl: 30 });
  first.close();
  await sleep(50);
  const second = new Qeed(file);
  assert.equal(second.get('k'), undefined);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
