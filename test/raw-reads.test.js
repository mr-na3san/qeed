'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-raw-'));

test('a raw read returns the stored json text without decoding it', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('user', { name: 'Ada', tags: ['x'] });
    const raw = db.getRaw('user');
    assert.equal(raw.type, 'json');
    assert.equal(raw.codec, null);
    assert.ok(Buffer.isBuffer(raw.bytes));
    assert.deepEqual(JSON.parse(raw.bytes.toString('utf8')), { name: 'Ada', tags: ['x'] });
    assert.deepEqual(db.get('user'), { name: 'Ada', tags: ['x'] });
  } finally {
    db.close();
  }
});

test('a raw read of a buffer returns the same bytes', () => {
  const db = new Qeed(':memory:');
  try {
    const payload = Buffer.from([0, 1, 2, 250, 255]);
    db.set('blob', payload);
    const raw = db.getRaw('blob');
    assert.equal(raw.type, 'buffer');
    assert.deepEqual(raw.bytes, payload);
  } finally {
    db.close();
  }
});

test('a raw read of a string value is the string, not json quotes', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('plain', 'hello');
    assert.equal(db.getRaw('plain').bytes.toString('utf8'), '"hello"');
    db.set('number', 42);
    assert.equal(db.getRaw('number').bytes.toString('utf8'), '42');
  } finally {
    db.close();
  }
});

test('a compressed value is returned compressed, not inflated', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'zip.sqlite'), { compression: 'auto', compressAbove: 100 });
  try {
    const text = 'repeat me '.repeat(500);
    db.set('big', text);
    const raw = db.getRaw('big');
    assert.ok(raw.bytes.length < text.length, 'the raw read returned the inflated value');
    assert.equal(raw.codec, 'gzip');
    assert.equal(db.get('big'), text);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a sealed value comes back as ciphertext without needing the key', () => {
  const dir = tmp();
  const file = path.join(dir, 'sealed.sqlite');
  const key = Buffer.alloc(32, 7);
  const db = new Qeed(file, { encryptionKey: key });
  db.set('secret', 'the plain value');
  db.close();
  const reader = new Qeed(file);
  try {
    const raw = reader.getRaw('secret');
    assert.equal(raw.codec, 'aes-256-gcm');
    assert.equal(raw.bytes.toString('utf8').includes('the plain value'), false);
    assert.throws(() => reader.get('secret'), (error) => error.code === 'QEED_DECRYPT');
  } finally {
    reader.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a raw read of a missing or expired key is undefined', () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  try {
    assert.equal(db.getRaw('missing'), undefined);
    db.set('short', 'value', { ttl: 1 });
    const started = Date.now();
    while (Date.now() - started < 5) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
    assert.equal(db.getRaw('short'), undefined);
  } finally {
    db.close();
  }
});

test('a raw read refuses a bad key the same way get does', () => {
  const db = new Qeed(':memory:');
  try {
    for (const key of ['', 'k'.repeat(2000), null, 7, {}]) {
      assert.throws(() => db.getRaw(key), (error) => error.code === 'QEED_INVALID_KEY');
    }
  } finally {
    db.close();
  }
});

test('a raw read carries a large value without decoding it', () => {
  const db = new Qeed(':memory:');
  try {
    const large = { rows: Array.from({ length: 5000 }, (unused, index) => ({ index })) };
    db.set('large', large);
    const raw = db.getRaw('large');
    assert.ok(raw.bytes.length > 50_000);
    assert.equal(JSON.parse(raw.bytes.toString('utf8')).rows.length, 5000);
  } finally {
    db.close();
  }
});

test('a raw read honours the namespace option', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('k', 'default-value');
    db.set('k', 'other-value', { namespace: 'other' });
    assert.equal(JSON.parse(db.getRaw('k').bytes.toString('utf8')), 'default-value');
    assert.equal(JSON.parse(db.getRaw('k', { namespace: 'other' }).bytes.toString('utf8')), 'other-value');
  } finally {
    db.close();
  }
});

test('a raw read counts in the metrics like a read', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('k', 1);
    const before = db.stats().metrics.counters.get || 0;
    db.getRaw('k');
    assert.equal(db.stats().metrics.counters.get, before + 1);
    assert.equal(db.stats().metrics.counters.hit > 0, true);
  } finally {
    db.close();
  }
});
