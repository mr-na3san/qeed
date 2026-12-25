'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');
const { createRoutes } = require('../src/routes');

const make = (options) => {
  const db = new Qeed(':memory:');
  const router = createRoutes(db, { resource: 'users', ...options });
  return { db, router };
};

test('the routes describe a resource and the paths they answer', () => {
  const { db, router } = make();
  assert.equal(router.basePath, '/users');
  assert.deepEqual(router.routes.map((route) => `${route.method} ${route.path}`), [
    'GET /users',
    'GET /users/:key',
    'PUT /users/:key',
    'DELETE /users/:key'
  ]);
  db.close();
});

test('a read answers the value or a 404', () => {
  const { db, router } = make();
  db.set('u:1', { id: 1 });
  const read = router.match('GET', '/users/u:1');
  assert.deepEqual(read.handler({ params: read.params }), { status: 200, body: { key: 'u:1', value: { id: 1 } } });
  const missing = router.match('GET', '/users/nope');
  assert.deepEqual(missing.handler({ params: missing.params }), { status: 404, body: { error: 'not found' } });
  db.close();
});

test('a list answers every key under the prefix', () => {
  const { db, router } = make();
  db.set('u:1', 1);
  db.set('u:2', 2);
  const list = router.match('GET', '/users');
  assert.deepEqual(list.handler({ query: { prefix: 'u:' } }), {
    status: 200,
    body: { items: [{ key: 'u:1', value: 1 }, { key: 'u:2', value: 2 }] }
  });
  db.close();
});

test('a list refuses a bad limit rather than answering everything', () => {
  const { db, router } = make();
  const list = router.match('GET', '/users');
  assert.equal(list.handler({ query: { limit: 0 } }).status, 400);
  assert.equal(list.handler({ query: { limit: 'ten' } }).status, 400);
  db.close();
});

test('a write answers 201 the first time and 200 when it replaces', () => {
  const { db, router } = make();
  const write = router.match('PUT', '/users/u:1');
  assert.deepEqual(write.handler({ params: write.params, body: { id: 1 } }), { status: 201, body: { key: 'u:1', value: { id: 1 } } });
  assert.deepEqual(write.handler({ params: write.params, body: { id: 2 } }), { status: 200, body: { key: 'u:1', value: { id: 2 } } });
  assert.deepEqual(db.get('u:1'), { id: 2 });
  db.close();
});

test('a write without a body is a 400 and stores nothing', () => {
  const { db, router } = make();
  const write = router.match('PUT', '/users/u:1');
  assert.deepEqual(write.handler({ params: write.params }), { status: 400, body: { error: 'a request body is required' } });
  assert.equal(db.get('u:1'), undefined);
  db.close();
});

test('a null body is stored as an ordinary value, on purpose', () => {
  const { db, router } = make();
  const write = router.match('PUT', '/users/u:1');
  assert.deepEqual(write.handler({ params: write.params, body: null }), { status: 201, body: { key: 'u:1', value: null } });
  assert.equal(db.get('u:1'), null);
  const read = router.match('GET', '/users/u:1');
  assert.deepEqual(read.handler({ params: read.params }), { status: 200, body: { key: 'u:1', value: null } });
  db.close();
});

test('a delete answers 204 or 404', () => {
  const { db, router } = make();
  db.set('u:1', 1);
  const remove = router.match('DELETE', '/users/u:1');
  assert.deepEqual(remove.handler({ params: remove.params }), { status: 204, body: null });
  assert.equal(remove.handler({ params: remove.params }).status, 404);
  db.close();
});

test('match returns the handler and the path parameters, or null', () => {
  const { db, router } = make();
  const found = router.match('get', '/users/u%3A1');
  assert.deepEqual(found.params, { key: 'u:1' });
  assert.equal(router.match('POST', '/users'), null);
  assert.equal(router.match('GET', '/other'), null);
  assert.equal(router.match('GET', '/users/1/extra'), null);
  assert.equal(router.match('GET', '/users?limit=5').handler({ query: { limit: '5' } }).status, 200);
  db.close();
});

test('the namespace and the base path can be chosen', () => {
  const { db, router } = make({ namespace: 'app', basePath: '/v1/users' });
  const write = router.match('PUT', '/v1/users/u:1');
  assert.equal(write.handler({ params: write.params, body: 1 }).status, 201);
  assert.equal(db.get('u:1', { namespace: 'app' }), 1);
  assert.equal(db.get('u:1'), undefined);
  db.close();
});

test('a router needs a handle, a sane resource and a sane base path', () => {
  assert.throws(() => createRoutes({}), /open qeed handle/);
  const db = new Qeed(':memory:');
  assert.throws(() => createRoutes(db, { resource: 'not a name' }), /resource name/);
  assert.throws(() => createRoutes(db, { basePath: 'users' }), /base path/);
  assert.throws(() => createRoutes(db, { basePath: '/users/' }), /base path/);
  assert.throws(() => createRoutes(db, { namespace: '' }), /namespace/);
  db.close();
});
