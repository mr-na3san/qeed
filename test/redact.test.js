'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { DEFAULT_PATTERNS } = require('../src/core/redact');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-redact-'));

const seed = (db) => {
  db.set('user:1:password', 'hunter2');
  db.set('user:1:name', 'Ada');
  db.set('api:token:abc', 't');
  db.set('plain', { n: 1 });
  db.set('orders:42', { total: 10 });
};

test('redaction is off unless the handle asks for it', () => {
  const db = new Qeed(':memory:');
  seed(db);
  assert.deepEqual(db.keys().sort(), ['api:token:abc', 'orders:42', 'plain', 'user:1:name', 'user:1:password']);
  db.close();
});

test('a sensitive segment is replaced and the rest of the key survives', () => {
  const db = new Qeed(':memory:', { redactKeys: true });
  seed(db);
  assert.deepEqual(db.keys().sort(), ['api:[redacted]:abc', 'orders:42', 'plain', 'user:1:[redacted]', 'user:1:name']);
  db.close();
});

test('the stored data is never changed, and a key you know still reads', () => {
  const db = new Qeed(':memory:', { redactKeys: true });
  seed(db);
  assert.equal(db.get('user:1:password'), 'hunter2');
  assert.equal(db.has('user:1:password'), true);
  assert.equal(db.getRaw('user:1:password').type, 'json');
  db.close();
});

test('every read surface redacts, and a reopened handle still has the real keys', () => {
  const file = path.join(tmp(), 'db.sqlite');
  const db = new Qeed(file, { redactKeys: true });
  seed(db);
  assert.deepEqual(db.entries().map((row) => row[0]).sort(), ['api:[redacted]:abc', 'orders:42', 'plain', 'user:1:[redacted]', 'user:1:name']);
  assert.deepEqual(db.query().get().map((row) => row.key).sort(), ['api:[redacted]:abc', 'orders:42', 'plain', 'user:1:[redacted]', 'user:1:name']);
  assert.deepEqual(db.page({ limit: 10 }).entries.map((row) => row[0]).sort(), ['api:[redacted]:abc', 'orders:42', 'plain', 'user:1:[redacted]', 'user:1:name']);
  assert.equal(db.inspect('api:token:abc').key, 'api:[redacted]:abc');
  assert.equal(db.random().key.includes('token'), false);
  db.close();
  const plain = new Qeed(file);
  assert.equal(plain.keys().includes('user:1:password'), true);
  plain.close();
});

test('a whole key that matches becomes the replacement', () => {
  const db = new Qeed(':memory:', { redactKeys: true });
  db.set('masterpassword', 1);
  db.set('session', 2);
  assert.deepEqual(db.keys().sort(), ['[redacted]', '[redacted]']);
  db.close();
});

test('the pattern list can be replaced, and the replacement can be chosen', () => {
  const db = new Qeed(':memory:', { redactKeys: true, redactPatterns: ['email'], redactReplacement: '***' });
  db.set('user:email', 'a@b.c');
  db.set('user:password', 'x');
  assert.deepEqual(db.keys().sort(), ['user:***', 'user:password']);
  db.close();
});

test('the default list covers the names people actually use', () => {
  for (const name of ['password', 'secret', 'token', 'api_key', 'authorization', 'cookie', 'session', 'credential', 'cvv', 'ssn']) {
    assert.ok(DEFAULT_PATTERNS.includes(name), `${name} is not in the default list`);
  }
});

test('an export carries the redacted keys and an import brings them back as they are', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.ndjson');
  const db = new Qeed(':memory:', { redactKeys: true });
  seed(db);
  db.export(file);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('hunter2'), true);
  assert.equal(text.includes('user:1:password'), false);
  assert.equal(text.includes('user:1:[redacted]'), true);
  const target = new Qeed(':memory:');
  target.import(file);
  assert.equal(target.keys().includes('user:1:[redacted]'), true);
  db.close();
  target.close();
});

test('a csv export redacts the key column', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.csv');
  const db = new Qeed(':memory:', { redactKeys: true });
  seed(db);
  db.exportCSV(file);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('user:1:password'), false);
  assert.equal(text.includes('user:1:[redacted]'), true);
  db.close();
});

test('search results, hot keys and tombstones are redacted too', () => {
  const db = new Qeed(':memory:', { redactKeys: true, fts: true });
  db.set('user:1:password', 'hunter2');
  assert.deepEqual(db.search('hunter2').map((hit) => hit.key), ['user:1:[redacted]']);
  assert.deepEqual(db.search('hunter2', { withValues: true }).map((hit) => hit.value), ['hunter2']);
  db.get('user:1:password');
  assert.deepEqual(db.hotKeys().map((entry) => entry.key), ['user:1:[redacted]']);
  db.delete('user:1:password');
  assert.deepEqual(db.tombstones().map((entry) => entry.key), ['user:1:[redacted]']);
  db.close();
});

test('the pattern list is validated', () => {
  assert.throws(() => new Qeed(':memory:', { redactKeys: true, redactPatterns: 'password' }), /array of strings/);
  assert.throws(() => new Qeed(':memory:', { redactKeys: true, redactPatterns: [''] }), /non-empty strings/);
  assert.throws(() => new Qeed(':memory:', { redactKeys: true, redactReplacement: '' }), /non-empty string/);
});
