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
  await storage.setItem('short', 'value', { ttl: 1 });
  await storage.setItem('long', 'value');
  const meta = await storage.getMeta('short');
  assert.ok(meta.ttl > 0 && meta.ttl <= 1, `expected a ttl of at most one second, got ${meta.ttl}`);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(await storage.getItem('short'), null);
  assert.equal(await storage.getItem('long'), 'value');
  db.close();
});

test('setItemRaw takes a ttl as well', async () => {
  const { db, storage } = make();
  await storage.setItemRaw('raw', Buffer.from([1, 2, 3]), { ttl: 1 });
  assert.ok((await storage.getMeta('raw')).ttl > 0);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(await storage.getItemRaw('raw'), null);
  db.close();
});

test('the driver ttl stays the default when a call does not name one', async () => {
  const db = new Qeed(':memory:');
  const storage = createStorage({ driver: qeedDriver({ db, ttl: 1 }) });
  await storage.setItem('default', 'value');
  assert.ok((await storage.getMeta('default')).ttl > 0);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(await storage.getItem('default'), null);
  db.close();
});

test('a ttl of one hour is stored as an hour, not as 3.6 seconds', async () => {
  const { db, storage } = make();
  await storage.setItem('hour', 'value', { ttl: 3600 });
  const remaining = db.inspect('hour', { namespace: 'unstorage' }).expiresAt - Date.now();
  assert.ok(remaining > 3_500_000 && remaining <= 3_600_000, `stored ${remaining}ms`);
  const meta = await storage.getMeta('hour');
  assert.ok(meta.ttl >= 3599 && meta.ttl <= 3600, `reported ${meta.ttl}`);
  db.close();
});

test('getMeta answers seconds, the unit unstorage uses', async () => {
  const { db, storage } = make();
  await storage.setItem('minute', 'value', { ttl: 60 });
  const meta = await storage.getMeta('minute');
  assert.ok(meta.ttl > 55 && meta.ttl <= 60, `reported ${meta.ttl}`);
  db.close();
});
