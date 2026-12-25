'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('the plan names its verdict, the indexes it used and what is wrong with it', () => {
  const db = new Qeed(':memory:');
  db.createMetaIndex('group');
  for (let index = 0; index < 200; index += 1) db.set(`k:${index}`, { n: index }, { meta: { group: index % 5 } });
  db.analyze();
  const indexed = db.query().whereMeta('group', 2).plan();
  assert.equal(indexed.verdict, 'index');
  assert.ok(indexed.indexes.includes('idx_qeed_meta_group'));
  assert.deepEqual(indexed.warnings, []);
  db.close();
});

test('a plan that reads the whole namespace says so', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 200; index += 1) db.set(`k:${index}`, { n: index });
  db.analyze();
  const plan = db.query().where('n', 'gte', 5).plan();
  const codes = plan.warnings.map((warning) => warning.code);
  assert.ok(codes.includes('whole-namespace'), codes.join(','));
  const warning = plan.warnings.find((entry) => entry.code === 'whole-namespace');
  assert.match(warning.message, /every live row in the namespace/);
  db.close();
});

test('a plan that sorts through a temporary b-tree says so', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 20; index += 1) db.set(`k:${index}`, { n: index });
  db.analyze();
  const plan = db.query().sort('n', 'desc').plan();
  assert.equal(plan.verdict, 'temp-btree');
  assert.ok(plan.warnings.some((warning) => warning.code === 'temp-btree'));
  db.close();
});

test('a prefix read is planned as an index range and has nothing to warn about', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 200; index += 1) db.set(`job:${index}`, 1);
  for (let index = 0; index < 200; index += 1) db.set(`user:${index}`, 1);
  db.analyze();
  const plan = db.query().prefix('job:').plan();
  assert.equal(plan.verdict, 'index');
  assert.deepEqual(plan.warnings, []);
  db.close();
});

test('a plan on a file without statistics says the estimate is missing', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const plan = db.query().plan();
  assert.equal(plan.estimate, null);
  assert.ok(plan.warnings.some((warning) => warning.code === 'no-estimate'));
  db.close();
});

test('every warning carries a code and a sentence', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 });
  for (const warning of db.query().sort('n').plan().warnings) {
    assert.equal(typeof warning.code, 'string');
    assert.ok(warning.code.length > 0);
    assert.equal(typeof warning.message, 'string');
    assert.ok(warning.message.length > 10);
  }
  db.close();
});
