'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('seed fills several namespaces in one call', () => {
  const db = new Qeed(':memory:');
  const report = db.seed({
    users: { ada: { name: 'Ada' }, grace: { name: 'Grace' } },
    config: { theme: 'dark' }
  });
  assert.equal(report.count, 3);
  assert.equal(report.skipped, 0);
  assert.deepEqual(report.namespaces, ['users', 'config']);
  assert.deepEqual(db.get('ada', { namespace: 'users' }), { name: 'Ada' });
  assert.equal(db.get('theme', { namespace: 'config' }), 'dark');
  assert.equal(db.get('ada'), undefined);
  db.close();
});

test('seed takes rows when a fixture needs meta or a ttl', () => {
  const db = new Qeed(':memory:');
  db.seed([
    { namespace: 'users', key: 'ada', value: { name: 'Ada' }, meta: { role: 'admin' } },
    { namespace: 'sessions', key: 's1', value: { user: 'ada' }, ttl: 60_000 }
  ]);
  assert.deepEqual(db.inspect('ada', { namespace: 'users' }).meta, { role: 'admin' });
  assert.ok(db.inspect('s1', { namespace: 'sessions' }).expiresAt > Date.now());
  db.close();
});

test('seeding the same fixtures twice changes nothing the second time', () => {
  const db = new Qeed(':memory:');
  const fixtures = { users: { ada: { name: 'Ada' } } };
  db.seed(fixtures);
  const before = db.inspect('ada', { namespace: 'users' });
  const second = db.seed(fixtures, { overwrite: false });
  assert.equal(second.count, 0);
  assert.equal(second.skipped, 1);
  assert.deepEqual(db.inspect('ada', { namespace: 'users' }).updatedAt, before.updatedAt);
  db.close();
});

test('a fixture that fails validation rolls the whole seed back', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.seed({ users: { ada: { name: 'Ada' }, bad: null }, other: { k: Symbol('nope') } }), (error) => error.code === 'QEED_INVALID_VALUE' || error.code === 'QEED_VALIDATION');
  assert.equal(db.stats().keys, 0);
  db.close();
});

test('seed rows go through the key schema and the value schema', () => {
  const db = new Qeed(':memory:');
  const { validators: v } = Qeed;
  db.defineKeySchema('user/:id', { id: 'int' });
  db.defineSchema('user/*', v.object({ name: v.string({ min: 1 }) }));
  assert.throws(() => db.seed({ default: { 'user/abc': { name: 'Ada' } } }), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.seed({ default: { 'user/1': { name: '' } } }), (error) => error.code === 'QEED_VALIDATION');
  db.seed({ default: { 'user/1': { name: 'Ada' } } });
  assert.deepEqual(db.get('user/1'), { name: 'Ada' });
  db.close();
});

test('seed refuses fixtures that are not a shape it understands', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.seed(5), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.seed({ users: [1, 2] }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.seed([{ value: 1 }]), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.seed([5]), (error) => error.code === 'QEED_VALIDATION');
  assert.deepEqual(db.seed({}), { count: 0, skipped: 0, namespaces: [], mode: 'bulk' });
  db.close();
});

test('seed honours the handle namespace and an explicit one', () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  db.seed([{ key: 'plain', value: 1 }]);
  assert.equal(db.get('plain'), 1);
  db.seed({ other: { key: 2 } });
  assert.equal(db.get('key', { namespace: 'other' }), 2);
  db.close();
});

test('a seeded database survives reopening', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-seed-'));
  try {
    const file = path.join(dir, 'seed.sqlite');
    const first = new Qeed(file);
    first.seed({ users: { ada: { name: 'Ada' } } });
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.get('ada', { namespace: 'users' }), { name: 'Ada' });
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
