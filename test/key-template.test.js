'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const userKey = () => Qeed.keyTemplate('user/:id/:field', { id: 'int', field: 'string' });

test('a template builds a key from typed values', () => {
  const template = userKey();
  assert.equal(template.build({ id: 42, field: 'name' }), 'user/42/name');
  assert.equal(template.build({ id: -7, field: 'age' }), 'user/-7/age');
  assert.equal(template.pattern, 'user/:id/:field');
  assert.deepEqual(template.segments, ['user', ':id', ':field']);
});

test('a template parses a key back into typed values', () => {
  const parsed = userKey().parse('user/42/name');
  assert.deepEqual(parsed, { id: 42, field: 'name' });
  assert.equal(typeof parsed.id, 'number');
});

test('parse returns null for a key the template does not describe', () => {
  const template = userKey();
  assert.equal(template.parse('user/abc/name'), null);
  assert.equal(template.parse('user/42'), null);
  assert.equal(template.parse('account/42/name'), null);
  assert.equal(template.parse('user/42/'), null);
  assert.equal(template.matches('user/42/name'), true);
  assert.equal(template.matches('user/abc/name'), false);
});

test('build refuses a value of the wrong type or a missing one', () => {
  const template = userKey();
  assert.throws(() => template.build({ id: 1.5, field: 'x' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => template.build({ id: '7', field: 'x' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => template.build({ id: 7 }), (error) => /:field/.test(error.message));
  assert.throws(() => template.build(), (error) => error.code === 'QEED_VALIDATION');
});

test('a date template takes a Date or a YYYY-MM-DD string', () => {
  const template = Qeed.keyTemplate('day/:date', { date: 'date' });
  assert.equal(template.build({ date: '2026-01-02' }), 'day/2026-01-02');
  assert.equal(template.build({ date: new Date('2026-01-02T15:00:00Z') }), 'day/2026-01-02');
  assert.throws(() => template.build({ date: '02/01/2026' }), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(template.parse('day/2026-13-45'), null);
});

test('a uuid template checks the shape in both directions', () => {
  const template = Qeed.keyTemplate('session/:id', { id: 'uuid' });
  const id = '3f0c2f6e-0f4a-4b8e-9a1f-1c2d3e4f5a6b';
  assert.equal(template.build({ id }), `session/${id}`);
  assert.deepEqual(template.parse(`session/${id}`), { id });
  assert.throws(() => template.build({ id: 'nope' }), (error) => error.code === 'QEED_VALIDATION');
});

test('a RegExp type is enforced in both directions', () => {
  const template = Qeed.keyTemplate('order/:id', { id: /^ORD-\d+$/ });
  assert.equal(template.build({ id: 'ORD-1001' }), 'order/ORD-1001');
  assert.deepEqual(template.parse('order/ORD-1001'), { id: 'ORD-1001' });
  assert.throws(() => template.build({ id: '1001' }), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(template.parse('order/1001'), null);
});

test('a template and a key schema agree about what a valid key is', () => {
  const db = new Qeed(':memory:');
  const template = userKey();
  db.defineKeySchema(template.pattern, { id: 'int', field: 'string' });
  db.set(template.build({ id: 9, field: 'name' }), 'Ada');
  assert.throws(() => db.set('user/nine/name', 'Ada'), (error) => error.code === 'QEED_INVALID_KEY');
  assert.equal(template.matches('user/nine/name'), false);
  db.close();
});

test('a template declaration that cannot be enforced is refused', () => {
  assert.throws(() => Qeed.keyTemplate('', { id: 'int' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.keyTemplate('user/:id', {}), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.keyTemplate('user/:id', { id: 'int', other: 'string' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.keyTemplate('user/:id', { id: 'number' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.keyTemplate('user/:id', null), (error) => error.code === 'QEED_VALIDATION');
});

test('a literal segment is required exactly', () => {
  const template = Qeed.keyTemplate('app/user/:id', { id: 'int' });
  assert.equal(template.build({ id: 1 }), 'app/user/1');
  assert.equal(template.parse('app/admin/1'), null);
});
