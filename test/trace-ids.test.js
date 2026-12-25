'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('spans inside a trace carry its id, and nothing outside does', () => {
  const seen = [];
  const db = new Qeed(':memory:', { onSpan: (span) => seen.push(span) });
  db.set('before', 1);
  db.withTrace('req-1', () => {
    db.set('a', 1);
    db.get('a');
  });
  db.set('after', 2);
  assert.deepEqual(seen.map((span) => `${span.op}:${span.traceId}`), [
    'set:null',
    'set:req-1',
    'get:req-1',
    'set:null'
  ]);
  db.close();
});

test('the slow operation log carries the trace id too', () => {
  const db = new Qeed(':memory:', { slowOpMs: 1 });
  const entries = [];
  for (let index = 0; index < 2000; index += 1) entries.push([`row:${index}`, { index }]);
  db.withTrace('job-7', () => db.mset(entries));
  const slow = db.slowOps();
  assert.equal(slow.length, 1);
  assert.equal(slow[0].traceId, 'job-7');
  db.close();
});

test('the callback sees the handle and its return value comes back', () => {
  const db = new Qeed(':memory:');
  const result = db.withTrace('req-2', (handle) => {
    assert.equal(handle, db);
    assert.equal(handle.traceId(), 'req-2');
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(db.traceId(), null);
  db.close();
});

test('traces nest, and the inner one wins until it ends', () => {
  const db = new Qeed(':memory:');
  const seen = [];
  db.withTrace('outer', () => {
    seen.push(db.traceId());
    db.withTrace('inner', () => seen.push(db.traceId()));
    seen.push(db.traceId());
  });
  assert.deepEqual(seen, ['outer', 'inner', 'outer']);
  assert.equal(db.traceId(), null);
  db.close();
});

test('a callback that throws still pops the trace', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.withTrace('req-3', () => {
    throw new Error('inside');
  }), /inside/);
  assert.equal(db.traceId(), null);
  db.close();
});

test('the trace id is validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.withTrace('', () => {}), /trace id/);
  assert.throws(() => db.withTrace('x'.repeat(129), () => {}), /trace id/);
  assert.throws(() => db.withTrace('ok', 'not a function'), /needs a function/);
  db.close();
});
