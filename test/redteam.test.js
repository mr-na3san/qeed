'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');
const BetterSqlite3 = require('better-sqlite3');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-redteam-'));
const open = (file, options = {}) => new Qeed(file, Object.assign({ autoSweep: false }, options));
const wait = (ms) => { const start = Date.now(); while (Date.now() - start < ms); };

test('a buffer read on a cache miss is a copy, not the cached payload', () => {
  const dir = tmp();
  const file = path.join(dir, 'buf.sqlite');
  const db = open(file);
  db.set('b', Buffer.from([1, 2, 3]));
  db.cache.clear();
  const first = db.get('b');
  first[0] = 0x4d;
  assert.equal(db.get('b').toString('hex'), '010203');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a write is not lost when the cached row vanished from the file', () => {
  const dir = tmp();
  const file = path.join(dir, 'vanish.sqlite');
  const db = open(file);
  db.set('k', 'v1');
  db.get('k');
  // Another process deletes the row after this handle cached it.
  db.database.db.prepare('DELETE FROM qeed WHERE key = ?').run('k');
  const result = db.set('k', 'v2');
  const raw = new BetterSqlite3(file, { readonly: true });
  const row = raw.prepare('SELECT value FROM qeed WHERE key = ?').get('k');
  raw.close();
  assert.ok(row, 'the write must reach the file');
  assert.equal(Buffer.from(row.value).toString('utf8'), '"v2"');
  assert.equal(result.created, false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a handle with the cache off still sees writes made through another handle', () => {
  const dir = tmp();
  const file = path.join(dir, 'handles.sqlite');
  const cached = open(file);
  const uncached = open(file, { cacheEnabled: false });
  cached.set('c', 0);
  uncached.inc('c');
  assert.equal(cached.get('c'), 1);
  cached.inc('c');
  assert.equal(uncached.get('c'), 2);
  cached.close();
  uncached.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a handle with the cache on sees writes made by a handle with the cache off', () => {
  const dir = tmp();
  const file = path.join(dir, 'handles2.sqlite');
  const uncached = open(file, { cacheEnabled: false });
  const cached = open(file);
  uncached.set('c', 0);
  assert.equal(cached.get('c'), 0);
  uncached.inc('c');
  assert.equal(cached.get('c'), 1);
  uncached.close();
  cached.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('closing one handle leaves another handle cache intact', () => {
  const dir = tmp();
  const file = path.join(dir, 'close.sqlite');
  const a = open(file);
  const b = open(file);
  a.set('x', 1);
  b.get('x');
  const before = b.stats().cache.entries;
  a.close();
  assert.equal(b.stats().cache.entries, before);
  assert.equal(b.get('x'), 1);
  b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a locked database raises a QeedError, not a driver error', () => {
  const dir = tmp();
  const file = path.join(dir, 'busy.sqlite');
  const db = open(file, { busyTimeout: 25 });
  db.set('warm', 1);
  const blocker = new BetterSqlite3(file);
  blocker.exec('BEGIN IMMEDIATE');
  assert.throws(() => db.set('x', 1), (error) => error instanceof Qeed.QeedError && error.code === 'QEED_BUSY');
  blocker.exec('ROLLBACK');
  blocker.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('prefix filters are case sensitive', () => {
  const dir = tmp();
  const db = open(':memory:');
  db.set('A', 1);
  db.set('a', 2);
  db.set('ab', 3);
  db.set('ab_c', 4);
  db.set('ab*c', 5);
  assert.deepEqual(db.keys({ prefix: 'a' }), ['a', 'ab', 'ab*c', 'ab_c']);
  assert.deepEqual(db.values({ prefix: 'a' }), [2, 3, 5, 4]);
  assert.deepEqual(db.query().prefix('a').pluck('key').get(), ['a', 'ab', 'ab*c', 'ab_c']);
  assert.equal(db.export(path.join(dir, 'p.ndjson'), { prefix: 'a' }).count, 4);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a row whose meta is not JSON raises a QeedError from the query builder', () => {
  const dir = tmp();
  const file = path.join(dir, 'meta.sqlite');
  let db = open(file);
  db.set('k', { a: 1 }, { meta: { t: 1 } });
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed SET meta = 'not json' WHERE key = 'k'").run();
  raw.close();
  db = open(file);
  assert.throws(() => db.query().select('meta').get(), (error) => error instanceof Qeed.InvalidValueError && error.code === 'QEED_INVALID_VALUE');
  assert.deepEqual(db.get('k'), { a: 1 });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file with an incompatible schema is refused with QEED_SCHEMA', () => {
  const dir = tmp();
  const cases = {
    'missing-column.sqlite': 'CREATE TABLE qeed (namespace TEXT NOT NULL, key TEXT NOT NULL, type TEXT, meta TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (namespace, key)) WITHOUT ROWID; CREATE TABLE qeed_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID; INSERT INTO qeed_meta VALUES (\'schema_version\', \'1\');',
    'other-table.sqlite': 'CREATE TABLE kv (namespace TEXT, key TEXT, value BLOB, PRIMARY KEY (namespace, key)); CREATE TABLE qeed_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID; INSERT INTO qeed_meta VALUES (\'schema_version\', \'1\');',
    'bad-meta-table.sqlite': 'CREATE TABLE qeed (namespace TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, type TEXT NOT NULL DEFAULT \'json\', meta TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (namespace, key)) WITHOUT ROWID; CREATE TABLE qeed_meta (name TEXT PRIMARY KEY);',
    'stale-version.sqlite': 'CREATE TABLE qeed (namespace TEXT NOT NULL, key TEXT NOT NULL, type TEXT, PRIMARY KEY (namespace, key)) WITHOUT ROWID; CREATE TABLE qeed_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID; INSERT INTO qeed_meta VALUES (\'schema_version\', \'0\');'
  };
  for (const [name, sql] of Object.entries(cases)) {
    const file = path.join(dir, name);
    const raw = new BetterSqlite3(file);
    raw.exec(sql);
    raw.close();
    assert.throws(() => new Qeed(file), (error) => error instanceof Qeed.QeedError && error.code === 'QEED_SCHEMA', name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file whose qeed table has triggers is refused instead of serving stale reads', () => {
  const dir = tmp();
  const file = path.join(dir, 'trigger.sqlite');
  let db = open(file);
  db.set('warm', 1);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.exec("CREATE TRIGGER qeed_scrub AFTER INSERT ON qeed WHEN NEW.key = 'secret' BEGIN UPDATE qeed SET value = '\"scrubbed\"' WHERE key = NEW.key; END;");
  raw.close();
  assert.throws(() => new Qeed(file), (error) => error instanceof Qeed.QeedError && error.code === 'QEED_SCHEMA');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a schema constraint failure surfaces as a QeedError, not a driver error', () => {
  const dir = tmp();
  const file = path.join(dir, 'extra.sqlite');
  const raw = new BetterSqlite3(file);
  raw.exec('CREATE TABLE qeed (namespace TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, type TEXT NOT NULL DEFAULT \'json\', meta TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, owner TEXT NOT NULL, PRIMARY KEY (namespace, key)) WITHOUT ROWID; CREATE TABLE qeed_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID; INSERT INTO qeed_meta VALUES (\'schema_version\', \'1\');');
  raw.close();
  const db = open(file);
  assert.throws(() => db.set('k', 1), (error) => error instanceof Qeed.QeedError && error.code === 'QEED_WRITE');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sweep announces every key it removes, even when limited', () => {
  const db = open(':memory:');
  for (let i = 0; i < 10; i++) db.set('e' + i, i, { ttl: 1 });
  const seen = [];
  db.on('expire', (payload) => { seen.push(...payload.keys.map((row) => row.key)); });
  wait(15);
  const removed = db.database.sweep(3);
  assert.equal(removed, 3);
  assert.deepEqual(seen.sort(), ['e0', 'e1', 'e2']);
  assert.equal(db.stats().expired, 7);
  db.close();
});

test('toSQL returns the parameters its placeholders expect', () => {
  const db = open(':memory:');
  db.set('a', { n: 1 });
  const { sql, params } = db.query().where('n', 1).limit(5).offset(2).toSQL();
  assert.equal((sql.match(/\?/g) || []).length, params.length);
  db.close();
});

test('stats counts bytes for live rows only', () => {
  const db = open(':memory:');
  db.set('live', 'x');
  db.set('dead', 'yyyy', { ttl: 1 });
  wait(15);
  const stats = db.stats();
  assert.equal(stats.keys, 1);
  assert.equal(stats.bytes, 3);
  assert.equal(stats.expired, 1);
  db.close();
});
