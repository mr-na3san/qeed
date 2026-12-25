'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { createRoutes } = require('../src/routes');
const { createRedisFacade } = require('../src/redis');
const { createResolvers } = require('../src/graphql');
const { createFlags } = require('../src/flags');
const { QeedLevel } = require('../packages/abstract-level/index.js');

const withDir = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('F2 restore refuses while another handle on the same file is open', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.set('a', 1);
    const copy = path.join(dir, 'copy.sqlite');
    first.backup(copy);
    const second = new Qeed(file);
    assert.throws(() => first.restore(copy), (error) => {
      assert.equal(error.code, 'QEED_RESTORE_IN_USE');
      assert.match(error.message, /other handle/);
      return true;
    });
    second.close();
    assert.equal(first.restore(copy).path, file);
    first.close();
  });
});

test('F3 a malformed percent-encoding is an unrouted path, not a throw', () => {
  const db = new Qeed(':memory:');
  const router = createRoutes(db, { resource: 'users' });
  assert.equal(router.match('GET', '/users/%E0%A4%A'), null);
  assert.equal(router.match('GET', '/users/%ZZ'), null);
  assert.deepEqual(router.match('GET', '/users/u%3A1').params, { key: 'u:1' });
  db.close();
});

test('F4 a handler called with no request at all still answers', () => {
  const db = new Qeed(':memory:');
  const router = createRoutes(db, { resource: 'users' });
  db.set('u:1', 1);
  assert.deepEqual(router.match('GET', '/users').handler(), { status: 200, body: { items: [{ key: 'u:1', value: 1 }] } });
  assert.deepEqual(router.match('GET', '/users/u:1').handler(), { status: 400, body: { error: 'a key is required' } });
  assert.deepEqual(router.match('DELETE', '/users/u:1').handler(), { status: 400, body: { error: 'a key is required' } });
  db.close();
});

test('F5 a collection read stays in its namespace whatever the caller passes', () => {
  const db = new Qeed(':memory:');
  const users = db.collection('users');
  users.set('a', 1);
  db.set('b', 2, { namespace: 'billing' });
  assert.deepEqual(users.keys({ namespace: 'billing' }), ['a']);
  assert.deepEqual(users.all({ namespace: 'billing' }), [{ key: 'a', value: 1 }]);
  db.close();
});

test('F6 null where options are optional is treated as empty, and a null value is still a value', () => {
  const db = new Qeed(':memory:', { fts: true, history: true });
  db.set('k', null);
  assert.equal(db.get('k'), null);
  db.set('k', 1, null);
  assert.equal(db.get('k'), 1);
  assert.deepEqual(db.keys(null).includes('k'), true);
  assert.equal(typeof db.count(null), 'number');
  assert.equal(typeof db.stats(null).keys, 'number');
  assert.equal(typeof db.expiring(null).length, 'number');
  assert.equal(typeof db.search('k', null).length, 'number');
  db.close();
});

test('F8 redis incr refuses a stored non-integer instead of moving it by one', () => {
  const db = new Qeed(':memory:');
  const r = createRedisFacade(db);
  r.set('n', 1.5);
  assert.throws(() => r.incr('n'), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(r.get('n'), 1.5);
  db.close();
});

test('F9 an empty prefix is no filter in the graphql helpers', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  const resolvers = createResolvers(db);
  assert.equal(resolvers.Query.list({}, { prefix: '' }).length, 2);
  assert.equal(resolvers.Query.count({}, { prefix: '' }), 2);
  assert.equal(resolvers.Query.list({}, { prefix: 'a' }).length, 1);
  db.close();
});

test('F10 a non-boolean flag default is refused, not coerced', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  assert.throws(() => flags.define('x', { default: 'yes' }), /must be a boolean/);
  assert.deepEqual(flags.names(), []);
  db.close();
});

test('F11 a snippet escapes stored content before the marks go in', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.set('note:1', { body: 'hello <script>alert(1)</script> world' });
  const hit = db.search('hello')[0];
  assert.match(hit.snippet, /<mark>hello<\/mark>/);
  assert.match(hit.snippet, /&lt;script&gt;/);
  assert.equal(hit.snippet.includes('<script>'), false);
  db.close();
});

test('F12 where() finds a row through an array index, at every depth', () => {
  const db = new Qeed(':memory:');
  db.set('flat', { items: [{ sku: 'abc' }, { sku: 'def' }] });
  db.set('deep', { a: { list: [{ b: [{ c: 7 }] }] } });
  db.set('other', { items: [{ sku: 'zzz' }] });

  assert.deepEqual(db.query().where('items.0.sku', 'eq', 'abc').get().map((row) => row.key), ['flat']);
  assert.deepEqual(db.query().where('items.1.sku', 'eq', 'def').get().map((row) => row.key), ['flat']);
  assert.deepEqual(db.query().where('a.list.0.b.0.c', 'eq', 7).get().map((row) => row.key), ['deep']);
  assert.deepEqual(db.query().where('items.0.sku', 'eq', 'nope').get(), []);

  const sql = db.query().where('items.0.sku', 'eq', 'abc').toSQL().sql;
  assert.match(sql, /\$\."?items"?\[0\]/);
  assert.doesNotMatch(sql, /"0"/);

  assert.deepEqual(db.query().where('items.0.sku', 'eq', 'abc').sort('items.0.sku').get().map((row) => row.key), ['flat']);
  assert.throws(() => db.query().where('__proto__.x', '=', 1), /forbidden identifier/);
  db.close();
});

test('F13 a Buffer key is refused by the abstract-level backend', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db });
  await level.open();
  await assert.rejects(() => level.put(Buffer.from('k'), 'v', { keyEncoding: 'buffer' }), /keys are strings/);
  await level.put('k', 'v');
  assert.equal(await level.get('k'), 'v');
  await level.close();
  db.close();
});

test('a lone surrogate in a key is refused, so a key cannot come back as something else', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('bad\uD800key', 1), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.set('\uDC00low', 1), (error) => error.code === 'QEED_INVALID_KEY');
  db.set('emoji 😀', 1);
  assert.deepEqual(db.keys({ limit: 5 }), ['emoji 😀']);
  db.close();
});
