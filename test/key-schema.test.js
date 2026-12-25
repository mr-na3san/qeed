'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function guarded() {
  const db = new Qeed(':memory:');
  db.defineKeySchema('user/:id/:field', { id: 'int', field: 'string' });
  return db;
}

test('a key that matches its schema is accepted', () => {
  const db = guarded();
  db.set('user/42/name', 'Ada');
  db.set('user/-7/age', 36);
  assert.equal(db.get('user/42/name'), 'Ada');
  assert.equal(db.get('user/-7/age'), 36);
  db.close();
});

test('a key whose typed segment does not match is refused', () => {
  const db = guarded();
  assert.throws(() => db.set('user/abc/name', 1), (error) => {
    assert.equal(error.code, 'QEED_INVALID_KEY');
    assert.equal(error.details.segment, 'id');
    assert.equal(error.details.pattern, 'user/:id/:field');
    assert.match(error.message, /:id must be an integer/);
    return true;
  });
  assert.equal(db.stats().keys, 0);
  db.close();
});

test('a key that matches no schema passes untouched', () => {
  const db = guarded();
  db.set('anything/at/all', 1);
  db.set('user/42', 1);
  db.set('user/42/name/extra', 1);
  assert.equal(db.stats().keys, 3);
  db.close();
});

test('uuid and date segments are checked, not just integers', () => {
  const db = new Qeed(':memory:');
  db.defineKeySchema('session/:id', { id: 'uuid' });
  db.defineKeySchema('day/:date', { date: 'date' });
  db.set('session/3f0c2f6e-0f4a-4b8e-9a1f-1c2d3e4f5a6b', 1);
  db.set('day/2026-01-01', 1);
  assert.throws(() => db.set('session/not-a-uuid', 1), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.set('day/2026-13-45', 1), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.set('day/01-01-2026', 1), (error) => error.code === 'QEED_INVALID_KEY');
  db.close();
});

test('a RegExp type is accepted and enforced', () => {
  const db = new Qeed(':memory:');
  db.defineKeySchema('order/:id', { id: /^ORD-\d+$/ });
  db.set('order/ORD-1001', 1);
  assert.throws(() => db.set('order/1001', 1), (error) => error.code === 'QEED_INVALID_KEY');
  db.close();
});

test('an empty segment fails the string type', () => {
  const db = guarded();
  assert.throws(() => db.set('user/42/', 1), (error) => {
    assert.equal(error.details.segment, 'field');
    return true;
  });
  db.close();
});

test('every write path enforces the key schema', () => {
  const db = guarded();
  assert.throws(() => db.mset([['user/x/name', 1]]), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.bulkLoad([['user/x/name', 1]]), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.setIf('user/x/name', Qeed.MISSING, 1), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.inc('user/x/visits'), (error) => error.code === 'QEED_INVALID_KEY');
  assert.equal(db.stats().keys, 0);
  db.close();
});

test('removing a schema stops it being enforced', () => {
  const db = guarded();
  assert.throws(() => db.set('user/x/name', 1), (error) => error.code === 'QEED_INVALID_KEY');
  assert.equal(db.removeKeySchema('user/:id/:field'), true);
  assert.equal(db.removeKeySchema('user/:id/:field'), false);
  db.set('user/x/name', 1);
  assert.equal(db.get('user/x/name'), 1);
  db.close();
});

test('the declared schemas are listed', () => {
  const db = guarded();
  db.defineKeySchema('day/:date', { date: 'date' });
  assert.deepEqual(db.keySchemas(), ['user/:id/:field', 'day/:date']);
  db.defineKeySchema('user/:id/:field', { id: 'uuid', field: 'string' });
  assert.deepEqual(db.keySchemas(), ['user/:id/:field', 'day/:date']);
  db.close();
});

test('a declaration that cannot be enforced is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.defineKeySchema('', { id: 'int' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.defineKeySchema('user/:id', {}), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.defineKeySchema('user/:id', { id: 'int', other: 'string' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.defineKeySchema('user/:id', { id: 'number' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.defineKeySchema('user/:id', { id: 5 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.defineKeySchema('user/:id', null), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a key schema and a value schema both apply to the same key', () => {
  const db = new Qeed(':memory:');
  const { validators: v } = Qeed;
  db.defineKeySchema('user/:id', { id: 'int' });
  db.defineSchema('user/*', v.object({ name: v.string({ min: 1 }) }));
  assert.throws(() => db.set('user/x', { name: 'Ada' }), (error) => error.code === 'QEED_INVALID_KEY');
  assert.throws(() => db.set('user/1', { name: '' }), (error) => error.code === 'QEED_VALIDATION');
  db.set('user/1', { name: 'Ada' });
  assert.deepEqual(db.get('user/1'), { name: 'Ada' });
  db.close();
});

test('the namespace is named in the refusal', () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  db.defineKeySchema('user/:id', { id: 'int' });
  assert.throws(() => db.set('user/x', 1), (error) => {
    assert.match(error.message, /"app\/user\/x"/);
    assert.equal(error.details.namespace, 'app');
    return true;
  });
  db.close();
});
