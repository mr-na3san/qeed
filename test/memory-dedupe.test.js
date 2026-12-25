'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a near duplicate is merged into the memory it matches', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { dedupe: 0.95 });
  const first = memory.remember('the deploy key rotates every friday', { importance: 0.2, meta: { topic: 'ops' } });
  const second = memory.remember('The deploy key rotates every Friday!', { importance: 0.9, meta: { seen: 1 } });
  assert.equal(second.merged, true);
  assert.equal(second.id, first.id);
  assert.equal(memory.stats().items, 1);
  const record = memory.get(first.id);
  assert.equal(record.importance, 0.9, 'the higher importance wins');
  assert.deepEqual(record.meta, { topic: 'ops', seen: 1 });
  db.close();
});

test('without a dedupe threshold nothing is merged', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  memory.remember('the deploy key rotates every friday');
  const second = memory.remember('The deploy key rotates every Friday!');
  assert.equal(second.merged, false);
  assert.equal(memory.stats().items, 2);
  assert.equal(memory.stats().dedupe, null);
  db.close();
});

test('a memory that is only loosely similar is kept apart', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { dedupe: 0.99 });
  memory.remember('the deploy key rotates every friday');
  const second = memory.remember('the office wifi password is on the fridge');
  assert.equal(second.merged, false);
  assert.equal(memory.stats().items, 2);
  db.close();
});

test('remembering the same text twice keeps one record', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { dedupe: 0.9 });
  const first = memory.remember('the deploy key rotates every friday');
  const second = memory.remember('the deploy key rotates every friday');
  assert.equal(second.id, first.id);
  assert.equal(memory.stats().items, 1);
  db.close();
});

test('the merged record keeps its original creation time', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { dedupe: 0.95 });
  const first = memory.remember('the deploy key rotates every friday', { importance: 0.3 });
  const created = memory.get(first.id).createdAt;
  const until = Date.now() + 5;
  while (Date.now() < until) {}
  memory.remember('The deploy key rotates every Friday.', { importance: 0.8 });
  assert.equal(memory.get(first.id).createdAt, created);
  assert.ok(memory.get(first.id).updatedAt >= created);
  db.close();
});

test('a bad dedupe threshold is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.memory('notes', { dedupe: 0 }), /dedupe must be a similarity threshold/);
  assert.throws(() => db.memory('notes', { dedupe: 1.5 }), /dedupe must be a similarity threshold/);
  assert.throws(() => db.memory('notes', { dedupe: 'high' }), /dedupe must be a similarity threshold/);
  db.close();
});
