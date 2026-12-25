'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const token = 'test-token-0123456789';
const auth = { authorization: `Bearer ${token}` };

async function start(t, options = {}) {
  const db = new Qeed(':memory:', { fts: true });
  const app = db.listen({ token, ...options });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  return { db, app, url: app.url };
}

test('a request without the token is refused', async (t) => {
  const { db, app, url } = await start(t);
  const response = await fetch(`${url}/v1/health`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'QEED_UNAUTHORIZED');
});

test('a wrong token is refused', async (t) => {
  const { db, app, url } = await start(t);
  const response = await fetch(`${url}/v1/health`, { headers: { authorization: 'Bearer nope' } });
  assert.equal(response.status, 401);
});

test('health and stats answer', async (t) => {
  const { db, app, url } = await start(t);
  const health = await fetch(`${url}/v1/health`, { headers: auth });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  const stats = await fetch(`${url}/v1/stats`, { headers: auth });
  assert.equal((await stats.json()).schemaVersion, 3);
});

test('put, get and delete round trip a value', async (t) => {
  const { db, app, url } = await start(t);
  const put = await fetch(`${url}/v1/kv/user%3A1`, {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ value: { name: 'Ada' }, ttl: 60_000 })
  });
  assert.equal(put.status, 200);
  const read = await fetch(`${url}/v1/kv/user%3A1`, { headers: auth });
  assert.deepEqual((await read.json()).value, { name: 'Ada' });
  const removed = await fetch(`${url}/v1/kv/user%3A1`, { method: 'DELETE', headers: auth });
  assert.equal((await removed.json()).deleted, true);
  const missing = await fetch(`${url}/v1/kv/user%3A1`, { headers: auth });
  assert.equal(missing.status, 404);
});

test('a key with a slash survives the url', async (t) => {
  const { db, app, url } = await start(t);
  await fetch(`${url}/v1/kv/a%2Fb%2Fc`, {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ value: 1 })
  });
  const read = await fetch(`${url}/v1/kv/a%2Fb%2Fc`, { headers: auth });
  assert.equal((await read.json()).key, 'a/b/c');
});

test('a bare json body is stored as the value', async (t) => {
  const { db, app, url } = await start(t);
  await fetch(`${url}/v1/kv/bare`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify([1, 2, 3]) });
  const read = await fetch(`${url}/v1/kv/bare`, { headers: auth });
  assert.deepEqual((await read.json()).value, [1, 2, 3]);
});

test('inc, push and merge are reachable over post', async (t) => {
  const { db, app, url } = await start(t);
  const inc = await fetch(`${url}/v1/kv/n`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'inc', amount: 5 }) });
  assert.equal((await inc.json()).result, 5);
  const push = await fetch(`${url}/v1/kv/list`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'push', value: 'a' }) });
  assert.equal((await push.json()).result, 1);
  const bad = await fetch(`${url}/v1/kv/x`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'explode' }) });
  assert.equal(bad.status, 400);
});

test('mget, mset and search answer', async (t) => {
  const { db, app, url } = await start(t);
  await fetch(`${url}/v1/mset`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ entries: [['a', 'alpha text'], ['b', 'beta text']] }) });
  const many = await fetch(`${url}/v1/mget`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ keys: ['a', 'b', 'c'] }) });
  assert.deepEqual((await many.json()).values, ['alpha text', 'beta text', null]);
  const search = await fetch(`${url}/v1/search`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ q: 'alpha' }) });
  assert.equal((await search.json()).hits.length, 1);
});

test('keys and changes answer with filters', async (t) => {
  const db = new Qeed(':memory:', { changeLog: true });
  const app = db.listen({ token });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  db.set('user:1', 1);
  db.set('other', 2);
  const keys = await fetch(`${app.url}/v1/keys?prefix=user:`, { headers: auth });
  assert.deepEqual((await keys.json()).keys, ['user:1']);
  const changes = await fetch(`${app.url}/v1/changes?since=0`, { headers: auth });
  assert.equal((await changes.json()).changes.length, 2);
});

test('a bad body is a 400 and a huge body is a 413', async (t) => {
  const { url } = await start(t, { maxBodyBytes: 200 });
  const broken = await fetch(`${url}/v1/kv/a`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(broken.status, 400);
  const huge = await fetch(`${url}/v1/kv/a`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ value: 'x'.repeat(500) }) });
  assert.equal(huge.status, 413);
});

test('an unknown route is a 404 and a wrong method is a 405', async (t) => {
  const { db, app, url } = await start(t);
  const missing = await fetch(`${url}/v1/nothing`, { headers: auth });
  assert.equal(missing.status, 404);
  const wrong = await fetch(`${url}/v1/kv/a`, { method: 'PATCH', headers: auth });
  assert.equal(wrong.status, 405);
});

test('a public bind without a token is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.listen({ host: '0.0.0.0' }), (error) => error.code === 'QEED_SERVER');
  assert.throws(() => db.listen({ token: 'short' }), /at least 16/);
  db.close();
});

test('a public bind is allowed when the caller says so', async (t) => {
  const db = new Qeed(':memory:');
  const app = db.listen({ host: '127.0.0.1', allowUnauthenticated: true });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  const response = await fetch(`${app.url}/v1/health`);
  assert.equal(response.status, 200);
});
