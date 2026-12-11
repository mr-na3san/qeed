'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

test('rejects __proto__ at the top level', () => {
  const db = new Qeed(':memory:');
  const payload = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => db.set('k', payload), Qeed.InvalidValueError);
  assert.equal({}.polluted, undefined);
  db.close();
});

test('rejects forbidden keys at any depth', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('k', { a: { b: { constructor: 1 } } }), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', { list: [{ prototype: 1 }] }), Qeed.InvalidValueError);
  assert.throws(() => db.merge('k', JSON.parse('{"__proto__":{"x":1}}')), Qeed.InvalidValueError);
  db.close();
});

test('strips forbidden keys from tampered rows on read', () => {
  const db = new Qeed(':memory:');
  const now = Date.now();
  db.database.db
    .prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('default', 'tampered', Buffer.from('{"safe":1,"__proto__":{"polluted":true}}'), 'json', null, null, now, now);
  const value = db.get('tampered');
  assert.equal(value.safe, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(value, '__proto__'), false);
  assert.equal({}.polluted, undefined);
  db.close();
});

test('reports invalid stored JSON as a value error', () => {
  const db = new Qeed(':memory:');
  const now = Date.now();
  db.database.db
    .prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('default', 'broken', Buffer.from('{not json'), 'json', null, null, now, now);
  assert.throws(() => db.get('broken'), Qeed.InvalidValueError);
  db.close();
});

test('rejects unsupported value types', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('k', () => 1), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', Symbol('x')), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', 10n), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', undefined), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', new Map()), Qeed.InvalidValueError);
  db.close();
});

test('rejects values nested deeper than the limit', () => {
  const db = new Qeed(':memory:');
  let deep = {};
  const root = deep;
  for (let i = 0; i < 70; i += 1) {
    deep.next = {};
    deep = deep.next;
  }
  assert.throws(() => db.set('k', root), Qeed.InvalidValueError);
  db.close();
});

test('rejects invalid keys', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set(1, 'v'), Qeed.InvalidKeyError);
  assert.throws(() => db.set('', 'v'), Qeed.InvalidKeyError);
  assert.throws(() => db.set('a\u0000b', 'v'), Qeed.InvalidKeyError);
  assert.throws(() => db.set('x'.repeat(1025), 'v'), Qeed.InvalidKeyError);
  assert.throws(() => db.get(null), Qeed.InvalidKeyError);
  db.close();
});

test('SQL in a key is stored as data', () => {
  const db = new Qeed(':memory:');
  const key = "'; DROP TABLE qeed; --";
  db.set(key, { safe: true });
  assert.deepEqual(db.get(key), { safe: true });
  assert.equal(db.stats().keys, 1);
  db.close();
});

test('query fields are whitelisted', () => {
  const db = new Qeed(':memory:');
  db.set('a', { n: 1 });
  assert.throws(() => db.query().where('n) OR 1=1 --', '=', 1), Qeed.ValidationError);
  assert.throws(() => db.query().where('__proto__', '=', 1), Qeed.ValidationError);
  assert.throws(() => db.query().sort('n; DROP TABLE qeed', 'asc'), Qeed.ValidationError);
  assert.equal(db.query().count(), 1);
  db.close();
});

test('errors carry stable codes and no file paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-sec-'));
  const db = new Qeed(path.join(dir, 'db.sqlite'));
  try {
    db.set('', 1);
  } catch (error) {
    assert.equal(error.code, 'QEED_INVALID_KEY');
    assert.equal(error.message.includes(dir), false);
    assert.equal(error.message.includes('sqlite'), false);
    assert.equal(JSON.parse(JSON.stringify(error)).code, 'QEED_INVALID_KEY');
  }
  try {
    db.backup(path.join(dir, 'missing', '..', 'x', 'y.sqlite'));
  } catch (error) {
    assert.equal(error.code, 'QEED_BACKUP');
    assert.equal(error.message.includes(dir), false);
  }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readonly databases refuse writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-ro-'));
  const file = path.join(dir, 'db.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1);
  writer.close();
  const reader = new Qeed(file, { readonly: true });
  assert.equal(reader.get('a'), 1);
  assert.throws(() => reader.set('b', 2), Qeed.QeedError);
  assert.throws(() => reader.delete('a'), Qeed.QeedError);
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('namespaces are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('k', 1, { namespace: '' }), Qeed.ValidationError);
  assert.throws(() => db.set('k', 1, { namespace: 'has space' }), Qeed.ValidationError);
  assert.throws(() => db.set('k', 1, { namespace: 'x'.repeat(65) }), Qeed.ValidationError);
  assert.throws(() => db.keys({ namespace: 'bad/name' }), Qeed.ValidationError);
  db.close();
});

test('unknown options are rejected', () => {
  assert.throws(() => new Qeed(':memory:', { nonsense: true }), Qeed.ValidationError);
  assert.throws(() => new Qeed(':memory:', { maxValueSize: 0 }), Qeed.ValidationError);
});

test('closed databases reject further calls', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.get('a'), Qeed.QeedError);
  assert.throws(() => db.set('a', 1), Qeed.QeedError);
});
