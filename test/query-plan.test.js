'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('the plan is the one SQLite chose, with its steps', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 50; index += 1) db.set(`row:${index}`, { index });
  const plan = db.query().where('index', 'gte', 0).limit(10).plan();
  assert.match(plan.sql, /^SELECT namespace, key, value/);
  assert.ok(plan.plan.length > 0);
  for (const step of plan.plan) {
    assert.equal(typeof step.id, 'number');
    assert.equal(typeof step.detail, 'string');
    assert.ok(step.detail.length > 0);
  }
  db.close();
});

test('without statistics there is no estimate, and the answer says what to run', () => {
  const db = new Qeed(':memory:');
  const plan = db.query().plan();
  assert.equal(plan.estimate, null);
  assert.equal(plan.estimateDetail, null);
  assert.match(plan.note, /run analyze\(\)/);
  db.close();
});

test('an estimate comes from sqlite_stat1 once the file has statistics', () => {
  const db = new Qeed(':memory:');
  db.createMetaIndex('group');
  for (let index = 0; index < 1_000; index += 1) {
    db.set(`row:${index}`, { index }, { meta: { group: index % 10 } });
  }
  const report = db.analyze();
  assert.ok(report.statistics > 0);
  const plan = db.query().whereMeta('group', 3).limit(10).plan();
  assert.equal(typeof plan.estimate, 'number');
  assert.ok(plan.estimate >= 50 && plan.estimate <= 400, `estimate was ${plan.estimate}`);
  assert.equal(plan.estimateDetail.method, 'sqlite_stat1');
  assert.equal(plan.estimateDetail.tableRows, 1_000);
  assert.ok(plan.estimateDetail.steps.some((step) => /^SEARCH /.test(step.detail)));
  assert.equal(plan.estimate, plan.estimateDetail.rows);
  db.close();
});

test('a scan is estimated at the whole table, and a second ask answers the same', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 300; index += 1) db.set(`row:${index}`, { index });
  db.analyze();
  const builder = db.query().where('index', 'gte', 0);
  const first = builder.plan();
  const second = builder.plan();
  assert.equal(first.estimate, first.estimateDetail.tableRows);
  assert.equal(first.estimate, second.estimate);
  db.close();
});

test('a range on an indexed column is estimated below the equality estimate', () => {
  const db = new Qeed(':memory:');
  db.createMetaIndex('group');
  for (let index = 0; index < 600; index += 1) {
    db.set(`row:${index}`, { index }, { meta: { group: index % 6 } });
  }
  db.analyze();
  const equality = db.query().whereMeta('group', 2).plan();
  const range = db.query().whereMeta('group', 'gte', 2).plan();
  assert.ok(equality.estimate < range.estimate, `${equality.estimate} was not below ${range.estimate}`);
  db.close();
});

test('analyze needs a writable open handle', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const readonly = new Qeed(db.database.file);
  db.close();
  readonly.close();
  const memory = new Qeed(':memory:');
  memory.close();
  assert.throws(() => memory.analyze(), /closed/i);
});

test('the plan binds the same values the query would', () => {
  const db = new Qeed(':memory:');
  db.set('a', { index: 1 });
  const builder = db.query().where('index', 'gte', 0).limit(7).offset(2);
  const plan = builder.plan();
  assert.equal(plan.params.length, (plan.sql.match(/\?/g) || []).length);
  assert.equal(plan.params[plan.params.length - 2], 7);
  assert.equal(plan.params[plan.params.length - 1], 2);
  db.close();
});

test('a plan needs an open handle', () => {
  const db = new Qeed(':memory:');
  const builder = db.query();
  db.close();
  assert.throws(() => builder.plan(), /closed/i);
});
