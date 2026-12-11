'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-backup-'));
}

test('backup writes a verified copy', () => {
  const dir = tempDir();
  const db = new Qeed(path.join(dir, 'live.sqlite'));
  db.set('a', { n: 1 });
  const result = db.backup(path.join(dir, 'copy.sqlite'));
  assert.equal(result.verified, true);
  assert.equal(result.schemaVersion, 1);
  assert.ok(result.size > 0);
  assert.ok(fs.existsSync(result.path));
  db.close();
  const copy = new Qeed(path.join(dir, 'copy.sqlite'));
  assert.deepEqual(copy.get('a'), { n: 1 });
  copy.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('backup refuses to overwrite unless asked', () => {
  const dir = tempDir();
  const db = new Qeed(path.join(dir, 'live.sqlite'));
  const target = path.join(dir, 'copy.sqlite');
  db.backup(target);
  assert.throws(() => db.backup(target), Qeed.BackupError);
  assert.equal(db.backup(target, { overwrite: true }).verified, true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('in-memory databases cannot be backed up', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.backup('/tmp/never.sqlite'), Qeed.BackupError);
  db.close();
});

test('restore replaces the current data', () => {
  const dir = tempDir();
  const file = path.join(dir, 'live.sqlite');
  const db = new Qeed(file);
  db.set('a', 1);
  const backupPath = path.join(dir, 'copy.sqlite');
  db.backup(backupPath);
  db.set('b', 2);
  db.delete('a');
  const result = db.restore(backupPath);
  assert.equal(result.verified, true);
  assert.equal(db.get('a'), 1);
  assert.equal(db.has('b'), false);
  db.set('c', 3);
  assert.equal(db.get('c'), 3);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restore rejects a corrupt file', () => {
  const dir = tempDir();
  const db = new Qeed(path.join(dir, 'live.sqlite'));
  const bad = path.join(dir, 'bad.sqlite');
  fs.writeFileSync(bad, 'this is not a database');
  assert.throws(() => db.restore(bad), Qeed.BackupError);
  assert.throws(() => db.restore(path.join(dir, 'missing.sqlite')), Qeed.BackupError);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export and import round trip every type', () => {
  const dir = tempDir();
  const db = new Qeed(path.join(dir, 'live.sqlite'), { namespace: 'app' });
  db.set('json', { a: 1, nested: { b: [1, 2] } });
  db.set('buffer', Buffer.from('bytes'));
  db.set('meta', { m: true }, { meta: { source: 'test' } });
  db.set('future', 1, { ttl: 60_000 });
  db.set('other', 2, { namespace: 'second' });
  const exported = db.export(path.join(dir, 'dump.ndjson'));
  assert.equal(exported.count, 5);
  db.clear({ all: true });
  const imported = db.import(path.join(dir, 'dump.ndjson'));
  assert.equal(imported.count, 5);
  assert.equal(imported.skipped, 0);
  assert.deepEqual(db.get('json'), { a: 1, nested: { b: [1, 2] } });
  assert.equal(db.get('buffer').toString(), 'bytes');
  assert.deepEqual(db.get('other', { namespace: 'second' }), 2);
  assert.ok(db.get('future', { namespace: 'app' }));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('import can skip existing keys', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  const source = path.join(dir, 'dump.ndjson');
  fs.writeFileSync(source, `${JSON.stringify({ namespace: 'default', key: 'a', type: 'json', value: 1 })}\n`);
  db.set('a', 99);
  const result = db.import(source, { overwrite: false });
  assert.equal(result.count, 0);
  assert.equal(result.skipped, 1);
  assert.equal(db.get('a'), 99);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('import can force a target namespace', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  const source = path.join(dir, 'dump.ndjson');
  fs.writeFileSync(source, `${JSON.stringify({ namespace: 'old', key: 'a', type: 'json', value: 1 })}\n`);
  db.import(source, { namespace: 'fresh' });
  assert.equal(db.get('a', { namespace: 'fresh' }), 1);
  assert.equal(db.has('a', { namespace: 'old' }), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('import rolls back the whole file when a line is invalid', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  const source = path.join(dir, 'broken.ndjson');
  fs.writeFileSync(source, [
    JSON.stringify({ namespace: 'default', key: 'good', type: 'json', value: 1 }),
    'not json at all'
  ].join('\n'));
  assert.throws(() => db.import(source), Qeed.ValidationError);
  assert.equal(db.has('good'), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('import skips rows that already expired', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  const source = path.join(dir, 'old.ndjson');
  fs.writeFileSync(source, `${JSON.stringify({ namespace: 'default', key: 'a', type: 'json', value: 1, expiresAt: Date.now() - 1000 })}\n`);
  const result = db.import(source);
  assert.equal(result.count, 0);
  assert.equal(result.skipped, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export refuses to overwrite unless asked', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const target = path.join(dir, 'dump.ndjson');
  db.export(target);
  assert.throws(() => db.export(target), Qeed.ValidationError);
  assert.equal(db.export(target, { overwrite: true }).count, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export filters by namespace and prefix', () => {
  const dir = tempDir();
  const db = new Qeed(':memory:');
  db.set('a:1', 1);
  db.set('a:2', 2);
  db.set('b:1', 3);
  db.set('c:1', 4, { namespace: 'other' });
  assert.equal(db.export(path.join(dir, 'one.ndjson'), { prefix: 'a:' }).count, 2);
  assert.equal(db.export(path.join(dir, 'two.ndjson'), { namespace: 'other' }).count, 1);
  assert.equal(db.export(path.join(dir, 'all.ndjson')).count, 4);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
