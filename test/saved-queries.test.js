'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-saved-'));

test('a saved query runs as it was written', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 });
  db.set('b', { n: 5 });
  db.set('c', { n: 9 });
  db.saveQuery('over', { filter: { n: { gte: 5 } }, sort: { field: 'n', direction: 'desc' }, limit: 5 });
  assert.deepEqual(db.runSavedQuery('over').map((row) => row.key), ['c', 'b']);
  db.close();
});

test('a saved query survives a reopen, because it lives in the file', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.set('a', { n: 1 });
    first.saveQuery('all', { filter: { n: 1 } });
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.runSavedQuery('all').map((row) => row.key), ['a']);
    assert.equal(second.savedQuery('all').spec.filter.n, 1);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the list is sorted by name and carries the spec', () => {
  const db = new Qeed(':memory:');
  db.saveQuery('zebra', { limit: 1 });
  db.saveQuery('alpha', { limit: 2 });
  assert.deepEqual(db.savedQueries().map((entry) => entry.name), ['alpha', 'zebra']);
  assert.equal(db.savedQueries()[0].spec.limit, 2);
  db.close();
});

test('deleting reports whether there was something to delete', () => {
  const db = new Qeed(':memory:');
  db.saveQuery('gone', { limit: 1 });
  assert.equal(db.deleteQuery('gone'), true);
  assert.equal(db.deleteQuery('gone'), false);
  assert.equal(db.savedQuery('gone'), null);
  db.close();
});

test('running a query that was never saved is refused with a reason', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.runSavedQuery('missing'), (error) => {
    assert.equal(error.code, 'QEED_QUERY');
    assert.equal(error.details.reason, 'unknown-query');
    return true;
  });
  db.close();
});

test('a spec the library cannot replay is refused at save time', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.saveQuery('bad', { where: 'n > 1' }), /cannot hold "where"/);
  assert.throws(() => db.saveQuery('bad', 'n > 1'), /object spec/);
  db.close();
});

test('a name has to be a name', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.saveQuery('', { limit: 1 }), /Query name/);
  assert.throws(() => db.saveQuery('has space', { limit: 1 }), /Query name/);
  db.close();
});

test('saved queries are visible to a read-only handle but cannot be written there', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', { n: 1 });
    writer.saveQuery('all', { filter: { n: 1 } });
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.equal(reader.savedQueries().length, 1);
    assert.equal(reader.runSavedQuery('all').length, 1);
    assert.throws(() => reader.saveQuery('other', { limit: 1 }), /read-only/i);
    assert.throws(() => reader.deleteQuery('all'), /read-only/i);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
