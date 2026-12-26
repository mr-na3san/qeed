import test from 'node:test';
import assert from 'node:assert/strict';
import Keyv from 'keyv';
import Qeed from '@na3san/qeed';
import { QeedKeyvStore } from '../index.mjs';

test('two Keyv instances with their own namespaces do not overwrite each other', async () => {
  const db = new Qeed(':memory:');
  const first = new Keyv({ store: new QeedKeyvStore({ db, namespace: 'first' }) });
  const second = new Keyv({ store: new QeedKeyvStore({ db, namespace: 'second' }) });
  await first.set('shared', 'one');
  await second.set('shared', 'two');
  assert.equal(await first.get('shared'), 'one');
  assert.equal(await second.get('shared'), 'two');
  assert.equal(db.count({ namespace: 'first' }), 1);
  assert.equal(db.count({ namespace: 'second' }), 1);
  db.close();
});

test('Keyv does not move a store into its own default namespace', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  new Keyv({ store });
  assert.equal(store.namespace, 'cache');
  await store.set('k', 'v');
  assert.equal(db.get('k', { namespace: 'cache' }), 'v');
  db.close();
});

test('an expiry already in the past writes nothing', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  await store.set('gone', 'v', Date.now() - 1000);
  assert.equal(db.has('gone', { namespace: 'cache' }), false);
  assert.equal(await store.get('gone'), undefined);
  db.close();
});

test('an expiry in the past in setMany leaves no live row', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  await store.setMany([{ key: 'stale', value: 'v', expires: Date.now() - 5000 }, { key: 'live', value: 'v', expires: Date.now() + 60000 }]);
  assert.equal(db.has('stale', { namespace: 'cache' }), false);
  assert.equal(db.get('live', { namespace: 'cache' }), 'v');
  db.close();
});
