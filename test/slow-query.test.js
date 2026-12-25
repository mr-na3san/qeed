const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

const fill = (db, count = 20000) => {
  const entries = [];
  for (let index = 0; index < count; index += 1) entries.push([`row:${index}`, { index, text: `value ${index}` }]);
  db.mset(entries);
};

const slowQuery = (db) => db.query().where('index', 'gte', 0).sort('index', 'desc').limit(500).get();

test('no slow query is recorded when the option is off', () => {
  const db = new Qeed(':memory:');
  fill(db);
  slowQuery(db);
  assert.deepEqual(db.slowQueries(), []);
  assert.equal(db.stats().slowQueries, undefined);
  db.close();
});

test('a query past the threshold is recorded with its shape and its namespaces', () => {
  const db = new Qeed(':memory:', { slowQueryMs: 1 });
  fill(db);
  slowQuery(db);
  const slow = db.slowQueries();
  assert.equal(slow.length, 1);
  assert.match(slow[0].sql, /SELECT .* FROM qeed/);
  assert.deepEqual(slow[0].namespaces, ['default']);
  assert.equal(slow[0].kind, 'all');
  assert.ok(slow[0].rows > 0);
  assert.ok(slow[0].durationMs >= 1);
  assert.equal(typeof slow[0].at, 'number');
  db.close();
});

test('a query under the threshold is not recorded', () => {
  const db = new Qeed(':memory:', { slowQueryMs: 60_000 });
  fill(db);
  slowQuery(db);
  assert.deepEqual(db.slowQueries(), []);
  db.close();
});

test('the slow query log is bounded and reports what it dropped', () => {
  const db = new Qeed(':memory:', { slowQueryMs: 1 });
  fill(db, 20000);
  for (let index = 0; index < 130 && db.slowQueries().length < 130; index += 1) slowQuery(db);
  assert.equal(db.slowQueries().length, 100);
  assert.equal(db.clearSlowQueries(), 100);
  assert.deepEqual(db.slowQueries(), []);
  db.close();
});

test('each slow query is emitted as an event', () => {
  const db = new Qeed(':memory:', { slowQueryMs: 1 });
  fill(db);
  const seen = [];
  db.on('slowQuery', (record) => seen.push(record));
  slowQuery(db);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].durationMs, db.slowQueries()[0].durationMs);
  db.close();
});

test('the threshold is validated', () => {
  assert.throws(() => new Qeed(':memory:', { slowQueryMs: -1 }), /slowQueryMs/);
  assert.throws(() => new Qeed(':memory:', { slowQueryMs: 'slow' }), /slowQueryMs/);
});

test('the log survives a query that throws', () => {
  const db = new Qeed(':memory:', { slowQueryMs: 1 });
  fill(db);
  slowQuery(db);
  assert.throws(() => db.query().where('key', 'between', 1).get());
  assert.equal(db.slowQueries().length, 1);
  db.close();
});
