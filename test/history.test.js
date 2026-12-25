'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('history lists replaced values newest first', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 1);
  db.set('k', 2);
  db.set('k', 3);
  const versions = db.history('k');
  assert.equal(versions.length, 2);
  assert.deepEqual(versions.map((version) => version.value), [2, 1]);
  assert.deepEqual(versions.map((version) => version.seq), [2, 1]);
  db.close();
});

test('revert restores the previous value and records itself', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 'first');
  db.set('k', 'second');
  assert.equal(db.revert('k'), true);
  assert.equal(db.get('k'), 'first');
  assert.equal(db.history('k')[0].op, 'revert');
  db.close();
});

test('revert can pick a specific version', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 'a');
  db.set('k', 'b');
  db.set('k', 'c');
  const oldest = db.history('k').at(-1);
  assert.equal(db.revert('k', { seq: oldest.seq }), true);
  assert.equal(db.get('k'), 'a');
  db.close();
});

test('reverting a key that has no history returns false', () => {
  const db = new Qeed(':memory:', { history: true });
  assert.equal(db.revert('never-written'), false);
  db.close();
});

test('a deleted key can be restored from history', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', { kept: true });
  db.delete('k');
  assert.equal(db.get('k'), undefined);
  assert.equal(db.revert('k'), true);
  assert.deepEqual(db.get('k'), { kept: true });
  db.close();
});

test('history keeps at most historyMaxVersions per key', () => {
  const db = new Qeed(':memory:', { history: true, historyMaxVersions: 3 });
  for (let i = 0; i < 10; i += 1) db.set('k', i);
  assert.equal(db.history('k', { limit: 100 }).length, 3);
  db.close();
});

test('history is off unless it is asked for', () => {
  const db = new Qeed(':memory:');
  db.set('k', 1);
  db.set('k', 2);
  assert.throws(() => db.history('k'), (error) => error.code === 'QEED_UNSUPPORTED');
  assert.throws(() => db.at(Date.now()), (error) => error.code === 'QEED_UNSUPPORTED');
  db.close();
});

test('at reads the namespace as it stood earlier', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('a', 1);
  db.set('b', 2);
  const first = Date.now();
  const until = Date.now() + 5;
  while (Date.now() < until) {  }
  db.set('a', 10);
  db.delete('b');
  db.set('c', 3);
  const then = db.at(first + 2);
  assert.deepEqual(then, { a: 1, b: 2 });
  const now = db.at(Date.now());
  assert.deepEqual(now, { a: 10, c: 3 });
  db.close();
});

test('history survives a reopen and keeps its order', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-hist-'));
  const file = path.join(dir, 'h.sqlite');
  const first = new Qeed(file, { history: true, autoSweep: false });
  first.set('k', 1);
  first.set('k', 2);
  first.close();
  const second = new Qeed(file, { history: true, autoSweep: false });
  assert.deepEqual(second.history('k').map((version) => version.value), [1]);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('history validates its arguments', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 1);
  db.set('k', 2);
  assert.throws(() => db.history('k', { limit: 0 }), /limit/);
  assert.throws(() => db.history('k', { limit: 5000 }), /limit/);
  assert.throws(() => db.at('now'), /timestamp/);
  db.close();
});
