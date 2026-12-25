'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('@na3san/qeed');
const { QeedSessionStore, createStore } = require('..');

const make = (options = {}) => {
  const db = options.db || new Qeed(':memory:');
  return { db, store: new QeedSessionStore({ db, ...options }) };
};

const get = (store, sid) => new Promise((resolve, reject) => store.get(sid, (error, session) => (error ? reject(error) : resolve(session))));
const set = (store, sid, session) => new Promise((resolve, reject) => store.set(sid, session, (error) => (error ? reject(error) : resolve())));
const destroy = (store, sid) => new Promise((resolve, reject) => store.destroy(sid, (error) => (error ? reject(error) : resolve())));
const touch = (store, sid, session) => new Promise((resolve, reject) => store.touch(sid, session, (error) => (error ? reject(error) : resolve())));
const length = (store) => new Promise((resolve, reject) => store.length((error, count) => (error ? reject(error) : resolve(count))));
const all = (store) => new Promise((resolve, reject) => store.all((error, sessions) => (error ? reject(error) : resolve(sessions))));
const clear = (store) => new Promise((resolve, reject) => store.clear((error) => (error ? reject(error) : resolve())));

test('it is an express-session Store, so express-session accepts it', () => {
  const { Store } = require('express-session');
  const { store, db } = make();
  assert.ok(store instanceof Store);
  assert.equal(typeof store.get, 'function');
  assert.equal(typeof store.set, 'function');
  assert.equal(typeof store.destroy, 'function');
  assert.equal(typeof store.touch, 'function');
  assert.equal(typeof store.length, 'function');
  assert.equal(typeof store.clear, 'function');
  assert.equal(typeof store.all, 'function');
  db.close();
});

test('a session round-trips with its cookie and its data', async () => {
  const { store, db } = make();
  const session = { cookie: { maxAge: 60000, path: '/' }, user: { id: 7 }, count: 2 };
  await set(store, 'abc', session);
  assert.deepEqual(await get(store, 'abc'), session);
  assert.equal(await get(store, 'missing'), null);
  db.close();
});

test('a stored session carries a ttl, so the store expires it on its own', async () => {
  const { store, db } = make({ ttlMs: 30_000 });
  await set(store, 'abc', { cookie: {} });
  const expiring = db.expiring({ namespace: 'sessions' });
  assert.equal(expiring.length, 1);
  assert.equal(expiring[0].key, 'sess:abc');
  assert.ok(expiring[0].inMs > 25_000 && expiring[0].inMs <= 30_000);
  db.close();
});

test('a cookie expiry sets the ttl, and an already expired cookie stores nothing', async () => {
  const { store, db } = make();
  await set(store, 'soon', { cookie: { expires: new Date(Date.now() + 60_000) } });
  const soon = db.expiring({ namespace: 'sessions' })[0];
  assert.ok(soon.inMs > 50_000 && soon.inMs <= 60_000);
  await set(store, 'gone', { cookie: { expires: new Date(Date.now() - 1000) } });
  assert.equal(await get(store, 'gone'), null);
  db.close();
});

test('touch extends the ttl without rewriting the session', async () => {
  const { store, db } = make({ ttlMs: 30_000 });
  await set(store, 'abc', { cookie: {}, user: 1 });
  const before = db.expiring({ namespace: 'sessions' })[0].inMs;
  await touch(store, 'abc', { cookie: { expires: new Date(Date.now() + 120_000) } });
  const after = db.expiring({ namespace: 'sessions' })[0].inMs;
  assert.ok(after > before);
  assert.deepEqual(await get(store, 'abc'), { cookie: {}, user: 1 });
  await touch(store, 'missing', { cookie: {} });
  assert.equal(await get(store, 'missing'), null);
  db.close();
});

test('destroy removes one session and leaves the rest', async () => {
  const { store, db } = make();
  await set(store, 'a', { cookie: {}, n: 1 });
  await set(store, 'b', { cookie: {}, n: 2 });
  await destroy(store, 'a');
  assert.equal(await get(store, 'a'), null);
  assert.deepEqual(await get(store, 'b'), { cookie: {}, n: 2 });
  await destroy(store, 'a');
  db.close();
});

test('length and all see only this namespace', async () => {
  const { store, db } = make();
  db.set('outside', 1);
  await set(store, 'a', { cookie: {}, n: 1 });
  await set(store, 'b', { cookie: {}, n: 2 });
  assert.equal(await length(store), 2);
  assert.equal((await all(store)).length, 2);
  db.close();
});

test('clear empties the store and nothing else', async () => {
  const { store, db } = make();
  db.set('outside', 1);
  await set(store, 'a', { cookie: {} });
  await set(store, 'b', { cookie: {} });
  await clear(store);
  assert.equal(await length(store), 0);
  assert.equal(db.get('outside'), 1);
  db.close();
});

test('sessions survive a reopen of the file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-sess-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    const store = new QeedSessionStore({ db: first });
    await set(store, 'abc', { cookie: {}, user: 1 });
    first.close();
    const second = new Qeed(file);
    const reopened = new QeedSessionStore({ db: second });
    assert.deepEqual(await get(reopened, 'abc'), { cookie: {}, user: 1 });
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a write that fails calls back with the error rather than throwing', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedSessionStore({ db });
  db.close();
  const error = await new Promise((resolve) => store.set('abc', { cookie: {} }, (problem) => resolve(problem)));
  assert.ok(error instanceof Error);
  const readError = await new Promise((resolve) => store.get('abc', (problem) => resolve(problem)));
  assert.ok(readError instanceof Error);
});

test('the prefix and the namespace can be chosen, and are separate stores', async () => {
  const db = new Qeed(':memory:');
  const one = new QeedSessionStore({ db, namespace: 'one', prefix: 'a:' });
  const two = new QeedSessionStore({ db, namespace: 'two', prefix: 'b:' });
  await set(one, 'sid', { cookie: {}, from: 'one' });
  await set(two, 'sid', { cookie: {}, from: 'two' });
  assert.equal((await get(one, 'sid')).from, 'one');
  assert.equal((await get(two, 'sid')).from, 'two');
  assert.deepEqual(db.keys({ namespace: 'one', limit: 5 }), ['a:sid']);
  assert.deepEqual(db.keys({ namespace: 'two', limit: 5 }), ['b:sid']);
  db.close();
});

test('a bad handle, a bad ttl and a bad sid are refused', async () => {
  assert.throws(() => new QeedSessionStore({}), /needs a Qeed handle/);
  const db = new Qeed(':memory:');
  assert.throws(() => new QeedSessionStore({ db, ttlMs: 10 }), /at least 1000/);
  assert.throws(() => new QeedSessionStore({ db, ttlMs: 1.5 }), /whole number/);
  const store = new QeedSessionStore({ db });
  const blank = await new Promise((resolve) => store.get('', (problem) => resolve(problem)));
  assert.match(blank.message, /non-empty string/);
  const missing = await new Promise((resolve) => store.get(null, (problem) => resolve(problem)));
  assert.match(missing.message, /non-empty string/);
  db.close();
});

test('createStore is the same store with a function call', async () => {
  const db = new Qeed(':memory:');
  const store = createStore({ db });
  assert.ok(store instanceof QeedSessionStore);
  await set(store, 'x', { cookie: {}, ok: true });
  assert.deepEqual(await get(store, 'x'), { cookie: {}, ok: true });
  db.close();
});
