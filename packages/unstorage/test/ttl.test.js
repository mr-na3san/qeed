import test from 'node:test';
import assert from 'node:assert/strict';
import Qeed from '@na3san/qeed';
import { createStorage } from 'unstorage';
import qeedDriver from '../index.mjs';

const make = () => {
  const db = new Qeed(':memory:');
  return { db, storage: createStorage({ driver: qeedDriver({ db }) }) };
};

test('the ttl an unstorage call asks for is the ttl the item gets', async () => {
  const { db, storage } = make();
  await storage.setItem('short', 'value', { ttl: 40 });
  await storage.setItem('long', 'value');
  const meta = await storage.getMeta('short');
  assert.ok(meta.ttl > 0 && meta.ttl <= 40, `expected a ttl of at most 40ms, got ${meta.ttl}`);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(await storage.getItem('short'), null);
  assert.equal(await storage.getItem('long'), 'value');
  db.close();
});

test('setItemRaw takes a ttl as well', async () => {
  const { db, storage } = make();
  await storage.setItemRaw('raw', Buffer.from([1, 2, 3]), { ttl: 40 });
  assert.ok((await storage.getMeta('raw')).ttl > 0);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(await storage.getItemRaw('raw'), null);
  db.close();
});

test('the driver ttl stays the default when a call does not name one', async () => {
  const db = new Qeed(':memory:');
  const storage = createStorage({ driver: qeedDriver({ db, ttl: 40 }) });
  await storage.setItem('default', 'value');
  assert.ok((await storage.getMeta('default')).ttl > 0);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(await storage.getItem('default'), null);
  db.close();
});
