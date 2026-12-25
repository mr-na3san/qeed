'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const { validators: v } = Qeed;

test('a schema rule rejects a write that does not fit', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('user:*', v.object({ name: v.string({ min: 1 }), age: v.optional(v.integer({ min: 0 })) }));
  db.set('user:1', { name: 'Ada', age: 36 });
  assert.throws(() => db.set('user:2', { age: 3 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.set('user:3', { name: '' }), /at least 1/);
  assert.equal(db.has('user:2'), false);
  db.close();
});

test('a key that matches no rule is written as it is', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('user:*', v.object({ name: v.string() }));
  db.set('session:9', 42);
  assert.equal(db.get('session:9'), 42);
  db.close();
});

test('validation runs on every write path', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('count:*', v.integer({ min: 0, max: 10 }));
  assert.throws(() => db.inc('count:a', 11), /at most 10/);
  db.defineSchema('list:*', v.array(v.string()));
  assert.throws(() => db.push('list:a', 5), /must be a string/);
  assert.throws(() => db.mset([['count:b', 'text']]), /finite number/);
  assert.throws(() => db.setIf('count:c', Qeed.MISSING, -1), /at least 0/);
  db.defineSchema('obj:*', v.object({ a: v.number() }));
  assert.throws(() => db.merge('obj:a', { a: 'no' }), /finite number/);
  db.close();
});

test('validate checks a value without writing it', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('cfg', v.object({ mode: v.string({ enum: ['a', 'b'] }) }));
  assert.equal(db.validate('cfg', { mode: 'a' }), true);
  assert.throws(() => db.validate('cfg', { mode: 'c' }), /must be one of/);
  assert.equal(db.has('cfg'), false);
  db.close();
});

test('the built in validators cover the common shapes', () => {
  const checks = [
    [v.string({ max: 3 }), 'abcd', false],
    [v.string({ pattern: /^x/ }), 'xy', true],
    [v.number({ min: 1, max: 2 }), 3, false],
    [v.integer(), 1.5, false],
    [v.boolean(), 'true', false],
    [v.buffer({ max: 2 }), Buffer.from('abc'), false],
    [v.date(), new Date('nope'), false],
    [v.array(v.number(), { min: 2 }), [1], false],
    [v.array(v.number(), { unique: true }), [1, 1], false],
    [v.object({ a: v.string() }, { strict: true }), { a: 'x', b: 1 }, false],
    [v.object({ a: v.string() }, { allowNull: true }), null, true],
    [v.record(v.number(), { max: 1 }), { a: 1, b: 2 }, false],
    [v.union([v.string(), v.number()]), true, false],
    [v.literal('on'), 'off', false],
    [v.nullable(v.string()), null, true],
    [v.optional(v.string()), undefined, true],
    [v.any(), { anything: true }, true],
    [v.predicate((value) => value === 'ok' || 'is not ok'), 'no', false]
  ];
  for (const [validator, value, expected] of checks) {
    assert.equal(validator(value) === null, expected, JSON.stringify(value));
  }
});

test('validation errors name the field that failed', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('p:*', v.object({ address: v.object({ city: v.string() }) }));
  assert.throws(() => db.set('p:1', { address: { city: 5 } }), /address\.city must be a string/);
  db.close();
});

test('rules can be removed and cleared', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('a:*', v.string());
  assert.equal(db.removeSchema('a:*'), true);
  db.set('a:1', 5);
  assert.equal(db.removeSchema('a:*'), false);
  db.defineSchema('b:*', v.string());
  db.schema.clear();
  db.set('b:1', 5);
  db.close();
});

test('a rule that is not a function is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.defineSchema('a:*', 'string'), /must be a function/);
  assert.throws(() => db.defineSchema('', v.any()), /non-empty/);
  db.close();
});

test('the strictest of overlapping rules wins', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('user:*', v.object({ name: v.string() }));
  db.defineSchema('user:admin', v.object({ name: v.string(), role: v.literal('admin') }));
  db.set('user:admin', { name: 'Ada', role: 'admin' });
  assert.throws(() => db.set('user:admin', { name: 'Ada', role: 'user' }), /must be "admin"/);
  db.close();
});
