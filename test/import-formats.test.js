'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-import-'));

test('a json object imports as one key per entry', () => {
  const dir = tmp();
  const file = path.join(dir, 'map.json');
  fs.writeFileSync(file, JSON.stringify({ alpha: { n: 1 }, beta: [1, 2] }));
  const db = new Qeed(':memory:');
  const report = db.import(file, { format: 'json' });
  assert.equal(report.count, 2);
  assert.equal(report.verified, false);
  assert.deepEqual(db.get('alpha'), { n: 1 });
  assert.deepEqual(db.get('beta'), [1, 2]);
  db.close();
});

test('a json array of records carries meta and ttl', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.json');
  fs.writeFileSync(file, JSON.stringify([
    { key: 'one', value: 1 },
    { key: 'two', value: { deep: true }, meta: { tag: 'x' }, ttl: 60_000 },
    { key: 'three', value: 3, namespace: 'other' }
  ]));
  const db = new Qeed(':memory:');
  const report = db.import(file, { format: 'json' });
  assert.equal(report.count, 3);
  assert.equal(db.get('one'), 1);
  const row = db.inspect('two');
  assert.deepEqual(row.meta, { tag: 'x' });
  assert.ok(row.expiresAt > Date.now());
  assert.equal(db.get('three', { namespace: 'other' }), 3);
  db.close();
});

test('a single json record is one key', () => {
  const dir = tmp();
  const file = path.join(dir, 'one.json');
  fs.writeFileSync(file, JSON.stringify({ key: 'solo', value: { ok: true } }));
  const db = new Qeed(':memory:');
  assert.equal(db.import(file, { format: 'json' }).count, 1);
  assert.deepEqual(db.get('solo'), { ok: true });
  db.close();
});

test('a forced namespace wins over the record', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.json');
  fs.writeFileSync(file, JSON.stringify([{ key: 'k', value: 1, namespace: 'other' }]));
  const db = new Qeed(':memory:');
  db.import(file, { format: 'json', namespace: 'forced' });
  assert.equal(db.get('k', { namespace: 'forced' }), 1);
  assert.equal(db.get('k', { namespace: 'other' }), undefined);
  db.close();
});

test('json that is not an object or an array is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'bad.json');
  fs.writeFileSync(file, '42');
  const db = new Qeed(':memory:');
  assert.throws(() => db.import(file, { format: 'json' }), (error) => error.code === 'QEED_VALIDATION');
  fs.writeFileSync(file, '{not json');
  assert.throws(() => db.import(file, { format: 'json' }), (error) => error.code === 'QEED_VALIDATION');
  fs.writeFileSync(file, JSON.stringify([1, 2]));
  assert.throws(() => db.import(file, { format: 'json' }), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('jsonl takes plain key and value lines and defaults the namespace', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.jsonl');
  fs.writeFileSync(file, '{"key":"a","value":1}\n{"key":"b","value":{"x":2},"namespace":"other"}\n');
  const db = new Qeed(':memory:');
  const report = db.import(file, { format: 'jsonl' });
  assert.equal(report.count, 2);
  assert.equal(db.get('a'), 1);
  assert.deepEqual(db.get('b', { namespace: 'other' }), { x: 2 });
  db.close();
});

test('ndjson still needs a namespace on every line', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.ndjson');
  fs.writeFileSync(file, '{"key":"a","value":1}\n');
  const db = new Qeed(':memory:');
  assert.throws(() => db.import(file), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(db.import(file, { namespace: 'default' }).count, 1);
  db.close();
});

test('csv takes a header row, quoted commas and json values', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.csv');
  fs.writeFileSync(file, 'key,value,meta\n"a,one","{""n"":1}","{""tag"":""x""}"\nb,"plain"\n');
  const db = new Qeed(':memory:');
  const report = db.import(file, { format: 'csv' });
  assert.equal(report.count, 2);
  assert.deepEqual(db.get('a,one'), { n: 1 });
  assert.deepEqual(db.inspect('a,one').meta, { tag: 'x' });
  assert.equal(db.get('b'), 'plain');
  db.close();
});

test('a csv export imports back with the same keys and values', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.csv');
  const source = new Qeed(':memory:');
  source.set('one', { n: 1 });
  source.set('two', [1, 2, 3], { meta: { tag: 'y' } });
  source.set('three', 'text', { namespace: 'other' });
  source.exportCSV(file);
  const target = new Qeed(':memory:');
  const report = target.import(file, { format: 'csv' });
  assert.equal(report.count, 3);
  assert.deepEqual(target.get('one'), { n: 1 });
  assert.deepEqual(target.get('two'), [1, 2, 3]);
  assert.equal(target.inspect('two').meta, null);
  assert.equal(target.get('three', { namespace: 'other' }), 'text');
  source.close();
  target.close();
});

test('a csv without key and value columns is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.csv');
  fs.writeFileSync(file, 'name,amount\na,1\n');
  const db = new Qeed(':memory:');
  assert.throws(() => db.import(file, { format: 'csv' }), /key and value columns/);
  db.close();
});

test('an unknown format is refused and nothing is written', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.json');
  fs.writeFileSync(file, JSON.stringify({ a: 1 }));
  const db = new Qeed(':memory:');
  assert.throws(() => db.import(file, { format: 'xlsx' }), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(db.count(), 0);
  db.close();
});

test('the skip policy keeps an existing key', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.json');
  fs.writeFileSync(file, JSON.stringify([{ key: 'a', value: 2 }]));
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const report = db.import(file, { format: 'json', policy: 'skip' });
  assert.equal(report.count, 0);
  assert.equal(report.skipped, 1);
  assert.equal(db.get('a'), 1);
  db.close();
});
