'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seed() {
  const db = new Qeed(':memory:');
  const users = [
    { id: 1, name: 'Ada', age: 36, role: 'admin', tags: ['math'] },
    { id: 2, name: 'Grace', age: 45, role: 'admin', tags: [] },
    { id: 3, name: 'Linus', age: 24, role: 'user', tags: ['kernel'] },
    { id: 4, name: 'Barbara', age: 45, role: 'user', tags: [] }
  ];
  for (const user of users) db.set(`user:${user.id}`, user);
  return db;
}

test('where supports equality shorthand', () => {
  const db = seed();
  assert.equal(db.query().where('role', 'admin').count(), 2);
  db.close();
});

test('where supports every comparison operator', () => {
  const db = seed();
  assert.equal(db.query().where('age', 'gt', 36).count(), 2);
  assert.equal(db.query().where('age', 'gte', 36).count(), 3);
  assert.equal(db.query().where('age', 'lt', 36).count(), 1);
  assert.equal(db.query().where('age', 'lte', 36).count(), 2);
  assert.equal(db.query().where('age', 'ne', 45).count(), 2);
  assert.equal(db.query().where('age', '=', 45).count(), 2);
  assert.equal(db.query().where('age', '>=', 45).count(), 2);
  db.close();
});

test('in, between and like filter rows', () => {
  const db = seed();
  assert.equal(db.query().where('age', 'in', [24, 36]).count(), 2);
  assert.equal(db.query().where('age', 'between', [36, 45]).count(), 3);
  assert.equal(db.query().where('name', 'like', 'A%').count(), 1);
  assert.equal(db.query().where('name', 'like', '%a%').count(), 3);
  db.close();
});

test('isNull and notNull work on missing fields', () => {
  const db = seed();
  db.set('user:5', { id: 5, name: 'Ken', age: 81, role: 'user' });
  assert.equal(db.query().where('tags', 'isNull').count(), 1);
  assert.equal(db.query().where('tags', 'notNull').count(), 4);
  db.close();
});

test('orWhere groups disjunctions', () => {
  const db = seed();
  assert.equal(db.query().where('role', 'admin').orWhere('age', 24).count(), 3);
  assert.equal(db.query().where('role', 'admin').where('age', 45).count(), 1);
  db.close();
});

test('prefix filters by key and composes with where', () => {
  const db = seed();
  db.set('team:1', { id: 1, name: 'Team', age: 10, role: 'admin' });
  assert.equal(db.query().prefix('user:').count(), 4);
  assert.equal(db.query().prefix('user:').where('role', 'admin').count(), 2);
  db.close();
});

test('sort orders by field and key', () => {
  const db = seed();
  const ages = db.query().sort('age', 'desc').get().map((row) => row.value.age);
  assert.deepEqual(ages, [45, 45, 36, 24]);
  const keys = db.query().sort('key', 'desc').limit(2).get().map((row) => row.key);
  assert.deepEqual(keys, ['user:4', 'user:3']);
  db.close();
});

test('limit and offset page results', () => {
  const db = seed();
  const rows = db.query().sort('key').limit(2).offset(1).get();
  assert.deepEqual(rows.map((row) => row.key), ['user:2', 'user:3']);
  db.close();
});

test('select projects fields and pluck returns scalars', () => {
  const db = seed();
  const rows = db.query().where('id', 1).select('name', 'age').get();
  assert.deepEqual(rows, [{ key: 'user:1', name: 'Ada', age: 36 }]);
  const names = db.query().sort('key').pluck('name').get();
  assert.deepEqual(names, ['Ada', 'Grace', 'Linus', 'Barbara']);
  db.close();
});

test('first, get, count and exists answer queries', () => {
  const db = seed();
  assert.equal(db.query().where('id', 2).first().value.name, 'Grace');
  assert.equal(db.query().where('id', 99).first(), undefined);
  assert.equal(db.query().where('id', 99).exists(), false);
  assert.equal(db.query().limit(1).count(), 4);
  assert.deepEqual(db.query().where('id', 99).get(), []);
  db.close();
});

test('queries skip expired rows', async () => {
  const db = seed();
  db.set('temp', { age: 36 }, { ttl: 20 });
  assert.equal(db.query().where('age', 36).count(), 2);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(db.query().where('age', 36).count(), 1);
  db.close();
});

test('queries are scoped to one namespace', () => {
  const db = seed();
  db.set('user:1', { id: 1, name: 'Other', age: 1 }, { namespace: 'other' });
  assert.equal(db.query().count(), 4);
  assert.equal(db.query({ namespace: 'other' }).count(), 1);
  db.close();
});

test('buffer rows do not break json queries', () => {
  const db = seed();
  db.set('blob', Buffer.from('binary'));
  assert.equal(db.query().count(), 5);
  assert.equal(db.query().where('age', 'gte', 0).count(), 4);
  db.close();
});

test('rejects unknown operators and invalid fields', () => {
  const db = seed();
  assert.throws(() => db.query().where('age', 'regex', 1), Qeed.QueryError);
  assert.throws(() => db.query().where('age; DROP TABLE qeed', '=', 1), Qeed.ValidationError);
  assert.throws(() => db.query().sort('age', 'sideways'), Qeed.QueryError);
  assert.throws(() => db.query().limit(0), Qeed.ValidationError);
  db.close();
});

test('in and between validate their arguments', () => {
  const db = seed();
  assert.throws(() => db.query().where('age', 'in', []), Qeed.QueryError);
  assert.throws(() => db.query().where('age', 'between', [1]), Qeed.QueryError);
  assert.throws(() => db.query().where('name', 'like', 5), Qeed.QueryError);
  db.close();
});

test('meta written with a value is queryable', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 }, { meta: { source: 'api' } });
  db.set('b', { n: 2 });
  const rows = db.query().sort('key').select('meta').get();
  assert.deepEqual(rows, [{ key: 'a', meta: { source: 'api' } }, { key: 'b', meta: null }]);
  db.close();
});
