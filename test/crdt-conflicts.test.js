'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };

function pair() {
  const a = new Qeed(':memory:');
  const b = new Qeed(':memory:');
  return { a, b, ca: a.crdt({ replicaId: 'a' }), cb: b.crdt({ replicaId: 'b' }) };
}

test('a field two replicas wrote reports the winner and the write it discarded', () => {
  const { ca, cb } = pair();
  const first = ca.doc('profile');
  const second = cb.doc('profile');
  first.set('name', 'Ada');
  sleep(2);
  second.set('name', 'Grace');
  ca.sync(cb);
  const conflicts = first.conflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].doc, 'profile');
  assert.equal(conflicts[0].field, 'name');
  assert.equal(conflicts[0].winner.replica, 'b');
  assert.equal(conflicts[0].winner.value, 'Grace');
  assert.deepEqual(conflicts[0].discarded.map((entry) => entry.replica), ['a']);
  assert.deepEqual(conflicts[0].discarded[0].value, 'Ada');
  assert.equal(conflicts[0].winner.value, first.get('name'));
});

test('one replica writing a field twice is not a conflict', () => {
  const { ca } = pair();
  const doc = ca.doc('profile');
  doc.set('name', 'Ada');
  doc.set('name', 'Ada Lovelace');
  assert.deepEqual(doc.conflicts(), []);
});

test('three replicas leave two discarded writes, latest first', () => {
  const { ca, cb } = pair();
  const c = new Qeed(':memory:');
  const cc = c.crdt({ replicaId: 'c' });
  ca.doc('profile').set('name', 'Ada');
  sleep(2);
  cb.doc('profile').set('name', 'Grace');
  sleep(2);
  cc.doc('profile').set('name', 'Katherine');
  ca.sync(cb);
  ca.sync(cc);
  const conflicts = ca.doc('profile').conflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].winner.replica, 'c');
  assert.deepEqual(conflicts[0].discarded.map((entry) => entry.replica), ['b', 'a']);
});

test('a conflict carries the clock that decided it', () => {
  const { ca, cb } = pair();
  ca.doc('profile').set('name', 'Ada');
  sleep(2);
  cb.doc('profile').set('name', 'Grace');
  ca.sync(cb);
  const [conflict] = ca.doc('profile').conflicts();
  assert.equal(conflict.winner.clock.replica, 'b');
  assert.ok(Number.isFinite(conflict.winner.clock.ts));
  assert.equal(conflict.discarded[0].clock.replica, 'a');
  assert.ok(conflict.discarded[0].clock.ts <= conflict.winner.clock.ts);
});

test('the report is per document and per register field', () => {
  const { ca, cb } = pair();
  ca.doc('profile').set('name', 'Ada');
  ca.doc('other').set('city', 'Cairo');
  sleep(2);
  cb.doc('profile').set('name', 'Grace');
  cb.doc('other').set('city', 'Alexandria');
  ca.sync(cb);
  assert.deepEqual(ca.conflicts().map((entry) => `${entry.doc}:${entry.field}`), ['other:city', 'profile:name']);
  assert.equal(ca.conflicts({ doc: 'profile' }).length, 1);
  assert.equal(ca.conflicts({ doc: 'missing' }).length, 0);
});

test('sets and sequences are not registers, so they are not reported', () => {
  const { ca, cb } = pair();
  const first = ca.doc('board');
  const second = cb.doc('board');
  first.add('tags', 'urgent');
  second.add('tags', 'later');
  first.insert('steps', 0, 'one');
  second.insert('steps', 0, 'two');
  ca.sync(cb);
  assert.deepEqual(ca.conflicts(), []);
  assert.deepEqual([...first.value().tags].sort(), ['later', 'urgent']);
});

test('compaction drops the losing register, so the report empties and the winner stays', () => {
  const { ca, cb } = pair();
  ca.doc('profile').set('name', 'Ada');
  sleep(2);
  cb.doc('profile').set('name', 'Grace');
  ca.sync(cb);
  assert.equal(ca.conflicts().length, 1);
  ca.compact();
  assert.deepEqual(ca.conflicts(), []);
  assert.equal(ca.doc('profile').get('name'), 'Grace');
});
