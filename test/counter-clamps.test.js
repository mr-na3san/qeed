'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('inc stops at the maximum and stores what it returns', () => {
  const db = new Qeed(':memory:');
  db.set('n', 5);
  assert.equal(db.inc('n', 10, { max: 10 }), 10);
  assert.equal(db.get('n'), 10);
  assert.equal(db.inc('n', 1, { max: 10 }), 10);
  db.close();
});

test('inc stops at the minimum', () => {
  const db = new Qeed(':memory:');
  db.set('n', 5);
  assert.equal(db.inc('n', -50, { min: 0 }), 0);
  assert.equal(db.get('n'), 0);
  db.close();
});

test('a counter inside its bounds moves by the amount', () => {
  const db = new Qeed(':memory:');
  db.set('n', 5);
  assert.equal(db.inc('n', 3, { min: 0, max: 10 }), 8);
  db.close();
});

test('dec clamps too, because it is inc with a negative amount', () => {
  const db = new Qeed(':memory:');
  db.set('n', 5);
  assert.equal(db.dec('n', 100, { min: 1 }), 1);
  assert.equal(db.get('n'), 1);
  db.close();
});

test('a clamp works from a missing key, which starts at zero', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.inc('missing', -5, { min: 0 }), 0);
  assert.equal(db.get('missing'), 0);
  db.close();
});

test('a fractional counter clamps to a fractional bound', () => {
  const db = new Qeed(':memory:');
  db.set('n', 0.5);
  assert.equal(db.inc('n', 0.1, { max: 0.55 }), 0.55);
  db.close();
});

test('bounds are validated', () => {
  const db = new Qeed(':memory:');
  db.set('n', 1);
  assert.throws(() => db.inc('n', 1, { min: 'low' }), /min must be a finite number/);
  assert.throws(() => db.inc('n', 1, { max: Number.NaN }), /max must be a finite number/);
  assert.throws(() => db.inc('n', 1, { min: 5, max: 1 }), /must not be greater than max/);
  db.close();
});

test('a clamp does not change the other inc rules', () => {
  const db = new Qeed(':memory:');
  db.set('text', 'not a number');
  assert.throws(() => db.inc('text', 1, { max: 10 }), /requires the existing value to be a number/);
  db.set('n', 1);
  assert.throws(() => db.inc('n', Number.MAX_SAFE_INTEGER), /safe integer/);
  assert.equal(db.inc('n', Number.MAX_SAFE_INTEGER, { max: 100 }), 100);
  db.close();
});
