import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Qeed from '@na3san/qeed';
import { Keyv } from 'keyv';
import { QeedKeyvStore, createStore } from '../index.mjs';

const make = (options = {}) => {
  const db = options.db || new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, ...options });
  return { db, store, keyv: new Keyv({ store }) };
};

test('Keyv bridges the store so it can prefix keys per instance', () => {
  const { db, store, keyv } = make();
  assert.equal(keyv.store.constructor.name, 'KeyvBridgeAdapter');
  assert.equal(store.capabilities, undefined);
  assert.equal('namespace' in store, false);
  db.close();
});

test('values round trip as they were set', async () => {
  const { db, keyv } = make();
  await keyv.set('object', { n: 1, list: [1, 2] });
  await keyv.set('string', 'text');
  await keyv.set('number', 42);
  assert.deepEqual(await keyv.get('object'), { n: 1, list: [1, 2] });
  assert.equal(await keyv.get('string'), 'text');
  assert.equal(await keyv.get('number'), 42);
  assert.equal(await keyv.get('missing'), undefined);
  db.close();
});

test('a ttl expires the key', async () => {
  const { db, keyv, store } = make();
  await keyv.set('short', 'value', 40);
  assert.equal(await keyv.get('short'), 'value');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(await keyv.get('short'), undefined);
  assert.equal(store.size, 0);
  db.close();
});

test('has, delete and deleteMany answer what they did', async () => {
  const { db, keyv, store } = make();
  await keyv.set('a', 1);
  await keyv.set('b', 2);
  assert.equal(await keyv.has('a'), true);
  assert.equal(await keyv.delete('a'), true);
  assert.equal(await keyv.delete('a'), false);
  assert.equal(await store.deleteMany(['b', 'nothing']), 1);
  assert.equal(store.size, 0);
  db.close();
});

test('getMany and setMany take a batch', async () => {
  const { db, store } = make();
  await store.setMany([['a', 1], ['b', 2]]);
  assert.deepEqual(await store.getMany(['a', 'b', 'missing']), [1, 2, undefined]);
  assert.equal(store.size, 2);
  db.close();
});

test('iterator walks the namespace', async () => {
  const { db, store } = make();
  await store.setMany([['a', 1], ['b', 2]]);
  const seen = [];
  for await (const [key, value] of store.iterator()) seen.push([key, value]);
  assert.deepEqual(seen, [['a', 1], ['b', 2]]);
  db.close();
});

test('clear empties the namespace and nothing else', async () => {
  const db = new Qeed(':memory:');
  const one = new QeedKeyvStore({ db, namespace: 'one' });
  const two = new QeedKeyvStore({ db, namespace: 'two' });
  await one.set('a', 1);
  await two.set('a', 2);
  await one.clear();
  assert.equal(one.size, 0);
  assert.equal(await two.get('a'), 2);
  db.close();
});

test('a value survives a reopen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-keyv-'));
  const file = path.join(dir, 'cache.sqlite');
  const first = new Qeed(file);
  await new QeedKeyvStore({ db: first }).set('kept', { deep: true });
  first.close();
  const second = new Qeed(file);
  assert.deepEqual(await new QeedKeyvStore({ db: second }).get('kept'), { deep: true });
  second.close();
});

test('a store without a handle is refused', () => {
  assert.throws(() => new QeedKeyvStore({}), /needs a Qeed handle/);
  assert.throws(() => createStore({ db: {} }), /needs a Qeed handle/);
});

test('an empty key is refused rather than stored', async () => {
  const { db, store } = make();
  await assert.rejects(() => store.set('', 1), /non-empty string/);
  db.close();
});
