'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Qeed = require('..');

function store() {
  return new Qeed(':memory:', { fts: true });
}

test('search finds a value by a word inside it', () => {
  const db = store();
  db.set('note:1', { title: 'Shopping', body: 'milk and honey' });
  db.set('note:2', { title: 'Work', body: 'quarterly report' });
  const hits = db.search('honey');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].key, 'note:1');
  assert.match(hits[0].snippet, /honey/);
  db.close();
});

test('every word must match, in any order', () => {
  const db = store();
  db.set('a', 'the quick brown fox');
  db.set('b', 'the slow brown bear');
  assert.deepEqual(db.search('brown fox').map((hit) => hit.key), ['a']);
  assert.equal(db.search('fox brown').length, 1);
  assert.equal(db.search('brown').length, 2);
  db.close();
});

test('search is limited to one namespace when asked', () => {
  const db = store();
  db.set('k', 'shared word', { namespace: 'one' });
  db.set('k', 'shared word', { namespace: 'two' });
  assert.equal(db.search('shared').length, 2);
  assert.equal(db.search('shared', { namespace: 'two' }).length, 1);
  db.close();
});

test('updating a value replaces its index entry', () => {
  const db = store();
  db.set('k', 'alpha beta');
  db.set('k', 'gamma delta');
  assert.equal(db.search('alpha').length, 0);
  assert.equal(db.search('gamma').length, 1);
  db.close();
});

test('deleting a key removes it from the index', () => {
  const db = store();
  db.set('k', 'ephemeral word');
  db.delete('k');
  assert.equal(db.search('ephemeral').length, 0);
  db.close();
});

test('clearing a namespace empties its index', () => {
  const db = store();
  db.set('a', 'one two', { namespace: 'temp' });
  db.set('b', 'one two', { namespace: 'keep' });
  db.clear({ namespace: 'temp' });
  assert.deepEqual(db.search('one').map((hit) => hit.namespace), ['keep']);
  db.close();
});

test('values that are encrypted are never indexed', () => {
  const db = new Qeed(':memory:', { fts: true, encryptionKey: crypto.randomBytes(32) });
  db.set('k', 'confidential words');
  assert.equal(db.search('confidential').length, 0);
  db.close();
});

test('search needs fts on the handle that writes and on the handle that reads', () => {
  const plain = new Qeed(':memory:');
  plain.set('k', 'anything');
  assert.throws(() => plain.search('anything'), (error) => error.code === 'QEED_SEARCH');
  plain.close();
});

test('an empty or punctuation only query is refused', () => {
  const db = store();
  assert.throws(() => db.search(''), /non-empty/);
  assert.throws(() => db.search('   '), /non-empty/);
  assert.throws(() => db.search('!!!'), /no searchable terms/);
  db.close();
});

test('FTS operators inside a query are treated as words', () => {
  const db = store();
  db.set('a', 'needle in a haystack');
  db.set('b', 'something else');
  assert.equal(db.search('needle OR haystack').length, 0);
  assert.equal(db.search('haystack').length, 1);
  assert.equal(db.search('"needle"').length, 1);
  assert.equal(db.search('needle*').length, 1);
  assert.equal(db.search('NEAR(needle)').length, 0);
  assert.throws(() => db.search('a'.repeat(70)), /64 characters/);
  db.close();
});

test('a query with many words stops at the term limit', () => {
  const db = store();
  db.set('k', 'one');
  const words = new Array(60).fill('one').join(' ');
  assert.equal(db.search(words).length, 1);
  db.close();
});

test('rebuildSearchIndex restores an index that drifted', () => {
  const db = store();
  db.set('a', 'rebuilt content');
  db.database.db.prepare('DELETE FROM qeed_fts').run();
  assert.equal(db.search('rebuilt').length, 0);
  const report = db.rebuildSearchIndex();
  assert.equal(report.indexed, 1);
  assert.equal(db.search('rebuilt').length, 1);
  db.close();
});

test('hits carry their value when asked', () => {
  const db = store();
  db.set('k', { body: 'with a value' });
  const [hit] = db.search('value', { withValues: true });
  assert.deepEqual(hit.value, { body: 'with a value' });
  db.close();
});

test('search options are validated', () => {
  const db = store();
  assert.throws(() => db.search('x', { limit: 0 }), /limit/);
  assert.throws(() => db.search('x', { limit: 5000 }), /limit/);
  assert.throws(() => db.search('x', { offset: -1 }), /offset/);
  db.close();
});
