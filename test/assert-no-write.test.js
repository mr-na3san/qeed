'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded() {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 10; index += 1) db.set(`key${index}`, { team: index % 2, score: index });
  return db;
}

test('a function that only reads passes and its value comes back', () => {
  const db = seeded();
  const rows = db.assertNoWrite(() => db.query().where('team', 'eq', 1).get());
  assert.equal(rows.length, 5);
  assert.equal(db.assertNoWrite(() => db.get('key1')).score, 1);
  assert.equal(db.assertNoWrite(() => 'plain value'), 'plain value');
  db.close();
});

test('a write inside the function is refused, with what wrote', () => {
  const db = seeded();
  assert.throws(() => db.assertNoWrite(() => db.set('new', 1)), (error) => {
    assert.equal(error.code, 'QEED_UNEXPECTED_WRITE');
    assert.equal(error.details.writes.length, 1);
    assert.deepEqual(error.details.writes[0], { type: 'set', key: 'new' });
    return true;
  });
  assert.equal(db.get('new'), 1, 'the write itself still happened');
  db.close();
});

test('every kind of write is caught', () => {
  const db = seeded();
  const writes = [
    () => db.set('a', 1),
    () => db.delete('key0'),
    () => db.mset([['b', 2]]),
    () => db.bulkLoad([['c', 3]]),
    () => db.seed({ default: { d: 4 } }),
    () => db.inc('counter'),
    () => db.clear()
  ];
  for (const write of writes) {
    assert.throws(() => db.assertNoWrite(write), (error) => error.code === 'QEED_UNEXPECTED_WRITE');
  }
  db.close();
});

test('a refused write is not counted as a write', () => {
  const db = seeded();
  assert.throws(() => db.assertNoWrite(() => db.set('', 1)), (error) => error.code === 'QEED_INVALID_KEY');
  db.close();
});

test('the tap is removed when the function throws', () => {
  const db = seeded();
  assert.throws(() => db.assertNoWrite(() => {
    throw new Error('boom');
  }), /boom/);
  assert.equal(db.assertNoWrite(() => db.get('key0')).score, 0);
  db.set('after', 1);
  assert.equal(db.get('after'), 1);
  db.close();
});

test('assertNoWrite needs a synchronous function', () => {
  const db = seeded();
  assert.throws(() => db.assertNoWrite(5), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.assertNoWrite(async () => 1), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a transaction that commits is a write, and one that throws reports its own error', () => {
  const db = seeded();
  assert.throws(() => db.assertNoWrite(() => db.transaction(() => {
    db.set('inside', 1);
  })), (error) => error.code === 'QEED_UNEXPECTED_WRITE');
  assert.throws(() => db.assertNoWrite(() => db.transaction(() => {
    db.set('rolled', 1);
    throw new Error('stop');
  })), /stop/);
  assert.equal(db.get('inside'), 1);
  assert.equal(db.get('rolled'), undefined);
  db.close();
});

test('a read that expires a row counts as a write, because it is one', () => {
  const db = new Qeed(':memory:');
  db.set('short', 1, { ttl: 1 });
  const wait = Date.now() + 5;
  while (Date.now() < wait) { /* spin briefly so the ttl passes */ }
  assert.throws(() => db.assertNoWrite(() => db.get('short')), (error) => {
    assert.equal(error.code, 'QEED_UNEXPECTED_WRITE');
    assert.ok(error.details.writes.some((write) => write.type === 'expire'));
    return true;
  });
  db.close();
});
