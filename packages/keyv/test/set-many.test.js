import test from 'node:test';
import assert from 'node:assert/strict';
import Qeed from '@na3san/qeed';
import { Keyv } from 'keyv';
import { QeedKeyvStore } from '../index.mjs';

const make = () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db });
  const keyv = new Keyv({ store });
  keyv.on('error', () => {});
  return { db, store, keyv };
};

test('setMany takes the entry objects Keyv 6 sends, not only pairs', async () => {
  const { db, keyv } = make();
  const result = await keyv.setMany([{ key: 'a', value: 1 }, { key: 'b', value: 2 }]);
  assert.deepEqual(result, [true, true]);
  assert.equal(await keyv.get('a'), 1);
  assert.equal(await keyv.get('b'), 2);
  db.close();
});

test('setMany applies the expiry of each entry', async () => {
  const { db, keyv } = make();
  await keyv.setMany([{ key: 'short', value: 1, ttl: 40 }, { key: 'long', value: 2, ttl: 60000 }]);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(await keyv.get('short'), undefined);
  assert.equal(await keyv.get('long'), 2);
  db.close();
});

test('setMany still takes pairs, and writes nothing when one entry is malformed', async () => {
  const { db, store } = make();
  assert.equal(await store.setMany([['pair', 'value']]), true);
  assert.equal(await store.get('pair'), 'value');
  await assert.rejects(() => store.setMany([{ key: 'ok', value: 1 }, { nope: true }]), TypeError);
  assert.equal(await store.get('ok'), undefined);
  db.close();
});

test('a setMany ttl expires the stored rows, not only the read', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'batch' });
  const keyv = new Keyv({ store });
  keyv.on('error', () => {});
  const entries = Array.from({ length: 50 }, (unused, index) => ({ key: `row:${index}`, value: index, ttl: 40 }));
  await keyv.setMany(entries);
  assert.equal(db.count({ namespace: 'batch' }), 50);
  await new Promise((resolve) => setTimeout(resolve, 90));
  db.runMaintenance();
  assert.equal(db.count({ namespace: 'batch' }), 0);
  assert.equal(await keyv.get('row:0'), undefined);
  db.close();
});

test('a set ttl expires the stored row, not only the read', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'single' });
  const keyv = new Keyv({ store });
  keyv.on('error', () => {});
  await keyv.set('one', 'value', 40);
  assert.equal(db.count({ namespace: 'single' }), 1);
  await new Promise((resolve) => setTimeout(resolve, 90));
  db.runMaintenance();
  assert.equal(db.count({ namespace: 'single' }), 0);
  assert.equal(await keyv.get('one'), undefined);
  db.close();
});
