'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit3-'));

test('restoreTo refuses the same file spelled two ways and keeps the backup', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  const backup = path.join(dir, 'bak.sqlite');
  db.backup(backup);
  const link = path.join(dir, 'link.sqlite');
  fs.symlinkSync(backup, link);
  assert.throws(() => Qeed.restoreTo(link, backup, { overwrite: true }), /two different paths/, 'a symlink to the backup is the same file');
  const relative = path.relative(process.cwd(), backup);
  assert.throws(() => Qeed.restoreTo(relative, backup, { overwrite: true }), /two different paths/, 'a relative path is the same file');
  assert.equal(fs.existsSync(backup), true, 'the backup must survive a refused restore');
  const reopened = new Qeed(backup);
  assert.equal(reopened.get('a'), 1);
  reopened.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restoreTo leaves the old target in place when the backup is not a database', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  const target = path.join(dir, 'target.sqlite');
  const good = Qeed.restoreTo(path.join(dir, 'app.sqlite'), target);
  good.close();
  const junk = path.join(dir, 'junk.sqlite');
  fs.writeFileSync(junk, 'not a database');
  assert.throws(() => Qeed.restoreTo(junk, target, { overwrite: true }), (error) => error.code === 'QEED_BACKUP');
  const still = new Qeed(target);
  assert.equal(still.get('a'), 1, 'the target was not touched');
  still.close();
  assert.equal(fs.existsSync(`${target}.restoring`), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a dump of an encrypted database replays and opens with the same passphrase', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'), { encryptionKey: 'a-strong-passphrase' });
  db.set('secret', { n: 1 });
  const dump = path.join(dir, 'dump.sql');
  db.dump(dump);
  const rebuilt = path.join(dir, 'rebuilt.sqlite');
  const raw = new BetterSqlite3(rebuilt);
  raw.exec(fs.readFileSync(dump, 'utf8'));
  raw.close();
  const copy = new Qeed(rebuilt, { encryptionKey: 'a-strong-passphrase' });
  assert.deepEqual(copy.get('secret'), { n: 1 });
  copy.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reopen refuses an in-memory handle instead of returning an empty database', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.throws(() => Qeed.reopen(db), (error) => error.code === 'QEED_UNSUPPORTED');
  assert.equal(db.get('a'), 1, 'the refused handle is left open and working');
  db.close();
});

test('refresh sees a write made between opening the handle and the first call', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1);
  const follower = new Qeed(file, { readonly: true });
  writer.set('a', 2);
  assert.equal(follower.refresh(), true, 'the first refresh must see a write made after open');
  assert.equal(follower.get('a'), 2);
  follower.close();
  writer.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('exportCSV writes every namespace unless one is named', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  db.set('c', 3, { namespace: 'third' });
  const all = path.join(dir, 'all.csv');
  assert.equal(db.exportCSV(all).rows, 3);
  const body = fs.readFileSync(all, 'utf8');
  assert.ok(body.includes('a,default'));
  assert.ok(body.includes('b,other'));
  assert.ok(body.includes('c,third'));
  const one = path.join(dir, 'one.csv');
  assert.equal(db.exportCSV(one, { namespace: 'other' }).rows, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a sharded first() answers from a bounded scan past the paging ceiling', () => {
  const dir = tmp();
  const sharded = Qeed.sharded([path.join(dir, 'one.sqlite')]);
  for (let index = 0; index < 12_000; index += 1) sharded.set(`k:${String(index).padStart(5, '0')}`, index);
  const row = sharded.query().first();
  assert.ok(row, 'first() must answer without the ceiling');
  assert.equal(row.key, 'k:00000');
  const sorted = sharded.query().sort('key', 'desc').first();
  assert.equal(sorted.key, 'k:11999');
  assert.throws(() => sharded.query().get(), (error) => error.code === 'QEED_QUERY');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('updateAll leaves a row that is not an object alone', () => {
  const db = new Qeed(':memory:');
  db.set('object', { n: 1 });
  db.set('number', 7);
  db.set('blob', Buffer.from('bytes'));
  db.set('text', 'plain');
  assert.equal(db.query().updateAll({ f: 1 }), 1);
  assert.deepEqual(db.get('object'), { n: 1, f: 1 });
  assert.equal(db.get('number'), 7);
  assert.deepEqual(db.get('blob'), Buffer.from('bytes'));
  assert.equal(db.get('text'), 'plain');
  db.close();
});

test('advice returns one verdict, not two that contradict each other', () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  db.set('kept', 1);
  for (let index = 0; index < 50; index += 1) db.set(`gone:${index}`, index, { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  const report = db.advice();
  const actions = report.recommendations.map((entry) => entry.action);
  assert.equal(actions.includes('sweep'), true);
  assert.equal(actions.includes('none'), false);
  db.close();
});

test('restore brings the database back when the live file is gone', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', { n: 1 });
  const backup = path.join(dir, 'bak.sqlite');
  db.backup(backup);
  fs.rmSync(file, { force: true });
  const result = db.restore(backup);
  assert.equal(result.verified, true);
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(db.get('a'), { n: 1 });
  assert.equal(db.stats().keys, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed restoreTo leaves no staging file behind', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  const target = path.join(dir, 'taken.sqlite');
  const first = Qeed.restoreTo(path.join(dir, 'app.sqlite'), target);
  first.close();
  assert.throws(() => Qeed.restoreTo(path.join(dir, 'app.sqlite'), target), (error) => error.code === 'QEED_BACKUP');
  assert.equal(fs.existsSync(`${target}.restoring`), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
