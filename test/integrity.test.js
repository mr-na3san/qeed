'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-integrity-'));

test('a healthy store verifies clean', () => {
  const db = new Qeed(':memory:', { audit: true });
  db.set('a', { one: 1 });
  db.set('b', 'two');
  const report = db.verify();
  assert.equal(report.ok, true);
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.problems.length, 0);
  assert.ok(report.checks.some((check) => check.name === 'sqlite.integrity_check' && check.ok));
  db.close();
});

test('a row with broken JSON is reported and can be quarantined', () => {
  const dir = tmp();
  const file = path.join(dir, 'broken.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('good', { ok: true });
  db.set('bad', { ok: false });
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('{not json'), 'bad');
  raw.close();
  db.cache.clear();
  const report = db.verify();
  assert.equal(report.ok, false);
  assert.deepEqual(report.problems.map((problem) => problem.key), ['bad']);
  const repair = db.repair();
  assert.equal(repair.removed, 1);
  assert.equal(repair.quarantined, 1);
  assert.equal(db.has('bad'), false);
  assert.equal(db.get('good').ok, true);
  const after = db.verify();
  assert.equal(after.ok, true);
  const raw2 = new BetterSqlite3(file, { readonly: true });
  const kept = raw2.prepare('SELECT reason FROM qeed_quarantine WHERE key = ?').get('bad');
  raw2.close();
  assert.equal(kept.reason, 'value');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a row with an unknown codec is reported', () => {
  const dir = tmp();
  const file = path.join(dir, 'codec.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', 1);
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed SET codec = 'lz4' WHERE key = ?").run('k');
  raw.close();
  db.cache.clear();
  const report = db.verify();
  assert.equal(report.ok, false);
  assert.equal(report.problems[0].type, 'codec');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('repair can rebuild the search index as it goes', () => {
  const dir = tmp();
  const file = path.join(dir, 'fts.sqlite');
  const db = new Qeed(file, { fts: true, autoSweep: false });
  db.set('a', 'findable text');
  db.set('b', 'broken text');
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('nope'), 'b');
  raw.prepare('DELETE FROM qeed_fts').run();
  raw.close();
  db.cache.clear();
  const repair = db.repair({ rebuildSearch: true });
  assert.equal(repair.removed, 1);
  assert.equal(repair.rebuiltSearch, 1);
  assert.equal(db.search('findable').length, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('repair refuses to throw away rows the current key cannot read', () => {
  const crypto = require('node:crypto');
  const dir = tmp();
  const file = path.join(dir, 'key.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(file, { encryptionKey: key, autoSweep: false });
  db.set('k', 'secret');
  db.close();
  const other = new Qeed(file, { encryptionKey: crypto.randomBytes(32), autoSweep: false });
  assert.throws(() => other.repair(), (error) => error.code === 'QEED_INTEGRITY');
  other.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the audit log chains every write and verifies', () => {
  const db = new Qeed(':memory:', { audit: true });
  db.set('a', 1);
  db.set('a', 2);
  db.delete('a');
  db.set('b', 3);
  const entries = db.audit.list(10);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].prev, '0'.repeat(64));
  assert.equal(entries[1].prev, entries[0].hash);
  const result = db.audit.verify();
  assert.equal(result.ok, true);
  assert.equal(result.checked, 4);
  db.close();
});

test('editing an audit row breaks the chain where it was edited', () => {
  const dir = tmp();
  const file = path.join(dir, 'audit.sqlite');
  const db = new Qeed(file, { audit: true, autoSweep: false });
  db.set('a', 1);
  db.set('b', 2);
  db.set('c', 3);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed_audit SET key = 'tampered' WHERE seq = 2").run();
  raw.close();
  const again = new Qeed(file, { audit: true, autoSweep: false });
  const result = again.audit.verify();
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 2);
  assert.throws(() => again.audit.assertIntact(), (error) => error.code === 'QEED_INTEGRITY');
  assert.equal(again.verify().ok, false);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deleting an audit row also breaks the chain', () => {
  const dir = tmp();
  const file = path.join(dir, 'audit2.sqlite');
  const db = new Qeed(file, { audit: true, autoSweep: false });
  db.set('a', 1);
  db.set('b', 2);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare('DELETE FROM qeed_audit WHERE seq = 1').run();
  raw.close();
  const again = new Qeed(file, { audit: true, autoSweep: false });
  assert.equal(again.audit.verify().ok, false);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the audit log is empty unless it is switched on', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.equal(db.audit.count(), 0);
  db.close();
});

test('pragma presets change the durability settings', () => {
  const fast = new Qeed(':memory:', { preset: 'fast' });
  const durable = new Qeed(':memory:', { preset: 'durable' });
  assert.equal(fast.options.synchronous, 'off');
  assert.equal(durable.options.synchronous, 'full');
  assert.equal(durable.options.busyTimeout, 10_000);
  fast.close();
  durable.close();
  assert.throws(() => new Qeed(':memory:', { preset: 'turbo' }), /preset/);
});

test('an explicit option beats the preset', () => {
  const db = new Qeed(':memory:', { preset: 'fast', synchronous: 'full' });
  assert.equal(db.options.synchronous, 'full');
  db.close();
});

test('a meta index is created, used and dropped', () => {
  const db = new Qeed(':memory:');
  db.set('a', { v: 1 }, { meta: { owner: 'ada' } });
  const created = db.createMetaIndex('owner');
  assert.equal(created.created, true);
  assert.equal(db.createMetaIndex('owner').created, false);
  const plan = db.database.db.prepare("EXPLAIN QUERY PLAN SELECT key FROM qeed WHERE json_extract(meta, '$.owner') = ?").all('ada');
  assert.ok(plan.some((row) => String(row.detail).includes(created.name)));
  assert.ok(db.indexes().some((index) => index.name === created.name));
  assert.equal(db.dropMetaIndex('owner'), true);
  assert.equal(db.dropMetaIndex('owner'), false);
  db.close();
});

test('a meta index needs a safe field name', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.createMetaIndex('meta); DROP TABLE qeed; --'), /Field/);
  assert.throws(() => db.createMetaIndex('__proto__'), /forbidden/);
  db.close();
});
