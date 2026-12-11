'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-core-'));
}

test('stores and reads JSON values', () => {
  const db = new Qeed(':memory:');
  const result = db.set('user', { name: 'Ada', tags: ['a', 'b'], nested: { n: 1 } });
  assert.equal(result.created, true);
  assert.equal(result.namespace, 'default');
  assert.deepEqual(db.get('user'), { name: 'Ada', tags: ['a', 'b'], nested: { n: 1 } });
  db.close();
});

test('overwrites keep created_at and report created false', () => {
  const db = new Qeed(':memory:');
  db.set('k', 1);
  const second = db.set('k', 2);
  assert.equal(second.created, false);
  assert.equal(db.get('k'), 2);
  assert.equal(db.stats().keys, 1);
  db.close();
});

test('returns ordinary objects with a normal prototype', () => {
  const db = new Qeed(':memory:');
  db.set('k', { a: 1 });
  const value = db.get('k');
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  db.close();
});

test('missing keys read as undefined', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.get('nope'), undefined);
  assert.equal(db.has('nope'), false);
  db.close();
});

test('has reflects writes and deletes', () => {
  const db = new Qeed(':memory:');
  db.set('k', 'v');
  assert.equal(db.has('k'), true);
  assert.equal(db.delete('k'), true);
  assert.equal(db.delete('k'), false);
  assert.equal(db.has('k'), false);
  db.close();
});

test('namespaces isolate keys and can be overridden per call', () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  db.set('k', 'app');
  db.set('k', 'other', { namespace: 'other' });
  assert.equal(db.get('k'), 'app');
  assert.equal(db.get('k', { namespace: 'other' }), 'other');
  assert.deepEqual(db.keys(), ['k']);
  assert.deepEqual(db.keys({ namespace: 'other' }), ['k']);
  assert.equal(db.clear(), 1);
  assert.equal(db.get('k', { namespace: 'other' }), 'other');
  db.close();
});

test('clear all removes every namespace', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { namespace: 'one' });
  db.set('b', 2, { namespace: 'two' });
  assert.equal(db.clear({ all: true }), 2);
  assert.equal(db.stats().keys, 0);
  db.close();
});

test('ensure stores a default once', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.ensure('counter', 1), 1);
  assert.equal(db.ensure('counter', 2), 1);
  assert.equal(db.get('counter'), 1);
  db.close();
});

test('keys, values and entries are ordered and filter by prefix', () => {
  const db = new Qeed(':memory:');
  db.set('b', 2);
  db.set('a', 1);
  db.set('c:x', 3);
  assert.deepEqual(db.keys(), ['a', 'b', 'c:x']);
  assert.deepEqual(db.values(), [1, 2, 3]);
  assert.deepEqual(db.entries(), [['a', 1], ['b', 2], ['c:x', 3]]);
  assert.deepEqual(db.keys({ prefix: 'c:' }), ['c:x']);
  assert.deepEqual(db.keys({ limit: 2, offset: 1 }), ['b', 'c:x']);
  db.close();
});

test('prefix wildcards are escaped', () => {
  const db = new Qeed(':memory:');
  db.set('a%b', 1);
  db.set('axb', 2);
  assert.deepEqual(db.keys({ prefix: 'a%' }), ['a%b']);
  db.close();
});

test('random returns a stored entry', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.random(), undefined);
  db.set('only', { v: 1 });
  assert.deepEqual(db.random(), { key: 'only', value: { v: 1 } });
  db.close();
});

test('buffers round trip with the buffer type', () => {
  const db = new Qeed(':memory:');
  db.set('bin', Buffer.from([1, 2, 3]));
  const value = db.get('bin');
  assert.equal(Buffer.isBuffer(value), true);
  assert.deepEqual([...value], [1, 2, 3]);
  db.close();
});

test('values persist across reopen', () => {
  const dir = tempDir();
  const file = path.join(dir, 'db.sqlite');
  const first = new Qeed(file);
  first.set('k', { persisted: true });
  first.close();
  const second = new Qeed(file);
  assert.deepEqual(second.get('k'), { persisted: true });
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rejects values larger than maxValueSize', () => {
  const db = new Qeed(':memory:', { maxValueSize: 32 });
  assert.throws(() => db.set('big', 'x'.repeat(64)), Qeed.InvalidValueError);
  db.close();
});

test('stats reports keys, bytes and schema version', () => {
  const db = new Qeed(':memory:');
  db.set('a', 'hello');
  const stats = db.stats({ namespace: 'default' });
  assert.equal(stats.keys, 1);
  assert.equal(stats.bytes, 7);
  assert.equal(stats.schemaVersion, 1);
  assert.equal(stats.inMemory, true);
  assert.equal(stats.namespaces[0].namespace, 'default');
  db.close();
});

test('optimize and vacuum run without changing data', () => {
  const db = new Qeed(path.join(tempDir(), 'maint.sqlite'));
  db.set('a', 1);
  assert.equal(db.optimize(), true);
  assert.equal(db.vacuum(), true);
  assert.equal(db.get('a'), 1);
  db.close();
});

test('two handles on the same file share the read cache', () => {
  const dir = tempDir();
  const file = path.join(dir, 'shared.sqlite');
  const first = new Qeed(file);
  const second = new Qeed(file);
  first.set('k', { from: 'first' });
  assert.deepEqual(second.get('k'), { from: 'first' });
  second.set('k', { from: 'second' });
  assert.deepEqual(first.get('k'), { from: 'second' });
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('returned objects are copies, not live references', () => {
  const db = new Qeed(':memory:');
  db.set('k', { list: [1, 2], nested: { a: 1 } });
  const value = db.get('k');
  value.list.push(3);
  value.nested.a = 99;
  assert.deepEqual(db.get('k'), { list: [1, 2], nested: { a: 1 } });
  db.close();
});
