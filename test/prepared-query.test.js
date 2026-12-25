'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

function seeded() {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 60; index += 1) db.set(`key${String(index).padStart(3, '0')}`, { team: index % 3, score: index });
  return db;
}

test('a prepared query runs again with different values', () => {
  const db = seeded();
  const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  assert.equal(byTeam.all({ team: 0 }).length, 20);
  assert.equal(byTeam.all({ team: 1 }).length, 20);
  assert.equal(byTeam.count({ team: 2 }), 20);
  assert.equal(byTeam.first({ team: 1 }).value.score, 1);
  assert.equal(byTeam.get({ team: 2 }).length, 20);
});

test('the compiled statement is reused while the shape stays the same', () => {
  const db = seeded();
  const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  byTeam.all({ team: 0 });
  const compiled = db.preparedStatements();
  assert.equal(compiled, 1);
  for (let index = 0; index < 50; index += 1) byTeam.all({ team: index % 3 });
  assert.equal(db.preparedStatements(), compiled);
});

test('a different shape compiles its own statement', () => {
  const db = seeded();
  const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  const byPrefix = db.prepareQuery((query) => query.prefix('key1'));
  byTeam.all({ team: 0 });
  assert.equal(db.preparedStatements(), 1);
  byPrefix.all();
  assert.equal(db.preparedStatements(), 2);
});

test('a prepared query sees writes made after it was prepared', () => {
  const db = seeded();
  const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  assert.equal(byTeam.count({ team: 0 }), 20);
  db.set('late', { team: 0 });
  assert.equal(byTeam.count({ team: 0 }), 21);
  db.delete('late');
  assert.equal(byTeam.count({ team: 0 }), 20);
});

test('a prepared query keeps the shape it was built with', () => {
  const db = seeded();
  const top = db.prepareQuery((query, params) => query.where('team', 'eq', params.team).sort('score', 'desc').limit(params.take));
  const rows = top.all({ team: 1, take: 3 });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.value.score), [58, 55, 52]);
});

test('values are still validated on every call', () => {
  const db = seeded();
  const broken = db.prepareQuery((query, params) => query.where('team', 'nonsense', params.team));
  assert.throws(() => broken.all({ team: 0 }), (error) => error.code === 'QEED_QUERY');
  const badPath = db.prepareQuery((query, params) => query.where('not a path', 'eq', params.value));
  assert.throws(() => badPath.all({ value: 1 }), (error) => error.code === 'QEED_VALIDATION');
});

test('prepareQuery refuses a builder that is not a query builder', () => {
  const db = seeded();
  assert.throws(() => db.prepareQuery(5), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.prepareQuery(() => 5).all(), (error) => error.code === 'QEED_QUERY');
  assert.throws(() => db.prepareQuery(() => null).count(), (error) => error.code === 'QEED_QUERY');
});

test('the statement cache has a ceiling and keeps working past it', () => {
  const db = seeded();
  for (let index = 0; index < 140; index += 1) {
    db.prepareQuery((query) => query.where('key', 'eq', `key${String(index).padStart(3, '0')}`)).count();
  }
  assert.ok(db.preparedStatements() <= 100);
  const again = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  assert.equal(again.count({ team: 0 }), 20);
});

test('prepared statements are dropped when the database is reopened', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-prepared-'));
  try {
    const db = new Qeed(path.join(dir, 'prepared.db'));
    db.set('a', { team: 0 });
    db.prepareQuery((query, params) => query.where('team', 'eq', params.team)).count({ team: 0 });
    assert.ok(db.preparedStatements() > 0);
    const reopened = Qeed.reopen(db);
    assert.equal(reopened.preparedStatements(), 0);
    reopened.prepareQuery((query, params) => query.where('team', 'eq', params.team)).count({ team: 0 });
    assert.equal(reopened.preparedStatements(), 1);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a prepared query returns nothing for a value that matches nothing', () => {
  const db = seeded();
  const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team));
  assert.deepEqual(byTeam.all({ team: 99 }), []);
  assert.equal(byTeam.first({ team: 99 }), undefined);
  assert.equal(byTeam.count({ team: 99 }), 0);
});
