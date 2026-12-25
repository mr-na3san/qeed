import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Qeed from '@na3san/qeed';
import { createStorage } from 'unstorage';
import qeedDriver from '../index.mjs';

const make = (options = {}) => {
  const db = options.db || new Qeed(':memory:');
  const storage = createStorage({ driver: qeedDriver({ db, ...options }) });
  return { db, storage };
};

test('the driver is accepted and hands back the handle it was given', () => {
  const db = new Qeed(':memory:');
  const driver = qeedDriver({ db });
  assert.equal(driver.name, 'qeed');
  assert.equal(driver.getInstance(), db);
  const storage = createStorage({ driver });
  assert.equal(typeof storage.getItem, 'function');
  db.close();
});

test('items round trip as they were set', async () => {
  const { db, storage } = make();
  await storage.setItem('user:1', { name: 'Ada' });
  await storage.setItem('plain', 'text');
  assert.deepEqual(await storage.getItem('user:1'), { name: 'Ada' });
  assert.equal(await storage.getItem('plain'), 'text');
  assert.equal(await storage.getItem('missing'), null);
  db.close();
});

test('hasItem, removeItem and getKeys answer what they did', async () => {
  const { db, storage } = make();
  await storage.setItem('a', 1);
  await storage.setItem('b', 2);
  assert.equal(await storage.hasItem('a'), true);
  await storage.removeItem('a');
  assert.equal(await storage.hasItem('a'), false);
  assert.deepEqual((await storage.getKeys()).sort(), ['b']);
  db.close();
});

test('a base prefix narrows what the storage sees', async () => {
  const { db, storage } = make();
  await storage.setItem('one:a', 1);
  await storage.setItem('two:b', 2);
  const one = storage.getMount('one') || storage;
  const keys = await storage.getKeys('one');
  assert.deepEqual(keys, ['one:a']);
  assert.equal(await storage.getItem('one:a'), 1);
  assert.ok(one);
  db.close();
});

test('clear empties the namespace', async () => {
  const { db, storage } = make();
  await storage.setItem('a', 1);
  await storage.clear();
  assert.deepEqual(await storage.getKeys(), []);
  db.close();
});

test('the driver reports the remaining ttl of a key', async () => {
  const { db, storage } = make({ ttl: 60_000 });
  await storage.setItem('a', 1);
  const meta = await storage.getMeta('a');
  assert.ok(meta.ttl > 0 && meta.ttl <= 60_000);
  db.close();
});

test('values survive a reopen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-unstorage-'));
  const file = path.join(dir, 'storage.sqlite');
  const first = new Qeed(file);
  await createStorage({ driver: qeedDriver({ db: first }) }).setItem('kept', { deep: true });
  first.close();
  const second = new Qeed(file);
  assert.deepEqual(await createStorage({ driver: qeedDriver({ db: second }) }).getItem('kept'), { deep: true });
  second.close();
});

test('a driver without a handle is refused', () => {
  assert.throws(() => qeedDriver({}), /needs a Qeed handle/);
});

test('two namespaces over one handle stay apart', async () => {
  const db = new Qeed(':memory:');
  const one = createStorage({ driver: qeedDriver({ db, namespace: 'one' }) });
  const two = createStorage({ driver: qeedDriver({ db, namespace: 'two' }) });
  await one.setItem('k', 1);
  await two.setItem('k', 2);
  assert.equal(await one.getItem('k'), 1);
  assert.equal(await two.getItem('k'), 2);
  db.close();
});
