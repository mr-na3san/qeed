'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const userShape = () => Qeed.shape({
  name: 'string',
  age: 'int?',
  nickname: 'string|null?',
  tags: 'array?',
  address: { city: 'string' }
});

test('a shape validates a plain object from type names', () => {
  const check = userShape();
  assert.equal(check({ name: 'Ada', address: { city: 'Cairo' } }), null);
  assert.equal(check({ name: 'Ada', age: 36, nickname: null, tags: [], address: { city: 'Cairo' } }), null);
});

test('a shape names the field that is wrong', () => {
  const check = userShape();
  assert.match(check({ name: 5, address: { city: 'C' } }), /^name must be a string/);
  assert.match(check({ name: 'Ada', age: 'old', address: { city: 'C' } }), /^age must be a finite number/);
  assert.match(check({ name: 'Ada' }), /^address must be a plain object/);
  assert.match(check({ name: 'Ada', address: {} }), /^address\.city must be a string/);
});

test('the ? and |null suffixes mean optional and nullable', () => {
  const check = Qeed.shape({ a: 'string?', b: 'string|null', c: 'string|null?' });
  assert.equal(check({}), 'b must be a string, received undefined');
  assert.equal(check({ b: null }), null);
  assert.equal(check({ b: 'x' }), null);
  assert.equal(check({ b: 'x', a: 'y', c: null }), null);
  assert.equal(check({ b: 'x', a: undefined, c: undefined }), null);
});

test('a shape nests', () => {
  const check = Qeed.shape({ user: { name: 'string', address: { city: 'string' } } });
  assert.equal(check({ user: { name: 'Ada', address: { city: 'Cairo' } } }), null);
  assert.match(check({ user: { name: 'Ada', address: {} } }), /^user\.address\.city/);
});

test('a shape takes a validator function where a type name is not enough', () => {
  const { validators: v } = Qeed;
  const check = Qeed.shape({ code: v.string({ pattern: /^[A-Z]{3}$/ }), score: 'number' });
  assert.equal(check({ code: 'ABC', score: 1 }), null);
  assert.match(check({ code: 'abc', score: 1 }), /^code does not match/);
});

test('a shape can be strict about unknown fields', () => {
  const loose = Qeed.shape({ a: 'string' });
  const strict = Qeed.shape({ a: 'string' }, { strict: true });
  assert.equal(loose({ a: 'x', b: 1 }), null);
  assert.match(strict({ a: 'x', b: 1 }), /unknown field "b"/);
});

test('a shape works as a schema for a key pattern', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('user/*', userShape());
  db.set('user/1', { name: 'Ada', address: { city: 'Cairo' } });
  assert.deepEqual(db.get('user/1'), { name: 'Ada', address: { city: 'Cairo' } });
  assert.throws(() => db.set('user/2', { name: 'Ada' }), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a shape declaration that cannot be enforced is refused', () => {
  assert.throws(() => Qeed.shape({ name: 'nope' }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.shape(null), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.shape([1]), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.shape({ name: 5 }), (error) => error.code === 'QEED_VALIDATION');
});

test('the same shape object can be used twice', () => {
  const spec = { name: 'string' };
  const first = Qeed.shape(spec);
  const second = Qeed.shape(spec);
  assert.equal(first({ name: 'Ada' }), null);
  assert.equal(second({ name: 1 }), 'name must be a string, received number');
});
