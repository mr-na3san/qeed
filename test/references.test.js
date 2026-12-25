'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

test('references are stored, read back and survive a reopen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-refs-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.set('order:1', { id: 1 });
    first.set('line:1', { id: 1 });
    first.setReferences('line:1', ['order:1']);
    assert.deepEqual(first.references('line:1'), ['order:1']);
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.references('line:1'), ['order:1']);
    assert.deepEqual(second.referencedBy('order:1'), ['line:1']);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a key with no references returns an empty list rather than nothing', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.references('nothing'), []);
  assert.deepEqual(db.referencedBy('nothing'), []);
  db.close();
});

test('references are deduplicated and a self reference is refused', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.setReferences('a', ['b', 'b', 'c']);
  assert.deepEqual(db.references('a'), ['b', 'c']);
  assert.throws(() => db.setReferences('a', ['a']), /cannot reference itself/);
  assert.throws(() => db.setReferences('a', 'b'), /must be an array/);
  assert.throws(() => db.setReferences('a', ['']), /non-empty key/);
  db.close();
});

test('a reference to a missing key shows up as dangling, and stops when the target arrives', () => {
  const db = new Qeed(':memory:');
  db.set('line:1', 1);
  db.setReferences('line:1', ['order:1']);
  assert.deepEqual(db.unresolvedReferences(), [{ key: 'line:1', namespace: 'default', missing: 'order:1' }]);
  db.set('order:1', { id: 1 });
  assert.deepEqual(db.unresolvedReferences(), []);
  db.close();
});

test('a cascade delete removes what referenced the key, transitively', () => {
  const db = new Qeed(':memory:');
  for (const key of ['a', 'b', 'c', 'd']) db.set(key, key);
  db.setReferences('b', ['a']);
  db.setReferences('c', ['b']);
  db.setReferences('d', ['c']);
  const result = db.delete('a', { cascade: true });
  assert.deepEqual(result.keys, ['a', 'b', 'c', 'd']);
  assert.equal(result.removed, 4);
  assert.deepEqual(db.keys({ limit: 10 }), []);
  db.close();
});

test('a cascade stops on a cycle instead of looping forever', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.setReferences('a', ['b']);
  db.setReferences('b', ['a']);
  const result = db.delete('a', { cascade: true });
  assert.equal(result.removed, 2);
  assert.deepEqual(db.keys({ limit: 10 }), []);
  db.close();
});

test('a cascade leaves no reference behind pointing at a key it removed', () => {
  const db = new Qeed(':memory:');
  for (const key of ['a', 'b', 'c']) db.set(key, key);
  db.setReferences('b', ['a']);
  db.setReferences('c', ['b']);
  db.delete('a', { cascade: true });
  assert.deepEqual(db.unresolvedReferences(), []);
  assert.deepEqual(db.references('b'), []);
  assert.deepEqual(db.references('c'), []);
  db.close();
});

test('deleting a key removes its own outgoing references, not only its children', () => {
  const db = new Qeed(':memory:');
  db.set('p', 1);
  db.set('q', 2);
  db.setReferences('p', ['q']);
  assert.equal(db.delete('p'), true);
  assert.deepEqual(db.references('p'), []);
  assert.deepEqual(db.referencedBy('q'), []);
  assert.deepEqual(db.keys({ limit: 10 }), ['q']);
  assert.deepEqual(db.unresolvedReferences(), []);
  db.close();
});

test('a cascade leaves no reference owned by any key it removed', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.set('d', 4);
  db.setReferences('b', ['a']);
  db.setReferences('d', ['a']);
  const result = db.delete('a', { cascade: true });
  assert.deepEqual(result.keys, ['a', 'b', 'd']);
  assert.deepEqual(db.references('b'), []);
  assert.deepEqual(db.references('d'), []);
  assert.deepEqual(db.referencedBy('a'), []);
  assert.deepEqual(db.unresolvedReferences(), []);
  db.close();
});

test('a deleted key is never named as an owner by a later write or read', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.setReferences('a', ['b'], { type: 'owns' });
  db.delete('a');
  assert.deepEqual(db.related('a'), []);
  assert.deepEqual(db.referencedBy('b', { type: 'owns' }), []);
  db.close();
});

test('a plain delete leaves the children and their dangling reference', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.setReferences('b', ['a']);
  assert.equal(db.delete('a'), true);
  assert.deepEqual(db.keys({ limit: 10 }), ['b']);
  assert.equal(db.unresolvedReferences().length, 1);
  db.close();
});

test('references are per namespace', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { namespace: 'one' });
  db.set('b', 2, { namespace: 'one' });
  db.setReferences('b', ['a'], { namespace: 'one' });
  assert.deepEqual(db.referencedBy('a', { namespace: 'one' }), ['b']);
  assert.deepEqual(db.referencedBy('a'), []);
  db.close();
});

test('a read-only handle can read references but not write them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-refs-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.set('b', 2);
    writer.setReferences('b', ['a']);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.deepEqual(reader.references('b'), ['a']);
    assert.throws(() => reader.setReferences('b', []), /read-only/i);
    assert.throws(() => reader.delete('a', { cascade: true }), /read-only/i);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('references do not show up as keys', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('b', 2);
  db.setReferences('b', ['a']);
  assert.deepEqual(db.keys({ limit: 10 }), ['a', 'b']);
  assert.equal(db.stats().keys, 2);
  db.close();
});
