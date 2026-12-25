'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-jsonb-'));

test('every json shape round trips through a jsonb handle', () => {
  const db = new Qeed(':memory:', { jsonb: true });
  const shapes = [
    { object: true },
    [1, 2, 3],
    'a string',
    42,
    12.5,
    true,
    null,
    { nested: { deep: { list: [{ a: 1 }] } } },
    { unicode: 'مرحبا', emoji: '🎈' }
  ];
  shapes.forEach((value, index) => db.set(`k${index}`, value));
  shapes.forEach((value, index) => assert.deepEqual(db.get(`k${index}`), value));
  db.close();
});

test('the stored bytes are jsonb, and smaller than the json text', () => {
  const plain = new Qeed(':memory:');
  const jsonb = new Qeed(':memory:', { jsonb: true });
  const value = { id: 1, name: 'Ada Lovelace', tags: ['math', 'engine'], meta: { active: true, score: 12.5 } };
  plain.set('k', value);
  jsonb.set('k', value);
  assert.equal(plain.getRaw('k').type, 'json');
  assert.equal(jsonb.getRaw('k').type, 'jsonb');
  const textBytes = plain.database.db.prepare('SELECT length(value) AS n FROM qeed').get().n;
  const jsonbBytes = jsonb.database.db.prepare('SELECT length(value) AS n FROM qeed').get().n;
  assert.ok(jsonbBytes < textBytes, `${jsonbBytes} was not below ${textBytes}`);
  plain.close();
  jsonb.close();
});

test('a handle without the option reads a jsonb file', () => {
  const file = path.join(tmp(), 'db.sqlite');
  const writer = new Qeed(file, { jsonb: true });
  writer.set('k', { a: 1, b: [2] });
  writer.close();
  const reader = new Qeed(file);
  assert.deepEqual(reader.get('k'), { a: 1, b: [2] });
  assert.equal(reader.getRaw('k').type, 'jsonb');
  reader.close();
});

test('field queries, sorting and nested paths read a jsonb value', () => {
  const db = new Qeed(':memory:', { jsonb: true });
  db.set('a', { n: 1, deep: { tag: 'x' } });
  db.set('b', { n: 2, deep: { tag: 'y' } });
  db.set('c', { n: 3, deep: { tag: 'x' } });
  assert.deepEqual(db.query().where('n', 'gte', 2).get().map((row) => row.key), ['b', 'c']);
  assert.deepEqual(db.query().where('deep.tag', 'eq', 'x').get().map((row) => row.key), ['a', 'c']);
  assert.deepEqual(db.query().sort('n', 'desc').limit(1).get().map((row) => row.key), ['c']);
  assert.equal(db.query().count(), 3);
  db.close();
});

test('compression and encryption sit on top of jsonb', () => {
  const dir = tmp();
  const compressed = new Qeed(':memory:', { jsonb: true, compression: 'auto' });
  compressed.set('k', { text: 'x'.repeat(500) });
  assert.deepEqual(compressed.get('k'), { text: 'x'.repeat(500) });
  assert.equal(compressed.getRaw('k').type, 'jsonb');
  compressed.close();

  const key = Buffer.alloc(32, 7);
  const sealed = new Qeed(path.join(dir, 'sealed.sqlite'), { jsonb: true, encryptionKey: key });
  sealed.set('k', { secret: 'value' });
  assert.deepEqual(sealed.get('k'), { secret: 'value' });
  sealed.close();
  const reopened = new Qeed(path.join(dir, 'sealed.sqlite'), { encryptionKey: key });
  assert.deepEqual(reopened.get('k'), { secret: 'value' });
  reopened.close();
});

test('export writes json, and importing into a jsonb handle stores jsonb again', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.ndjson');
  const source = new Qeed(':memory:', { jsonb: true });
  source.set('k', { a: 1 });
  source.export(file);
  assert.match(fs.readFileSync(file, 'utf8'), /"type":"json"/);
  const target = new Qeed(':memory:', { jsonb: true });
  const report = target.import(file);
  assert.equal(report.count, 1);
  assert.equal(target.getRaw('k').type, 'jsonb');
  assert.deepEqual(target.get('k'), { a: 1 });
  source.close();
  target.close();
});

test('verify, repair and the search rebuild accept a jsonb row', () => {
  const db = new Qeed(':memory:', { jsonb: true, fts: true });
  db.set('k', { text: 'hello world' });
  assert.equal(db.verify({ deep: true }).ok, true);
  assert.deepEqual(db.search('hello').map((row) => row.key), ['k']);
  const repaired = db.repair({ rebuildSearch: true });
  assert.equal(typeof repaired, 'object');
  assert.equal(db.verify({ deep: true }).ok, true);
  assert.deepEqual(db.search('hello').map((row) => row.key), ['k']);
  db.close();
});

test('a buffer stays a buffer and meta and ttl are untouched', () => {
  const db = new Qeed(':memory:', { jsonb: true });
  const buffer = Buffer.from('bytes');
  db.set('b', buffer, { meta: { tag: 'x' }, ttl: 60_000 });
  assert.equal(db.getRaw('b').type, 'buffer');
  assert.deepEqual(db.get('b'), buffer);
  const row = db.inspect('b');
  assert.deepEqual(row.meta, { tag: 'x' });
  assert.ok(row.expiresAt > Date.now());
  db.close();
});

test('history and time travel decode a jsonb row', () => {
  const db = new Qeed(':memory:', { jsonb: true, history: true });
  db.set('k', { v: 1 });
  db.set('k', { v: 2 });
  assert.deepEqual(db.history('k').map((entry) => entry.value), [{ v: 1 }]);
  assert.deepEqual(db.at(Date.now() + 1).k, { v: 2 });
  db.close();
});
