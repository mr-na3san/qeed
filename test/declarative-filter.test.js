const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

const seed = (db) => {
  db.mset({
    'u:1': { role: 'admin', age: 30, city: 'Cairo' },
    'u:2': { role: 'admin', age: 15 },
    'u:3': { role: 'user', age: 40, city: 'Giza' },
    'u:4': { role: 'user' }
  });
};

test('a filter reads like the object it describes', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.deepEqual(db.query().filter({ role: 'admin', age: { gte: 18 } }).get().map((row) => row.key), ['u:1']);
  assert.deepEqual(db.query().filter({ role: ['admin', 'root'] }).get().map((row) => row.key), ['u:1', 'u:2']);
  assert.deepEqual(db.query().filter({ city: null }).get().map((row) => row.key), ['u:2', 'u:4']);
  db.close();
});

test('every operator a filter accepts compiles and selects the right rows', () => {
  const db = new Qeed(':memory:');
  seed(db);
  const keys = (spec) => db.query().filter(spec).get().map((row) => row.key);
  assert.deepEqual(keys({ age: { eq: 30 } }), ['u:1']);
  assert.deepEqual(keys({ age: { ne: 30 } }), ['u:2', 'u:3', 'u:4'], 'ne keeps the rows that have no age at all');
  assert.deepEqual(keys({ age: { gt: 30 } }), ['u:3']);
  assert.deepEqual(keys({ age: { lte: 30 } }), ['u:1', 'u:2']);
  assert.deepEqual(keys({ age: { between: [15, 30] } }), ['u:1', 'u:2']);
  assert.deepEqual(keys({ city: { like: 'C%' } }), ['u:1']);
  assert.deepEqual(keys({ age: { isNull: true } }), ['u:4']);
  db.close();
});

test('$or and $and compose, and a nested group keeps its own scope', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.deepEqual(db.query().filter({ $or: [{ age: { lt: 18 } }, { city: 'Giza' }] }).get().map((row) => row.key), ['u:2', 'u:3']);
  assert.deepEqual(db.query().filter({ $and: [{ role: 'admin' }, { age: { gt: 20 } }] }).get().map((row) => row.key), ['u:1']);
  assert.deepEqual(db.query().filter({ role: 'user', $or: [{ age: { gte: 40 } }, { city: null }] }).get().map((row) => row.key), ['u:3', 'u:4'], 'the fields before $or are ANDed with the group');
  db.close();
});

test('orFilter adds an alternative to what is already there', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.deepEqual(db.query().filter({ role: 'admin' }).orFilter({ age: { gte: 40 } }).get().map((row) => row.key), ['u:1', 'u:2', 'u:3']);
  db.close();
});

test('find is the same thing with a sort, a limit and an offset', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.deepEqual(db.find({ role: 'admin' }, { sort: { age: 'desc' }, limit: 1 }).map((row) => row.key), ['u:1']);
  assert.deepEqual(db.find({ role: 'admin' }, { sort: { age: 'asc' }, limit: 1, offset: 1 }).map((row) => row.key), ['u:1']);
  assert.equal(db.find().length, 4);
  assert.equal(db.find({}).length, 4);
  assert.deepEqual(db.find({ age: { gte: 18 } }, { namespace: 'default' }).map((row) => row.key), ['u:1', 'u:3']);
  db.close();
});

test('a filter that cannot mean anything is refused with a query error', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.throws(() => db.query().filter({}), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().filter(null), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().filter([1, 2]), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().filter({ age: { sortOf: 1 } }), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().filter({ $or: [] }), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().filter({ $or: [{ $and: [{ a: 1 }] }] }), (error) => error.code === 'QEED_QUERY');
  db.close();
});

test('a filter cannot become SQL: a field name is still validated', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.throws(() => db.query().filter({ 'age) OR 1=1 --': 1 }), (error) => error.code === 'QEED_QUERY' || error.code === 'QEED_VALIDATION');
  db.close();
});
