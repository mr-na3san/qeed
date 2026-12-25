'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const pragma = (db) => db.database.db.pragma('temp_store', { simple: true });

test('tempStore sets the pragma SQLite actually reads', () => {
  const db = new Qeed(':memory:', { tempStore: 'memory' });
  assert.equal(pragma(db), 2);
  db.close();
});

test('file and default are the other two values', () => {
  const file = new Qeed(':memory:', { tempStore: 'file' });
  assert.equal(pragma(file), 1);
  file.close();
  const standard = new Qeed(':memory:');
  assert.equal(pragma(standard), 0);
  standard.close();
});

test('a file handle keeps the setting, not just an in-memory one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-temp-'));
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'), { tempStore: 'memory' });
    assert.equal(pragma(db), 2);
    db.set('a', 1);
    assert.equal(db.get('a'), 1);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a read-only handle gets the setting too, since it changes no data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-temp-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true, tempStore: 'memory' });
    assert.equal(pragma(reader), 2);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown value is refused', () => {
  assert.throws(() => new Qeed(':memory:', { tempStore: 'ram' }), /tempStore must be default, file or memory/);
  assert.throws(() => new Qeed(':memory:', { tempStore: true }), /tempStore/);
});
