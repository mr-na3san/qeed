'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function rows(count) {
  const out = [];
  for (let index = 0; index < count; index += 1) out.push([`k${String(index).padStart(5, '0')}`, { index }]);
  return out;
}

test('bulkLoad writes every row in one transaction', () => {
  const db = new Qeed(':memory:');
  const report = db.bulkLoad(rows(2000));
  assert.equal(report.count, 2000);
  assert.equal(report.skipped, 0);
  assert.equal(report.mode, 'bulk');
  assert.equal(db.stats().keys, 2000);
  assert.deepEqual(db.get('k01999'), { index: 1999 });
});

test('bulkLoad takes pairs, records and a plain object', () => {
  const db = new Qeed(':memory:');
  db.bulkLoad([['a', 1], { key: 'b', value: 2, options: { ttl: 60000 } }]);
  db.bulkLoad({ c: 3 });
  assert.equal(db.get('a'), 1);
  assert.equal(db.get('b'), 2);
  assert.equal(db.get('c'), 3);
  assert.ok(db.inspect('b').expiresAt > Date.now());
});

test('bulkLoad keeps existing keys when overwrite is false and counts them', () => {
  const db = new Qeed(':memory:');
  db.set('kept', 'original');
  const report = db.bulkLoad([['kept', 'replacement'], ['fresh', 'new']], { overwrite: false });
  assert.equal(report.count, 1);
  assert.equal(report.skipped, 1);
  assert.equal(db.get('kept'), 'original');
  assert.equal(db.get('fresh'), 'new');
});

test('bulkLoad replaces existing keys by default and leaves createdAt alone', () => {
  const db = new Qeed(':memory:');
  db.set('key', { version: 1 });
  const before = db.inspect('key').createdAt;
  const report = db.bulkLoad([['key', { version: 2 }]]);
  assert.equal(report.count, 1);
  assert.deepEqual(db.get('key'), { version: 2 });
  assert.equal(db.inspect('key').createdAt, before);
});

test('a bulkLoad row that fails validation rolls the whole load back', () => {
  const db = new Qeed(':memory:');
  const entries = rows(50);
  entries.push([42, 'bad key']);
  assert.throws(() => db.bulkLoad(entries), (error) => error.code === 'QEED_INVALID_KEY');
  assert.equal(db.stats().keys, 0);
});

test('bulkLoad honours the namespace option and per-entry options', () => {
  const db = new Qeed(':memory:');
  db.bulkLoad([['a', 1]], { namespace: 'other' });
  db.bulkLoad([{ key: 'b', value: 2, options: { namespace: 'third' } }]);
  assert.equal(db.get('a', { namespace: 'other' }), 1);
  assert.equal(db.get('b', { namespace: 'third' }), 2);
  assert.equal(db.get('a'), undefined);
});

test('bulkLoad emits one bulk event for the load, not one per row', () => {
  const db = new Qeed(':memory:');
  const events = [];
  db.on('bulk', (event) => events.push(event));
  db.on('set', (event) => events.push(event));
  db.bulkLoad(rows(100));
  assert.equal(events.length, 1);
  assert.equal(events[0].count, 100);
  assert.equal(events[0].mode, 'bulk');
});

test('bulkLoad falls back to the exact path when a byte budget or history is on', () => {
  const budget = new Qeed(':memory:', { maxNamespaceBytes: 1000 });
  const report = budget.bulkLoad([['a', { x: 'y'.repeat(50) }]]);
  assert.equal(report.mode, 'set');
  assert.throws(() => budget.bulkLoad([['b', { x: 'y'.repeat(2000) }]]), (error) => error.code === 'QEED_WRITE');
  const history = new Qeed(':memory:', { history: true });
  history.set('key', { version: 1 });
  assert.equal(history.bulkLoad([['key', { version: 2 }]]).mode, 'set');
  assert.equal(history.history('key').length, 1);
});

test('bulkLoad clears a tombstone for the key it writes', () => {
  const db = new Qeed(':memory:');
  db.set('key', 'value');
  db.delete('key');
  assert.equal(db.tombstones().length, 1);
  db.bulkLoad([['key', 'again']]);
  assert.equal(db.tombstones().length, 0);
  assert.equal(db.get('key'), 'again');
});

test('bulkLoad keeps the search index current', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.bulkLoad([['one', { text: 'harbour light' }], ['two', { text: 'railway station' }]]);
  assert.deepEqual(db.search('harbour').map((hit) => hit.key), ['one']);
});

test('bulkLoad writes through to a file on disk and survives reopening', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-bulk-'));
  try {
    const file = path.join(dir, 'bulk.db');
    const db = new Qeed(file);
    db.bulkLoad(rows(500));
    db.close();
    const reopened = new Qeed(file);
    assert.equal(reopened.stats().keys, 500);
    assert.deepEqual(reopened.get('k00499'), { index: 499 });
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bulkLoad refuses bad input the way mset does', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.bulkLoad(5), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.bulkLoad([['only-key']]), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.bulkLoad([{ value: 1 }]), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.bulkLoad([['a', 1]], { ttl: -5 }), (error) => error.code === 'QEED_VALIDATION');
});

test('a read-only handle refuses bulkLoad', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-bulk-ro-'));
  try {
    const file = path.join(dir, 'ro.db');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.throws(() => reader.bulkLoad([['b', 2]]), (error) => error.code === 'QEED_READONLY');
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
