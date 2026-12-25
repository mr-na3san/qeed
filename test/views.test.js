'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const openJobs = (value) => value !== null && typeof value === 'object' && value.status === 'open';

test('a view follows writes, updates and deletes', () => {
  const db = new Qeed(':memory:');
  const view = db.view('open', openJobs);
  db.set('a', { status: 'open' });
  db.set('b', { status: 'closed' });
  assert.deepEqual(view.keys(), ['a']);
  db.set('b', { status: 'open' });
  assert.deepEqual(view.keys(), ['a', 'b']);
  db.set('a', { status: 'closed' });
  assert.deepEqual(view.keys(), ['b']);
  db.delete('b');
  assert.equal(view.size, 0);
  db.close();
});

test('a view holds the values and answers one key at a time', () => {
  const db = new Qeed(':memory:');
  const view = db.view('open', openJobs);
  db.set('a', { status: 'open', n: 1 });
  assert.deepEqual(view.get('a'), { status: 'open', n: 1 });
  assert.equal(view.has('a'), true);
  assert.equal(view.has('missing'), false);
  assert.deepEqual(view.entries(), [['a', { status: 'open', n: 1 }]]);
  assert.deepEqual(view.values(), [{ status: 'open', n: 1 }]);
  db.close();
});

test('every write path feeds the view, not only set', () => {
  const db = new Qeed(':memory:');
  const view = db.view('counted', (value) => typeof value === 'number' && value >= 2);
  db.mset([['a', 1], ['b', 2], ['c', 3]]);
  assert.deepEqual(view.keys(), ['b', 'c']);
  db.inc('a', 5);
  assert.deepEqual(view.keys(), ['a', 'b', 'c']);
  db.push('list', [1]);
  assert.deepEqual(view.keys(), ['a', 'b', 'c']);
  db.close();
});

test('a view only sees its own namespace', () => {
  const db = new Qeed(':memory:');
  const other = db.view('other', () => true, { namespace: 'other' });
  const plain = db.view('plain', () => true);
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  assert.deepEqual(plain.keys(), ['a']);
  assert.deepEqual(other.keys(), ['b']);
  db.close();
});

test('a clear and an expiry remove what they removed', async () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  const view = db.view('all', () => true);
  db.set('a', 1);
  db.set('b', 2, { ttl: 10 });
  assert.deepEqual(view.keys(), ['a', 'b']);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(db.get('b'), undefined);
  assert.deepEqual(view.keys(), ['a']);
  db.clear();
  assert.equal(view.size, 0);
  db.close();
});

test('refresh rebuilds after a write this handle did not make', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-view-'));
  const file = path.join(dir, 'db.sqlite');
  const one = new Qeed(file, { cacheConsistency: 'file' });
  const two = new Qeed(file);
  const view = one.view('all', () => true);
  two.set('from-two', 1);
  assert.equal(view.size, 0);
  const snapshot = view.refresh();
  assert.equal(view.size, 1);
  assert.deepEqual(view.keys(), ['from-two']);
  assert.equal(snapshot.size, 1);
  one.close();
  two.close();
});

test('a predicate that throws counts as no match', () => {
  const db = new Qeed(':memory:');
  const view = db.view('strict', (value) => {
    if (value === 'boom') throw new Error('nope');
    return value === 'keep';
  });
  db.set('a', 'keep');
  db.set('b', 'boom');
  assert.deepEqual(view.keys(), ['a']);
  db.close();
});

test('a view is named, listed, dropped and closed', () => {
  const db = new Qeed(':memory:');
  const view = db.view('mine', () => true);
  assert.throws(() => db.view('mine', () => true), /already exists/);
  assert.throws(() => db.view('bad', 'not a function'), /predicate/);
  assert.throws(() => db.view('', () => true), /needs a name/);
  assert.deepEqual(db.views().map((entry) => entry.name), ['mine']);
  assert.equal(db.dropView('mine'), true);
  assert.deepEqual(db.views(), []);
  assert.equal(view.closed, true);
  db.set('a', 1);
  assert.equal(view.size, 0);
  db.close();
});

test('closing the handle closes its views', () => {
  const db = new Qeed(':memory:');
  const view = db.view('all', () => true);
  db.set('a', 1);
  db.close();
  assert.equal(view.closed, true);
  assert.equal(view.size, 0);
});
