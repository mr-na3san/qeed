'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a write that would exceed the namespace budget is refused with a code', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 100 });
  try {
    db.set('a', 'x'.repeat(60));
    assert.throws(() => db.set('b', 'y'.repeat(60)), (error) => {
      assert.equal(error.code, 'QEED_WRITE');
      assert.equal(error.details.reason, 'budget');
      assert.equal(error.details.namespace, 'default');
      assert.equal(error.details.budget, 100);
      return true;
    });
    assert.equal(db.get('b'), undefined);
  } finally {
    db.close();
  }
});

test('a write inside the budget still lands', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 100 });
  try {
    db.set('a', 'x'.repeat(50));
    db.set('b', 'y'.repeat(40));
    assert.equal(db.stats().keys, 2);
  } finally {
    db.close();
  }
});

test('overwriting a key counts the replacement, not the sum', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 120 });
  try {
    db.set('a', 'x'.repeat(100));
    db.set('a', 'y'.repeat(100));
    assert.equal(db.get('a').length, 100);
    db.set('b', 'z'.repeat(10));
    assert.equal(db.stats().keys, 2);
  } finally {
    db.close();
  }
});

test('the budget is per namespace', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 60 });
  try {
    db.set('a', 'x'.repeat(50));
    db.set('a', 'y'.repeat(50), { namespace: 'other' });
    assert.equal(db.get('a').length, 50);
    assert.equal(db.get('a', { namespace: 'other' }).length, 50);
    assert.throws(() => db.set('b', 'z'.repeat(20)), (error) => error.code === 'QEED_WRITE');
  } finally {
    db.close();
  }
});

test('a budget of zero means no budget', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 0 });
  try {
    db.set('a', 'x'.repeat(10_000));
    assert.equal(db.get('a').length, 10_000);
  } finally {
    db.close();
  }
});

test('a negative budget is refused at construction', () => {
  assert.throws(() => new Qeed(':memory:', { maxNamespaceBytes: -1 }), (error) => error.name === 'ValidationError');
  assert.throws(() => new Qeed(':memory:', { maxNamespaceBytes: '100' }), (error) => error.name === 'ValidationError');
});

test('a batch write stops at the budget without leaving a partial batch', () => {
  const db = new Qeed(':memory:', { maxNamespaceBytes: 100 });
  try {
    assert.throws(() => db.mset({ a: 'x'.repeat(60), b: 'y'.repeat(60) }), (error) => error.code === 'QEED_WRITE');
    assert.equal(db.stats().keys, 0, 'a refused batch left a row behind');
  } finally {
    db.close();
  }
});
