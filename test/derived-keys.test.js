'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

test('a derived key computes once and is reused while its sources hold still', () => {
  const db = new Qeed(':memory:');
  db.set('a', 2);
  db.set('b', 3);
  let calls = 0;
  const compute = (values) => {
    calls += 1;
    return values[0] + values[1];
  };
  assert.equal(db.derive('sum', ['a', 'b'], compute), 5);
  assert.equal(db.derived('sum', { compute }), 5);
  assert.equal(db.derived('sum', { compute }), 5);
  assert.equal(calls, 1);
  db.close();
});

test('a derived key recomputes after a source changes', () => {
  const db = new Qeed(':memory:');
  db.set('a', 2);
  db.set('b', 3);
  const compute = (values) => values[0] + values[1];
  db.derive('sum', ['a', 'b'], compute);
  db.set('a', 10);
  assert.equal(db.derived('sum', { compute }), 13);
  db.delete('b');
  assert.equal(db.derived('sum', { compute }), 10);
  db.close();
});

test('a source rewritten to the same length in the same millisecond still invalidates', () => {
  const db = new Qeed(':memory:');
  db.set('a', 'aaa');
  db.derive('echo', ['a'], (values) => values[0]);
  db.set('a', 'bbb');
  assert.equal(db.derived('echo', { compute: (values) => values[0] }), 'bbb');
  db.close();
});

test('a missing source arrives as null', () => {
  const db = new Qeed(':memory:');
  db.derive('count', ['absent'], (values) => (values[0] === null ? 0 : 1));
  assert.equal(db.derived('count', { compute: (values) => (values[0] === null ? 0 : 1) }), 0);
  db.set('absent', 'here');
  assert.equal(db.derived('count', { compute: (values) => (values[0] === null ? 0 : 1) }), 1);
  db.close();
});

test('the registration and the cached value survive a reopen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-derived-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.set('a', 4);
    let calls = 0;
    const compute = (values) => {
      calls += 1;
      return values[0] * 2;
    };
    assert.equal(first.derive('double', ['a'], compute), 8);
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.derivedKeys(), ['double']);
    assert.equal(second.derived('double', { compute }), 8);
    assert.equal(calls, 1);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refresh recomputes even when nothing changed', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  let calls = 0;
  const compute = () => {
    calls += 1;
    return calls;
  };
  db.derive('runs', ['a'], compute);
  assert.equal(db.refreshDerived('runs', { compute }), 2);
  assert.equal(db.derived('runs', { compute }), 2);
  db.close();
});

test('a derived key refuses a name that a real key holds, and the reverse is refused too', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('taken', 'real');
  assert.throws(() => db.derive('taken', ['a'], () => 1), /a key already exists/);
  db.derive('computed', ['a'], () => 1);
  assert.throws(() => db.derive('computed', ['a'], () => 2), /already registered/);
  db.set('computed', 'real');
  assert.throws(() => db.derived('computed', { compute: () => 1 }), /ambiguous/);
  db.close();
});

test('a derived key refuses a self source, an empty source list and an async compute', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.derive('x', [], () => 1), /at least one source/);
  assert.throws(() => db.derive('x', ['x'], () => 1), /cannot use itself/);
  assert.throws(() => db.derive('x', ['a'], 'nope'), /must be a function/);
  db.set('a', 1);
  assert.throws(() => db.derive('x', ['a'], async () => 1), /must be synchronous/);
  db.close();
});

test('a derived key is not a key: it does not appear in keys or stats', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.derive('d', ['a'], () => 1);
  assert.deepEqual(db.keys({ limit: 10 }), ['a']);
  assert.equal(db.stats().keys, 1);
  db.close();
});

test('a derive that throws leaves no registration behind, and none after a reopen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-derived-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.set('x', 1);
    assert.throws(() => first.derive('async', ['x'], async () => 1), /synchronous/);
    assert.throws(() => first.derive('promise', ['x'], () => Promise.resolve(2)), /synchronous/);
    assert.throws(() => first.derive('boom', ['x'], () => {
      throw new Error('compute failed');
    }), /compute failed/);
    assert.deepEqual(first.derivedKeys(), []);
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.derivedKeys(), []);
    assert.throws(() => second.derived('async', { compute: () => 1 }), /no derived key/);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reading a stale derived key without compute names derived and says what to pass', () => {
  const db = new Qeed(':memory:');
  db.set('x', 1);
  db.derive('d', ['x'], (values) => values[0]);
  db.set('x', 2);
  assert.throws(() => db.derived('d'), (error) => {
    assert.match(error.message, /derived\('d'\)/);
    assert.match(error.message, /compute function/);
    return true;
  });
  assert.equal(db.derived('d', { compute: (values) => values[0] }), 2);
  db.close();
});

test('removing a derived key forgets it', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.derive('d', ['a'], () => 1);
  assert.equal(db.removeDerived('d'), true);
  assert.deepEqual(db.derivedKeys(), []);
  assert.throws(() => db.derived('d', { compute: () => 1 }), /no derived key/);
  assert.equal(db.removeDerived('d'), false);
  db.close();
});

test('a read-only handle can read a derived key and cannot register one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-derived-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 2);
    writer.derive('double', ['a'], (values) => values[0] * 2);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.equal(reader.derived('double', { compute: (values) => values[0] * 2 }), 4);
    assert.throws(() => reader.derive('other', ['a'], () => 1), /read-only/i);
    assert.throws(() => reader.refreshDerived('double', { compute: () => 1 }), /read-only/i);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
