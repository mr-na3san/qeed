'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const entries = (from, count) => {
  const list = [];
  for (let index = 0; index < count; index += 1) list.push([`row:${from + index}`, { index: from + index, text: `value ${from + index}` }]);
  return list;
};

const slowWrite = (db, from = 0, count = 2000) => db.mset(entries(from, count));

test('a slow operation is recorded under the method the caller used', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  slowWrite(db);
  const ops = db.slowOps();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].op, 'mset');
  assert.ok(ops[0].durationMs >= 1);
  assert.ok(Number.isFinite(ops[0].at));
  db.close();
});

test('nothing is recorded unless slowOpMs is set', () => {
  const db = new Qeed(':memory:');
  slowWrite(db);
  db.get('row:0');
  assert.deepEqual(db.slowOps(), []);
  assert.equal(db.clearSlowOps(), 0);
  db.close();
});

test('a high threshold records nothing', () => {
  const db = new Qeed(':memory:', { slowOpMs: 60_000 });
  slowWrite(db);
  assert.deepEqual(db.slowOps(), []);
  db.close();
});

test('a nested write is recorded once, under the outer call', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  db.bulkLoad(entries(0, 2000));
  assert.deepEqual(db.slowOps().map((record) => record.op), ['bulkLoad']);
  db.close();
});

test('a fast read is not recorded', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  db.set('small', 'value');
  db.clearSlowOps();
  db.get('small');
  db.getRaw('small');
  db.has('small');
  assert.deepEqual(db.slowOps(), []);
  db.close();
});

test('a slow scan is recorded, so the log is not only writes', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  slowWrite(db, 0, 4000);
  db.clearSlowOps();
  const entries = db.entries();
  assert.equal(entries.length, 4000);
  assert.deepEqual(db.slowOps().map((record) => record.op), ['entries']);
  db.close();
});

test('clearing returns how many records went and leaves the log empty', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  slowWrite(db, 0);
  slowWrite(db, 2000);
  assert.equal(db.clearSlowOps(), 2);
  assert.deepEqual(db.slowOps(), []);
  db.close();
});

test('the log keeps the newest hundred records', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  for (let i = 0; i < 130; i += 1) slowWrite(db, i * 300, 300);
  assert.equal(db.slowOps().length, 100);
  assert.equal(db.metrics.snapshot().counters.slowOp, 130);
  db.close();
});

test('a slow operation emits an event and counts in the metrics', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  const seen = [];
  db.events.on('slowOp', (record) => seen.push(record));
  slowWrite(db);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].op, 'mset');
  assert.equal(db.metrics.snapshot().counters.slowOp, 1);
  db.close();
});

test('the recorded copy cannot be used to change the log', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  slowWrite(db);
  const first = db.slowOps();
  first[0].op = 'tampered';
  first.push({ op: 'invented' });
  assert.deepEqual(db.slowOps().map((record) => record.op), ['mset']);
  db.close();
});

test('recording never breaks the operation that was timed, including close', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  db.set('blob', 'x'.repeat(1_000_000));
  assert.equal(db.close(), true);
});

test('the log needs an open handle', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  db.close();
  assert.throws(() => db.slowOps(), /closed/i);
  assert.throws(() => db.clearSlowOps(), /closed/i);
});

test('the option is validated', () => {
  assert.throws(() => new Qeed(':memory:', { slowOpMs: -1 }), /slowOpMs/);
  assert.throws(() => new Qeed(':memory:', { slowOpMs: 'soon' }), /slowOpMs/);
  assert.throws(() => new Qeed(':memory:', { slowOpMs: 1.5 }), /slowOpMs/);
});
