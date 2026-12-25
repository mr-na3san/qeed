'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-import-'));

function sourceFile(dir) {
  const source = new Qeed(':memory:');
  source.set('a', 'source-a');
  source.set('b', 'source-b');
  const file = path.join(dir, 'export.ndjson');
  source.export(file);
  source.close();
  return file;
}

test('the skip policy keeps the local value and adds the missing keys', () => {
  const dir = tmp();
  try {
    const db = new Qeed(':memory:');
    db.set('a', 'local-a');
    const report = db.import(sourceFile(dir), { policy: 'skip' });
    assert.equal(report.count, 1);
    assert.equal(report.skipped, 1);
    assert.equal(db.get('a'), 'local-a');
    assert.equal(db.get('b'), 'source-b');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the overwrite policy takes the imported value', () => {
  const dir = tmp();
  try {
    const db = new Qeed(':memory:');
    db.set('a', 'local-a');
    const report = db.import(sourceFile(dir), { policy: 'overwrite' });
    assert.equal(report.count, 2);
    assert.equal(db.get('a'), 'source-a');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the newer policy keeps a row that is newer than the imported one', () => {
  const dir = tmp();
  try {
    const file = sourceFile(dir);
    const db = new Qeed(':memory:');
    db.set('a', 'local-a');
    const report = db.import(file, { policy: 'newer' });
    assert.equal(report.count, 1);
    assert.equal(report.skipped, 1);
    assert.equal(db.get('a'), 'local-a', 'an older imported row replaced a newer local one');
    assert.equal(db.get('b'), 'source-b');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the newer policy takes an imported row that is newer than the local one', () => {
  const dir = tmp();
  try {
    const source = new Qeed(':memory:');
    const file = path.join(dir, 'later.ndjson');
    source.export(file);
    const db = new Qeed(':memory:');
    db.set('a', 'local-a');
    const started = Date.now();
    while (Date.now() - started < 5) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
    source.set('a', 'source-a-newer');
    source.export(file, { overwrite: true });
    source.close();
    const report = db.import(file, { policy: 'newer' });
    assert.equal(report.count, 1);
    assert.equal(db.get('a'), 'source-a-newer');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown policy is refused before anything is imported', () => {
  const dir = tmp();
  try {
    const db = new Qeed(':memory:');
    assert.throws(() => db.import(sourceFile(dir), { policy: 'merge' }), (error) => error.code === 'QEED_VALIDATION');
    assert.equal(db.stats().keys, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('overwrite false still behaves like the skip policy', () => {
  const dir = tmp();
  try {
    const db = new Qeed(':memory:');
    db.set('a', 'local-a');
    const report = db.import(sourceFile(dir), { overwrite: false });
    assert.equal(report.skipped, 1);
    assert.equal(db.get('a'), 'local-a');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('import refuses a row that breaks the key schema', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-import-schema-'));
  try {
    const file = path.join(dir, 'rows.ndjson');
    fs.writeFileSync(file, `${JSON.stringify({ namespace: 'default', key: 'user/abc', type: 'json', value: { name: 'Ada' } })}\n`);
    const db = new Qeed(':memory:');
    db.defineKeySchema('user/:id', { id: 'int' });
    assert.throws(() => db.import(file), (error) => error.code === 'QEED_VALIDATION');
    assert.equal(db.stats().keys, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('import refuses a row that breaks the value schema', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-import-value-'));
  try {
    const file = path.join(dir, 'rows.ndjson');
    fs.writeFileSync(file, `${JSON.stringify({ namespace: 'default', key: 'account/1', type: 'json', value: { balance: 'nope' } })}\n`);
    const db = new Qeed(':memory:');
    db.defineSchema('account/*', Qeed.shape({ balance: 'number' }));
    assert.throws(() => db.import(file), (error) => error.code === 'QEED_VALIDATION');
    assert.equal(db.stats().keys, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
