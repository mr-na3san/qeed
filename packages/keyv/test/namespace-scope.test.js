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

test('Keyv writes its namespace prefix into the store namespace', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  const named = new Keyv({ store, namespace: 'session' });
  const plain = new Keyv({ store });
  await named.set('k', 'v');
  await plain.set('k', 'raw');
  assert.deepEqual(db.keys({ namespace: 'cache' }).sort(), ['k', 'session::k']);
  assert.match(String(db.get('session::k', { namespace: 'cache' })), /"v"/);
  assert.match(String(db.get('k', { namespace: 'cache' })), /"raw"/);
  assert.equal(await named.get('k'), 'v');
  assert.equal(await plain.get('k'), 'raw');
  db.close();
});

test('two Keyv instances over one store keep their own keys', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'shared' });
  const cache = new Keyv({ store, namespace: 'cache' });
  const queue = new Keyv({ store, namespace: 'queue' });
  await cache.set('job', 'from-cache');
  await queue.set('job', 'from-queue');
  assert.equal(await cache.get('job'), 'from-cache');
  assert.equal(await queue.get('job'), 'from-queue');
  assert.deepEqual(db.keys({ namespace: 'shared' }).sort(), ['cache::job', 'queue::job']);
  db.close();
});

test('clear on one namespace over a shared store leaves the other alone', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'shared' });
  const cache = new Keyv({ store, namespace: 'cache' });
  const queue = new Keyv({ store, namespace: 'queue' });
  await cache.set('job', 'from-cache');
  await cache.set('other', 'kept');
  await queue.set('job', 'from-queue');
  await queue.clear();
  assert.equal(await queue.get('job'), undefined);
  assert.equal(await cache.get('job'), 'from-cache');
  assert.equal(await cache.get('other'), 'kept');
  assert.deepEqual(db.keys({ namespace: 'shared' }).sort(), ['cache::job', 'cache::other']);
  db.close();
});

test('a relative ttl from the bridge expires the entry', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  const keyv = new Keyv({ store, ttl: 60 });
  await keyv.set('short', 'v');
  assert.equal(await keyv.get('short'), 'v');
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(await keyv.get('short'), undefined);
  assert.equal(db.has('keyv::short', { namespace: 'cache' }), false);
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

test('a namespace containing the separator is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => new QeedKeyvStore({ db, namespace: 'a::b' }), TypeError);
  db.close();
});

test('a namespace qeed would refuse is refused at construction', () => {
  const db = new Qeed(':memory:');
  const refused = ['', 'with space', 'a'.repeat(65), '-leading', 'slash/inside', 7, null];
  for (const namespace of refused) {
    assert.throws(() => new QeedKeyvStore({ db, namespace }), (error) => {
      assert.equal(error.name, 'ValidationError');
      assert.match(error.message, /1-64 characters of letters, digits, dot, colon, underscore or hyphen/);
      return true;
    }, String(namespace));
  }
  assert.doesNotThrow(() => new QeedKeyvStore({ db, namespace: 'a'.repeat(64) }));
  db.close();
});

test('a ttl above the relative range and below any timestamp is refused', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedKeyvStore({ db, namespace: 'cache' });
  await assert.rejects(() => store.set('k', 'v', 1e12), RangeError);
  await assert.rejects(() => store.setMany([{ key: 'k', value: 'v', ttl: 1e12 }]), RangeError);
  assert.equal(db.count({ namespace: 'cache' }), 0);
  db.close();
});
