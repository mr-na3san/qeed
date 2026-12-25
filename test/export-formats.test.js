'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-export-'));

test('exportCSV writes a header and one row per key, quoting what needs it', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', { note: 'plain' });
  db.set('b', { note: 'has, a comma' });
  db.set('c', 'line\nbreak');
  const target = path.join(dir, 'out.csv');
  const report = db.exportCSV(target);
  assert.equal(report.rows, 3);
  const lines = fs.readFileSync(target, 'utf8').trim().split('\n');
  assert.equal(lines[0], 'key,namespace,type,updated_at,expires_at,value');
  assert.equal(lines.length, 4);
  assert.ok(lines[2].includes('"has, a comma"'));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('exportCSV can be scoped to one namespace', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  const target = path.join(dir, 'other.csv');
  assert.equal(db.exportCSV(target, { namespace: 'other' }).rows, 1);
  const body = fs.readFileSync(target, 'utf8');
  assert.ok(body.includes('b,other'));
  assert.equal(body.includes('a,default'), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dump writes a SQL script that rebuilds the database', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', { n: 1 });
  db.set('blob', Buffer.from('bytes'));
  db.set('b', 'plain', { namespace: 'other', meta: { tier: 'gold' } });
  const target = path.join(dir, 'dump.sql');
  const report = db.dump(target);
  assert.ok(report.rows >= 3);
  assert.ok(report.statements > 0);
  const rebuilt = path.join(dir, 'rebuilt.sqlite');
  const copy = new BetterSqlite3(rebuilt);
  copy.exec(fs.readFileSync(target, 'utf8'));
  copy.close();
  const reopened = new Qeed(rebuilt);
  assert.deepEqual(reopened.get('a'), { n: 1 });
  assert.deepEqual(reopened.get('blob'), Buffer.from('bytes'));
  assert.equal(reopened.get('b', { namespace: 'other' }), 'plain');
  assert.deepEqual(reopened.getMeta('b', { namespace: 'other' }), { tier: 'gold' });
  reopened.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('exportSchema writes the tables and the meta rows but no values', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', { secret: 'value' });
  const target = path.join(dir, 'schema.sql');
  const report = db.exportSchema(target);
  assert.ok(report.tables >= 1);
  const body = fs.readFileSync(target, 'utf8');
  assert.ok(body.includes('CREATE TABLE'));
  assert.equal(body.includes('secret'), false);
  const rebuilt = path.join(dir, 'empty.sqlite');
  const copy = new BetterSqlite3(rebuilt);
  copy.exec(body);
  copy.close();
  const reopened = new Qeed(rebuilt);
  assert.equal(reopened.get('a'), undefined);
  assert.equal(reopened.database.schemaVersion, db.database.schemaVersion);
  reopened.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the export calls refuse a bad destination and a closed handle', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  assert.throws(() => db.exportCSV(''), /destination path/);
  assert.throws(() => db.dump(''), /destination path/);
  assert.throws(() => db.exportSchema(''), /destination path/);
  db.close();
  assert.throws(() => db.exportCSV(path.join(dir, 'x.csv')));
});

test('reopen returns a working handle on the same file and closes the old one', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const first = new Qeed(file);
  first.set('a', 1);
  const second = Qeed.reopen(first);
  assert.equal(second.get('a'), 1);
  assert.throws(() => first.get('a'), (error) => error.code === 'QEED_CLOSED');
  second.set('b', 2);
  assert.equal(second.get('b'), 2);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reopen keeps the options it was opened with', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const first = new Qeed(file, { namespace: 'work' });
  first.set('a', 1);
  const second = Qeed.reopen(first);
  assert.equal(second.namespace, 'work');
  assert.equal(second.get('a'), 1);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reopen rejects something that is not a handle', () => {
  assert.throws(() => Qeed.reopen(null), /needs an open handle/);
  assert.throws(() => Qeed.reopen({}), /needs an open handle/);
});
