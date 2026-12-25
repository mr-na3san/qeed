'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-codec-'));

function stored(file, key) {
  const raw = new BetterSqlite3(file, { readonly: true });
  const row = raw.prepare('SELECT value, type, codec FROM qeed WHERE key = ?').get(key);
  raw.close();
  return row;
}

test('large values are compressed and read back unchanged', () => {
  const dir = tmp();
  const file = path.join(dir, 'c.sqlite');
  const db = new Qeed(file, { compression: 'auto', compressAbove: 100, autoSweep: false });
  const value = { text: 'qeed '.repeat(500) };
  db.set('big', value);
  assert.deepEqual(db.get('big'), value);
  const row = stored(file, 'big');
  assert.equal(row.codec, 'gzip');
  assert.ok(row.value.length < JSON.stringify(value).length / 4);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('small values stay plain so field queries keep working', () => {
  const dir = tmp();
  const file = path.join(dir, 'small.sqlite');
  const db = new Qeed(file, { compression: 'auto', compressAbove: 1000, autoSweep: false });
  db.set('small', { name: 'Ada' });
  assert.equal(stored(file, 'small').codec, null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('incompressible values are stored as they are', () => {
  const dir = tmp();
  const file = path.join(dir, 'random.sqlite');
  const db = new Qeed(file, { compression: 'auto', compressAbove: 10, autoSweep: false });
  const noise = crypto.randomBytes(4096);
  db.set('noise', noise);
  assert.equal(stored(file, 'noise').codec, null);
  assert.deepEqual(db.get('noise'), noise);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a per-write compress flag wins over the threshold', () => {
  const dir = tmp();
  const file = path.join(dir, 'flag.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', { text: 'compress me '.repeat(100) }, { compress: true });
  assert.equal(stored(file, 'k').codec, 'gzip');
  assert.deepEqual(db.get('k'), { text: 'compress me '.repeat(100) });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('encryption at rest round trips with a 32 byte key', () => {
  const dir = tmp();
  const file = path.join(dir, 'enc.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(file, { encryptionKey: key, autoSweep: false });
  db.set('secret', { card: '4111' });
  assert.deepEqual(db.get('secret'), { card: '4111' });
  const row = stored(file, 'secret');
  assert.equal(row.codec, 'aes-256-gcm');
  assert.equal(row.value.toString('utf8').includes('4111'), false);
  db.close();
  const again = new Qeed(file, { encryptionKey: key, autoSweep: false });
  assert.deepEqual(again.get('secret'), { card: '4111' });
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the wrong key fails to decrypt instead of returning rubbish', () => {
  const dir = tmp();
  const file = path.join(dir, 'wrong.sqlite');
  const db = new Qeed(file, { encryptionKey: crypto.randomBytes(32), autoSweep: false });
  db.set('secret', 'value');
  db.close();
  const other = new Qeed(file, { encryptionKey: crypto.randomBytes(32), autoSweep: false });
  assert.throws(() => other.get('secret'), (error) => error.code === 'QEED_DECRYPT');
  other.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a tampered ciphertext is rejected', () => {
  const dir = tmp();
  const file = path.join(dir, 'tamper.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(file, { encryptionKey: key, autoSweep: false });
  db.set('secret', 'value');
  db.close();
  const raw = new BetterSqlite3(file);
  const row = raw.prepare('SELECT value FROM qeed WHERE key = ?').get('secret');
  const bytes = Buffer.from(row.value);
  bytes[bytes.length - 1] ^= 0xff;
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(bytes, 'secret');
  raw.close();
  const again = new Qeed(file, { encryptionKey: key, autoSweep: false });
  assert.throws(() => again.get('secret'), (error) => error.code === 'QEED_DECRYPT');
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a passphrase is stretched against a salt stored in the file', () => {
  const dir = tmp();
  const file = path.join(dir, 'pass.sqlite');
  const db = new Qeed(file, { encryptionKey: 'correct horse battery', autoSweep: false });
  db.set('k', 'v');
  const raw = new BetterSqlite3(file, { readonly: true });
  const salt = raw.prepare("SELECT value FROM qeed_meta WHERE name = 'encryption_salt'").get();
  raw.close();
  assert.ok(salt && salt.value.length > 0);
  db.close();
  const same = new Qeed(file, { encryptionKey: 'correct horse battery', autoSweep: false });
  assert.equal(same.get('k'), 'v');
  same.close();
  const wrong = new Qeed(file, { encryptionKey: 'wrong horse battery', autoSweep: false });
  assert.throws(() => wrong.get('k'), (error) => error.code === 'QEED_DECRYPT');
  wrong.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('encryption and compression combine', () => {
  const dir = tmp();
  const file = path.join(dir, 'both.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(file, { encryptionKey: key, compression: 'auto', compressAbove: 50, autoSweep: false });
  const value = { text: 'repeat '.repeat(200) };
  db.set('k', value);
  assert.deepEqual(db.get('k'), value);
  assert.equal(stored(file, 'k').codec, 'gzip+aes-256-gcm');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('field queries are refused when stored values are opaque', () => {
  const db = new Qeed(':memory:', { encryptionKey: crypto.randomBytes(32) });
  db.set('k', { name: 'Ada' });
  assert.throws(() => db.query().where('name', 'Ada').get(), (error) => error.code === 'QEED_QUERY');
  assert.deepEqual(db.query().pluck('key').get(), ['k']);
  db.close();
});

test('keys that are too short or the wrong type are refused', () => {
  assert.throws(() => new Qeed(':memory:', { encryptionKey: 'short' }), /passphrase/);
  assert.throws(() => new Qeed(':memory:', { encryptionKey: crypto.randomBytes(16) }), /32 bytes/);
  assert.throws(() => new Qeed(':memory:', { encryptionKey: 42 }), /encryptionKey/);
  assert.throws(() => new Qeed(':memory:', { compression: 'maybe' }), /compression/);
});

test('encrypted data exports and imports through a different handle', () => {
  const dir = tmp();
  const source = path.join(dir, 'source.sqlite');
  const target = path.join(dir, 'target.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(source, { encryptionKey: key, autoSweep: false });
  db.set('a', { deep: [1, 2, 3] });
  db.set('b', Buffer.from('bytes'));
  const out = path.join(dir, 'dump.ndjson');
  db.export(out);
  db.close();
  const other = new Qeed(target, { encryptionKey: key, autoSweep: false });
  other.import(out);
  assert.deepEqual(other.get('a'), { deep: [1, 2, 3] });
  assert.equal(other.get('b').toString(), 'bytes');
  other.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
