'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const collect = () => {
  const seen = [];
  return { seen, hook: (span) => seen.push(span) };
};

test('a public call reports one span with its name, start and duration', () => {
  const { seen, hook } = collect();
  const db = new Qeed(':memory:', { onSpan: hook });
  db.set('a', 1);
  db.get('a');
  assert.deepEqual(seen.map((span) => span.name), ['qeed.set', 'qeed.get']);
  assert.deepEqual(seen.map((span) => span.op), ['set', 'get']);
  for (const span of seen) {
    assert.ok(Number.isFinite(span.startedAt));
    assert.ok(span.durationMs >= 0);
    assert.equal(span.endedAt, span.startedAt + span.durationMs);
    assert.equal(span.error, null);
  }
  db.close();
});

test('a failing operation reports the span with its error code and still throws', () => {
  const { seen, hook } = collect();
  const db = new Qeed(':memory:', { onSpan: hook });
  assert.throws(() => db.set('', 1), /Key must not be empty/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].name, 'qeed.set');
  assert.equal(seen[0].error.code, 'QEED_INVALID_KEY');
  assert.match(seen[0].error.message, /Key must not be empty/);
  db.close();
});

test('a nested call reports once, under the outer method', () => {
  const { seen, hook } = collect();
  const db = new Qeed(':memory:', { onSpan: hook });
  db.mset({ a: 1, b: 2 });
  assert.deepEqual(seen.map((span) => span.name), ['qeed.mset']);
  db.close();
});

test('a hook that throws does not fail the operation, and is counted', () => {
  const db = new Qeed(':memory:', { onSpan: () => { throw new Error('tracer down'); } });
  const hookErrors = [];
  db.events.on('hookError', (payload) => hookErrors.push(payload));
  assert.equal(db.set('a', 1).key, 'a');
  assert.equal(db.metrics.snapshot().counters['error.QEED_HOOK'], 1);
  assert.equal(hookErrors.length, 1);
  assert.equal(hookErrors[0].hook, 'onSpan');
  db.close();
});

test('nothing is reported when there is no hook', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.equal(db.metrics.snapshot().counters['error.QEED_HOOK'], undefined);
  db.close();
});

test('spans and the slow operation log can both be on', () => {
  const { seen, hook } = collect();
  const db = new Qeed(':memory:', { onSpan: hook, slowOpMs: 1 });
  const entries = [];
  for (let index = 0; index < 2000; index += 1) entries.push([`row:${index}`, { index }]);
  db.mset(entries);
  assert.deepEqual(seen.map((span) => span.op), ['mset']);
  assert.deepEqual(db.slowOps().map((record) => record.op), ['mset']);
  db.close();
});

test('a close reports a span and does not throw', () => {
  const { seen, hook } = collect();
  const db = new Qeed(':memory:', { onSpan: hook });
  assert.equal(db.close(), true);
  assert.ok(seen.some((span) => span.name === 'qeed.close'));
});

test('the hook is validated', () => {
  assert.throws(() => new Qeed(':memory:', { onSpan: 'tracer' }), /onSpan/);
});
