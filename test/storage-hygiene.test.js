'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-hygiene-'));

test('a secure delete overwrites the value before removing the row', () => {
  const dir = tmp();
  const file = path.join(dir, 'secure.sqlite');
  const db = new Qeed(file);
  try {
    const marker = 'SECRET-MARKER-VALUE';
    for (let index = 0; index < 50; index += 1) db.set(`filler${index}`, 'x'.repeat(50));
    db.optimize();
    db.vacuum();
    db.optimize();
    db.set('target', `${marker}-only-copy`);
    db.optimize();
    assert.ok(fs.readFileSync(file).includes(marker), 'the plain value was not in the file to begin with');
    db.delete('target', { secure: true });
    db.optimize();
    assert.equal(fs.readFileSync(file).includes(marker), false, 'the deleted value is still readable in the main file');
    if (fs.existsSync(`${file}-wal`)) {
      assert.equal(fs.readFileSync(`${file}-wal`).includes(marker), false, 'the deleted value is still readable in the write-ahead log');
    }
    assert.equal(db.get('target'), undefined);
    assert.equal(db.stats().keys, 50);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain delete still removes the row and reports it', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('k', 'v');
    assert.equal(db.delete('k'), true);
    assert.equal(db.get('k'), undefined);
    assert.equal(db.delete('k'), false);
  } finally {
    db.close();
  }
});

test('a secure delete of a missing key changes nothing', () => {
  const db = new Qeed(':memory:');
  try {
    assert.equal(db.delete('missing', { secure: true }), false);
    assert.deepEqual(db.tombstones(), []);
  } finally {
    db.close();
  }
});

test('a secure delete still records a tombstone and a history version', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'history.sqlite'), { history: true });
  try {
    db.set('k', 'v1');
    db.set('k', 'v2');
    db.delete('k', { secure: true });
    assert.equal(db.tombstones().length, 1);
    assert.ok(db.history('k').length >= 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('clearPrefix clears one family of keys and leaves the rest', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('user:1', 'a');
    db.set('user:2', 'b');
    db.set('order:1', 'c');
    db.get('user:1');
    db.get('user:2');
    db.get('order:1');
    assert.equal(db.cache.size, 3);
    assert.equal(db.cache.clearPrefix('user:'), 2);
    assert.equal(db.cache.size, 1);
    assert.equal(db.get('user:1'), 'a');
    assert.equal(db.get('order:1'), 'c');
  } finally {
    db.close();
  }
});

test('clearPrefix can be scoped to a namespace', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('a', 1);
    db.set('a', 2, { namespace: 'other' });
    db.get('a');
    db.get('a', { namespace: 'other' });
    assert.equal(db.cache.size, 2);
    assert.equal(db.cache.clearPrefix('a', { namespace: 'other' }), 1);
    assert.equal(db.cache.size, 1);
  } finally {
    db.close();
  }
});

test('clearPrefix refuses a prefix that is not a string', () => {
  const db = new Qeed(':memory:');
  try {
    assert.throws(() => db.cache.clearPrefix(7), (error) => error.code === 'QEED_CACHE');
  } finally {
    db.close();
  }
});

test('the cache reports hits and misses per namespace', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('a', 1, { namespace: 'one' });
    db.set('b', 2, { namespace: 'two' });
    db.get('a', { namespace: 'one' });
    db.get('a', { namespace: 'one' });
    db.get('b', { namespace: 'two' });
    db.get('missing', { namespace: 'two' });
    const namespaces = db.stats().cache.namespaces;
    assert.equal(namespaces.one.hits, 2);
    assert.equal(namespaces.one.misses, 0);
    assert.equal(namespaces.two.hits, 1);
    assert.equal(namespaces.two.misses, 1);
    assert.equal(namespaces.two.hitRate, 0.5);
  } finally {
    db.close();
  }
});

test('stats can redact the file path', () => {
  const dir = tmp();
  const file = path.join(dir, 'nested', 'app.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Qeed(file);
  try {
    assert.equal(db.stats().file, file);
    assert.equal(db.stats({ redact: true }).file, 'app.sqlite');
    assert.equal(db.stats({ redact: true }).keys, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a redacted in-memory stats keeps the memory marker', () => {
  const db = new Qeed(':memory:');
  try {
    assert.equal(db.stats({ redact: true }).file, ':memory:');
  } finally {
    db.close();
  }
});
