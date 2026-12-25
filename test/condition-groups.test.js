'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded() {
  const db = new Qeed(':memory:');
  const rows = [
    { team: 'a', score: 1, tag: 'x' },
    { team: 'a', score: 2, tag: 'y' },
    { team: 'b', score: 1, tag: 'x' },
    { team: 'b', score: 2, tag: 'z' },
    { team: 'c', score: 3, tag: 'x' }
  ];
  rows.forEach((row, index) => db.set(`key${index}`, row));
  return db;
}

const scores = (rows) => rows.map((row) => `${row.value.team}${row.value.score}`).sort();

test('a condition group is an OR inside an AND', () => {
  const db = seeded();
  const rows = db.query().whereGroup((group) => group.where('team', 'eq', 'a').orWhere('team', 'eq', 'b')).get();
  assert.deepEqual(scores(rows), ['a1', 'a2', 'b1', 'b2']);
  db.close();
});

test('two groups are ANDed together', () => {
  const db = seeded();
  const rows = db.query()
    .whereGroup((group) => group.where('team', 'eq', 'a').orWhere('team', 'eq', 'b'))
    .whereGroup((group) => group.where('score', 'eq', 1).orWhere('tag', 'eq', 'y'))
    .get();
  assert.deepEqual(scores(rows), ['a1', 'a2', 'b1']);
  db.close();
});

test('groups nest, so (a AND (b OR c)) works', () => {
  const db = seeded();
  const rows = db.query()
    .whereGroup((group) => group
      .where('team', 'eq', 'a')
      .whereGroup((inner) => inner.where('score', 'eq', 1).orWhere('tag', 'eq', 'y')))
    .get();
  assert.deepEqual(scores(rows), ['a1', 'a2']);
  db.close();
});

test('nesting goes deeper than two levels', () => {
  const db = seeded();
  const rows = db.query()
    .whereGroup((one) => one
      .whereGroup((two) => two
        .whereGroup((three) => three.where('team', 'eq', 'c').orWhere('score', 'eq', 9))
        .orWhere('tag', 'eq', 'nope')))
    .get();
  assert.deepEqual(scores(rows), ['c3']);
  db.close();
});

test('orWhereGroup adds a group to the OR side', () => {
  const db = seeded();
  const rows = db.query().where('team', 'eq', 'c').orWhereGroup((group) => group.where('tag', 'eq', 'y')).get();
  assert.deepEqual(scores(rows), ['a2', 'c3']);
  db.close();
});

test('a group takes every operator the builder takes', () => {
  const db = seeded();
  const rows = db.query().whereGroup((group) => group
    .where('score', 'between', [1, 2])
    .orWhere('team', 'in', ['c'])
    .orWhere('tag', 'isNull')).get();
  assert.deepEqual(scores(rows), ['a1', 'a2', 'b1', 'b2', 'c3']);
  db.close();
});

test('whereMeta works inside a group', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 }, { meta: { kind: 'odd' } });
  db.set('b', { n: 2 }, { meta: { kind: 'even' } });
  db.set('c', { n: 3 }, { meta: { kind: 'odd' } });
  const rows = db.query().whereGroup((group) => group.whereMeta('kind', 'eq', 'odd').orWhere('key', 'eq', 'b')).get();
  assert.deepEqual(rows.map((row) => row.key), ['a', 'b', 'c']);
  db.close();
});

test('a group with no conditions is refused', () => {
  const db = seeded();
  assert.throws(() => db.query().whereGroup(() => {}), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().whereGroup(5), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.query().whereGroup((group) => group.whereGroup(() => {})), (error) => error.code === 'QEED_QUERY');
  db.close();
});

test('group values are bound, never concatenated into the sql', () => {
  const db = seeded();
  const hostile = "a' OR 1=1 --";
  const { sql, params } = db.query().whereGroup((group) => group.where('team', 'eq', hostile)).toSQL();
  assert.ok(!sql.includes('1=1'));
  assert.ok(params.includes(hostile));
  assert.equal(db.query().whereGroup((group) => group.where('team', 'eq', hostile)).count(), 0);
  db.close();
});

test('groups combine with prefix, count and limit', () => {
  const db = seeded();
  const grouped = () => db.query().whereGroup((group) => group.where('tag', 'eq', 'x').orWhere('team', 'eq', 'c'));
  assert.equal(grouped().count(), 3);
  assert.equal(grouped().limit(2).get().length, 2);
  assert.equal(db.query().prefix('key1').whereGroup((group) => group.where('team', 'eq', 'a').orWhere('team', 'eq', 'b')).count(), 1);
  db.close();
});

test('where and orWhere keep the behaviour they had before groups existed', () => {
  const db = seeded();
  const rows = db.query().where('team', 'eq', 'a').orWhere('team', 'eq', 'b').get();
  assert.deepEqual(scores(rows), ['a1', 'a2', 'b1', 'b2']);
  assert.equal(db.query().where('team', 'eq', 'a').where('score', 'eq', 2).count(), 1);
  db.close();
});

test('a group renders inside parentheses in the sql', () => {
  const db = seeded();
  const { sql } = db.query().whereGroup((group) => group.where('team', 'eq', 'a').orWhere('team', 'eq', 'b')).toSQL();
  assert.ok(sql.includes('AND (((CASE WHEN qeed.type'), 'the group is not parenthesised as its own term');
  assert.ok(sql.includes("END) = ?) OR ((CASE WHEN qeed.type"), 'the two sides of the OR are not separate terms');
  assert.equal((sql.match(/\(/g) || []).length, (sql.match(/\)/g) || []).length);
  db.close();
});
