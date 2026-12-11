'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('commits every write and returns the callback result', () => {
  const db = new Qeed(':memory:');
  const result = db.transaction(() => {
    db.set('a', 1);
    db.set('b', 2);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(db.get('a'), 1);
  assert.equal(db.get('b'), 2);
  db.close();
});

test('rolls back every write when the callback throws', () => {
  const db = new Qeed(':memory:');
  db.set('before', true);
  assert.throws(() => {
    db.transaction(() => {
      db.set('a', 1);
      db.delete('before');
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(db.has('a'), false);
  assert.equal(db.get('before'), true);
  db.close();
});

test('nested transactions use savepoints', () => {
  const db = new Qeed(':memory:');
  db.transaction(() => {
    db.set('outer', 1);
    try {
      db.transaction(() => {
        db.set('inner', 2);
        throw new Error('inner failure');
      });
    } catch {
      // the inner transaction rolled back only its own writes
    }
    db.set('after', 3);
  });
  assert.equal(db.get('outer'), 1);
  assert.equal(db.has('inner'), false);
  assert.equal(db.get('after'), 3);
  db.close();
});

test('nested success commits with the outer transaction', () => {
  const db = new Qeed(':memory:');
  db.transaction(() => {
    db.transaction(() => db.set('inner', 1));
    db.set('outer', 2);
  });
  assert.equal(db.get('inner'), 1);
  assert.equal(db.get('outer'), 2);
  db.close();
});

test('rejects async callbacks with a clear error', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.transaction(async () => {}), Qeed.TransactionError);
  assert.throws(() => db.transaction(async () => {}), /synchronous/);
  assert.equal(db.get('a'), undefined);
  db.close();
});

test('rejects callbacks that return a promise', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.transaction(() => Promise.resolve(1)), Qeed.TransactionError);
  assert.equal(db.has('a'), false);
  db.close();
});

test('rejects non function callbacks', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.transaction(42), Qeed.TransactionError);
  db.close();
});

test('user errors keep their type after a rollback', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.transaction(() => {
    db.set('x', 1);
    throw new Qeed.ValidationError('bad input');
  }), Qeed.ValidationError);
  assert.equal(db.has('x'), false);
  db.close();
});

test('a rolled back transaction leaves the handle usable', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.transaction(() => { throw new Error('nope'); }));
  db.set('ok', true);
  assert.equal(db.get('ok'), true);
  db.close();
});
