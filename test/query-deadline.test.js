'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const fill = (db, count = 30_000) => {
  const entries = [];
  for (let index = 0; index < count; index += 1) entries.push([`row:${index}`, { index, text: 'x'.repeat(40) }]);
  db.mset(entries);
};

test('a scan past its deadline stops with a deadline error', () => {
  const db = new Qeed(':memory:');
  fill(db);
  let seen = 0;
  assert.throws(() => db.query().deadline(1).each(() => { seen += 1; }), (error) => {
    assert.equal(error.code, 'QEED_QUERY');
    assert.equal(error.details.reason, 'deadline');
    assert.equal(error.details.deadlineMs, 1);
    return true;
  });
  assert.ok(seen < 30_000, 'the scan stopped before reading everything');
  db.close();
});

test('a query inside its deadline returns everything', () => {
  const db = new Qeed(':memory:');
  fill(db, 500);
  assert.equal(db.query().deadline(60_000).limit(500).get().length, 500);
  db.close();
});

test('no deadline means no deadline error', () => {
  const db = new Qeed(':memory:');
  fill(db, 500);
  assert.equal(db.query().limit(500).get().length, 500);
  assert.equal(db.query().get().length, 100);
  db.close();
});

test('a deadline applies to a materialised read too', () => {
  const db = new Qeed(':memory:');
  fill(db);
  assert.throws(() => db.query().deadline(1).limit(10_000).get(), /deadline/);
  db.close();
});

test('the deadline is validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.query().deadline(0), /deadline/);
  assert.throws(() => db.query().deadline('soon'), /deadline/);
  db.close();
});

test('the deadline does not survive to a second builder', () => {
  const db = new Qeed(':memory:');
  fill(db, 300);
  db.query().deadline(60_000);
  assert.equal(db.query().limit(300).get().length, 300);
  db.close();
});
