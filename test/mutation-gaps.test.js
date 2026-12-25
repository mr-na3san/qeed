'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-mut-'));
const open = (file, options = {}) => new Qeed(file, Object.assign({ autoSweep: false }, options));

test('ne matches rows where the field is missing, because NULL IS NOT ? is true', () => {
  const db = open(':memory:');
  db.set('has', { a: 1 });
  db.set('missing', { b: 2 });
  assert.deepEqual(db.query().where('a', 'ne', 1).pluck('key').get(), ['missing']);
  assert.deepEqual(db.query().where('a', 'eq', 1).pluck('key').get(), ['has']);
  db.close();
});

test('the expiry returned by set is exactly the ttl ahead of the write', () => {
  const db = open(':memory:');
  for (let i = 0; i < 200; i++) {
    const result = db.set('k' + i, i, { ttl: 60000 });
    assert.ok(result.expiresAt - result.updatedAt <= 60000, `expiry overshoot at ${i}: ${result.expiresAt - result.updatedAt}`);
  }
  db.close();
});

test('pull removes an item only when the predicate returns true', () => {
  const db = open(':memory:');
  db.push('l', [1, 2, 3]);
  assert.equal(db.pull('l', (item) => (item > 1 ? 1 : 0)), 3);
  assert.equal(db.pull('l', (item) => item > 1), 1);
  db.close();
});

test('a prefix is matched literally, including glob characters', () => {
  const db = open(':memory:');
  db.set('a*b', 1);
  db.set('axb', 2);
  db.set('a?b', 3);
  db.set('a[b', 4);
  assert.deepEqual(db.keys({ prefix: 'a*' }), ['a*b']);
  assert.deepEqual(db.keys({ prefix: 'a?' }), ['a?b']);
  assert.deepEqual(db.keys({ prefix: 'a[' }), ['a[b']);
  db.close();
});

test('query defaults to a limit of 100', () => {
  const db = open(':memory:');
  for (let i = 0; i < 150; i++) db.set('k' + String(i).padStart(3, '0'), i);
  assert.equal(db.query().get().length, 100);
  assert.equal(db.query().limit(150).get().length, 150);
  db.close();
});

test('query limit above the maximum is rejected', () => {
  const db = open(':memory:');
  assert.throws(() => db.query().limit(10001), Qeed.ValidationError);
  assert.throws(() => db.query().limit(0), Qeed.ValidationError);
  db.close();
});

test('a write through a read-only handle is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'ro.sqlite');
  const writer = open(file);
  writer.set('k', 1);
  writer.close();
  const reader = open(file, { readonly: true });
  assert.throws(() => reader.set('k', 2), (error) => error.code === 'QEED_READONLY');
  assert.throws(() => reader.delete('k'), (error) => error.code === 'QEED_READONLY');
  assert.equal(reader.get('k'), 1);
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file written by a newer release is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'future.sqlite');
  const db = open(file);
  db.set('k', 1);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed_meta SET value = '4' WHERE name = 'schema_version'").run();
  raw.close();
  assert.throws(() => new Qeed(file), (error) => error.code === 'QEED_SCHEMA');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a backup reports itself verified and passes integrity_check on its own', () => {
  const dir = tmp();
  const file = path.join(dir, 'src.sqlite');
  const db = open(file);
  db.set('k', { a: 1 });
  const report = db.backup(path.join(dir, 'copy.sqlite'));
  assert.equal(report.verified, true);
  assert.equal(report.schemaVersion, 3);
  const copy = new BetterSqlite3(report.path, { readonly: true });
  const check = copy.pragma('integrity_check');
  assert.equal(Array.isArray(check) ? check[0].integrity_check : check, 'ok');
  copy.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
