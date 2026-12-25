'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded(options = {}) {
  const db = new Qeed(':memory:', options);
  for (let index = 0; index < 10; index += 1) db.set(`key${index}`, { team: index % 2, score: index });
  return db;
}

test('the query hook sees every builder query with its sql, params and row count', () => {
  const seen = [];
  const db = seeded({ onQuery: (entry) => seen.push(entry) });
  db.query().where('team', 'eq', 1).get();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, 'all');
  assert.match(seen[0].sql, /^SELECT namespace, key, value/);
  assert.deepEqual(seen[0].params.slice(0, 1), ['default']);
  assert.equal(seen[0].rows, 5);
  assert.equal(seen[0].namespace, 'default');
  assert.equal(typeof seen[0].durationMs, 'number');
  db.close();
});

test('count and sample are reported too, each with its own kind', () => {
  const seen = [];
  const db = seeded({ onQuery: (entry) => seen.push(entry) });
  db.query().count();
  db.query().sample(3);
  db.query().first();
  assert.deepEqual(seen.map((entry) => entry.kind), ['count', 'sample', 'all']);
  assert.deepEqual(seen.map((entry) => entry.rows), [10, 3, 1]);
  db.close();
});

test('key reads and writes are not queries, so the hook does not see them', () => {
  const seen = [];
  const db = seeded({ onQuery: (entry) => seen.push(entry) });
  db.get('key0');
  db.set('key0', { team: 0 });
  db.delete('key0');
  db.mget(['key1', 'key2']);
  assert.deepEqual(seen, []);
  db.close();
});

test('the hook sees the namespace and the values that were actually bound', () => {
  const seen = [];
  const db = seeded({ onQuery: (entry) => seen.push(entry) });
  db.query().where('team', 'eq', 1).limit(2).get();
  assert.equal(seen[0].params[0], 'default');
  assert.ok(seen[0].params.includes(1));
  assert.ok(seen[0].params.includes(2));
  db.query().namespaces(['other']).get();
  assert.equal(seen[1].namespace, 'default');
  assert.deepEqual(seen[1].namespaces, ['other']);
  assert.deepEqual(seen[1].params.slice(0, 1), ['other']);
  db.close();
});

test('a hook that throws does not break the query', () => {
  const db = seeded({ onQuery: () => { throw new Error('boom'); } });
  const rows = db.query().where('team', 'eq', 0).get();
  assert.equal(rows.length, 5);
  assert.equal(db.query().count(), 10);
  db.close();
});

test('a hook that throws is reported on the event bus and counted', () => {
  const failures = [];
  const db = seeded({ onQuery: () => { throw new Error('boom'); } });
  db.on('hookError', (event) => failures.push(event));
  db.query().get();
  assert.deepEqual(failures, [{ hook: 'onQuery', message: 'boom' }]);
  assert.equal(db.metrics.snapshot().counters['error.QEED_HOOK'], 1);
  db.close();
});

test('the query counter rises for every query whether a hook is set or not', () => {
  const db = seeded();
  db.query().get();
  db.query().count();
  assert.equal(db.metrics.snapshot().counters.query, 2);
  db.close();
});

test('onQuery must be a function when it is given', () => {
  assert.throws(() => new Qeed(':memory:', { onQuery: 5 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => new Qeed(':memory:', { onQuery: 'log' }), (error) => error.code === 'QEED_VALIDATION');
});

test('the hook runs inside a transaction without disturbing it', () => {
  const seen = [];
  const db = seeded({ onQuery: (entry) => seen.push(entry) });
  db.transaction(() => {
    db.set('inside', { team: 9 });
    assert.equal(db.query().where('team', 'eq', 9).count(), 1);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].rows, 1);
  assert.equal(db.query().where('team', 'eq', 9).count(), 1);
  db.close();
});
