'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a clock that jumps backwards is reported, not ignored', () => {
  let clock = 10_000;
  const db = new Qeed(':memory:', { now: () => clock, clockToleranceMs: 0 });
  const seen = [];
  db.events.on('clockSkew', (payload) => seen.push(payload));
  db.set('a', 1);
  clock = 4_000;
  db.set('b', 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].previous, 10_000);
  assert.equal(seen[0].current, 4_000);
  assert.equal(seen[0].backwardsByMs, 6_000);
  assert.equal(db.metrics.snapshot().counters['clock.skew'], 1);
  db.close();
});

test('the default reports and keeps working', () => {
  let clock = 10_000;
  const db = new Qeed(':memory:', { now: () => clock });
  db.set('a', 1);
  clock = 1_000;
  assert.equal(db.set('b', 2).key, 'b');
  assert.equal(db.get('b'), 2);
  db.close();
});

test('strict refuses the operation that noticed the jump', () => {
  let clock = 10_000;
  const db = new Qeed(':memory:', { now: () => clock, clockGuard: 'strict' });
  db.set('a', 1);
  clock = 1_000;
  assert.throws(() => db.set('b', 2), (error) => {
    assert.equal(error.code, 'QEED_VALIDATION');
    assert.equal(error.details.reason, 'clock-skew');
    return true;
  });
  assert.equal(db.get('b'), undefined);
  db.close();
});

test('off says nothing at all', () => {
  let clock = 10_000;
  const db = new Qeed(':memory:', { now: () => clock, clockGuard: 'off', clockToleranceMs: 0 });
  const seen = [];
  db.events.on('clockSkew', (payload) => seen.push(payload));
  db.set('a', 1);
  clock = 1_000;
  db.set('b', 2);
  assert.deepEqual(seen, []);
  assert.equal(db.metrics.snapshot().counters['clock.skew'], undefined);
  db.close();
});

test('a jump inside the tolerance is not a jump', () => {
  let clock = 10_000;
  const db = new Qeed(':memory:', { now: () => clock, clockToleranceMs: 1_000 });
  const seen = [];
  db.events.on('clockSkew', (payload) => seen.push(payload));
  db.set('a', 1);
  clock = 9_500;
  db.set('b', 2);
  assert.deepEqual(seen, []);
  clock = 8_000;
  db.set('c', 3);
  assert.equal(seen.length, 1);
  db.close();
});

test('a clock that only moves forward is never a jump', () => {
  let clock = 1_000;
  const db = new Qeed(':memory:', { now: () => clock, clockToleranceMs: 0 });
  const seen = [];
  db.events.on('clockSkew', (payload) => seen.push(payload));
  for (let index = 0; index < 5; index += 1) {
    db.set(`k:${index}`, index);
    clock += 10;
  }
  assert.deepEqual(seen, []);
  db.close();
});

test('the real clock is guarded too, without firing in normal use', () => {
  const db = new Qeed(':memory:');
  const seen = [];
  db.events.on('clockSkew', (payload) => seen.push(payload));
  for (let index = 0; index < 50; index += 1) db.set(`k:${index}`, index);
  assert.deepEqual(seen, []);
  db.close();
});

test('the guard options are validated', () => {
  assert.throws(() => new Qeed(':memory:', { clockGuard: 'panic' }), /clockGuard/);
  assert.throws(() => new Qeed(':memory:', { clockToleranceMs: -1 }), /clockToleranceMs/);
  assert.throws(() => new Qeed(':memory:', { clockToleranceMs: 'ten' }), /clockToleranceMs/);
});
