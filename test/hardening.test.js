'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-hardening-'));
const open = (file, options = {}) => new Qeed(file, Object.assign({ autoSweep: false }, options));
const wait = (ms) => { const start = Date.now(); while (Date.now() - start < ms); };

test('read-only handle reads an expired row as missing instead of writing', () => {
  const dir = tmp();
  const file = path.join(dir, 'ro.sqlite');
  const writer = open(file);
  writer.set('k', 1, { ttl: 5 });
  writer.close();
  const reader = open(file, { readonly: true });
  wait(15);
  assert.equal(reader.get('k'), undefined);
  assert.equal(reader.has('k'), false);
  assert.equal(reader.keys().length, 0);
  reader.close();
});

test('a buffer read from the cache is a copy, not the cached payload', () => {
  const db = open(':memory:');
  db.set('k', Buffer.from([1, 2, 3]));
  const first = db.get('k');
  first[0] = 0xff;
  assert.equal(db.get('k').toString('hex'), '010203');
});

test('non-finite numbers and unrepresentable values are rejected, not silently nulled', () => {
  const db = open(':memory:');
  for (const value of [NaN, Infinity, -Infinity, { a: NaN }, [Infinity]]) {
    assert.throws(() => db.set('k', value), Qeed.InvalidValueError);
  }
  assert.throws(() => db.set('k', { a: undefined }), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', [undefined]), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', { a: () => 1 }), Qeed.InvalidValueError);
  assert.throws(() => db.set('k', new Date(NaN)), Qeed.InvalidValueError);
  assert.equal(db.get('k'), undefined);
});

test('a watch pattern full of stars cannot hang the writer', () => {
  const db = open(':memory:');
  let hits = 0;
  db.watch('*'.repeat(40), () => { hits += 1; });
  db.watch(`${'a'.repeat(10)}${'*'.repeat(30)}b`, () => { hits += 1; });
  const started = Date.now();
  db.set('a'.repeat(500), 1);
  const elapsed = Date.now() - started;
  assert.equal(hits, 1);
  assert.ok(elapsed < 1000, `watch matching took ${elapsed}ms`);
});

test('watch keeps glob semantics for *, ? and literal metacharacters', () => {
  const db = open(':memory:');
  const seen = [];
  db.watch('user:*', (p) => seen.push(p.key));
  db.watch('a?c', (p) => seen.push(p.key));
  db.watch('a.b(c)[d]', (p) => seen.push(p.key));
  db.set('user:1', 1);
  db.set('abc', 1);
  db.set('ac', 1);
  db.set('abbc', 1);
  db.set('a.b(c)[d]', 1);
  db.set('aXbXcXd', 1);
  assert.deepEqual(seen, ['user:1', 'abc', 'a.b(c)[d]']);
});

test('watch patterns are capped so a huge pattern is refused', () => {
  const db = open(':memory:');
  assert.throws(() => db.watch('*'.repeat(2000), () => {}), Qeed.ValidationError);
});

test('in() rejects non-primitive values and oversized lists', () => {
  const db = open(':memory:');
  db.set('a', { n: 1 });
  assert.throws(() => db.query().where('n', 'in', [{}]), Qeed.QueryError);
  assert.throws(() => db.query().where('n', 'in', [Buffer.from('a')]), Qeed.QueryError);
  assert.throws(() => db.query().where('n', 'in', [NaN]), Qeed.QueryError);
  assert.throws(() => db.query().where('n', 'in', new Array(40000).fill(0)), Qeed.QueryError);
  assert.equal(db.query().where('n', 'in', new Array(10000).fill(0).map((_, i) => i)).count(), 1);
  assert.equal(db.query().where('n', 'in', [1, '1', null, true]).count(), 1);
});

test('between() rejects non-primitive bounds', () => {
  const db = open(':memory:');
  db.set('a', { n: 1 });
  assert.throws(() => db.query().where('n', 'between', [{}, {}]), Qeed.QueryError);
});

test('comparing with null asks for isNull instead of matching nothing', () => {
  const db = open(':memory:');
  db.set('a', { x: null });
  db.set('b', {});
  assert.throws(() => db.query().where('x', 'eq', null), Qeed.QueryError);
  assert.throws(() => db.query().where('x', null), Qeed.QueryError);
  assert.deepEqual(db.query().where('x', 'isNull').get().map((r) => r.key), ['a', 'b']);
});

test('export refuses a directory and never leaks the path', () => {
  const dir = tmp();
  const db = open(':memory:');
  db.set('a', 1);
  try {
    db.export(dir, { overwrite: true });
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(error instanceof Qeed.ValidationError);
    assert.ok(!String(error.message).includes(dir));
    assert.ok(!/EISDIR|SystemError/.test(error.message));
  }
});

test('export wraps filesystem failures without exposing the path', () => {
  const db = open(':memory:');
  db.set('a', 1);
  try {
    db.export('/proc/1/never.ndjson', { overwrite: true });
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(error instanceof Qeed.ValidationError);
    assert.ok(!/ENOENT|EACCES/.test(error.message));
    assert.ok(!error.message.includes('/proc/1'));
  }
});

test('a failed export leaves no partial file behind', () => {
  const dir = tmp();
  const file = path.join(dir, 'out.ndjson');
  const db = open(path.join(dir, 'db.sqlite'));
  db.set('good', 1);
  db.database.db
    .prepare('INSERT INTO qeed (namespace, key, value, type, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('default', 'bad', Buffer.from('{not json'), 'json', null, null, 1, 1);
  assert.throws(() => db.export(file, { overwrite: true }), Qeed.InvalidValueError);
  assert.equal(fs.existsSync(file), false);
  db.close();
});

test('import rejects an invalid base64 buffer instead of storing garbage', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.ndjson');
  fs.writeFileSync(file, '{"namespace":"default","key":"a","type":"buffer","value":"!!!notbase64!!!"}\n');
  const db = open(':memory:');
  assert.throws(() => db.import(file), Qeed.ValidationError);
  assert.equal(db.get('a'), undefined);
});

test('import rejects an invalid expiresAt instead of never expiring', () => {
  const dir = tmp();
  const db = open(':memory:');
  const rows = ['"123"', '1.5', 'NaN', '{}', 'true'];
  rows.forEach((literal, index) => {
    const file = path.join(dir, `bad-${index}.ndjson`);
    fs.writeFileSync(file, `{"namespace":"default","key":"a","value":1,"expiresAt":${literal}}\n`);
    assert.throws(() => db.import(file), Qeed.ValidationError);
  });
});

test('import rejects an unknown row type', () => {
  const dir = tmp();
  const file = path.join(dir, 'type.ndjson');
  fs.writeFileSync(file, '{"namespace":"default","key":"a","type":"xml","value":1}\n');
  assert.throws(() => open(':memory:').import(file), Qeed.ValidationError);
});

test('import keeps a multi-byte character split across the read buffer', () => {
  const dir = tmp();
  const file = path.join(dir, 'utf8.ndjson');
  const prefix = '{"namespace":"default","key":"a","value":"';
  const value = `${'a'.repeat(64 * 1024 - prefix.length - 1)}€tail`;
  fs.writeFileSync(file, `${JSON.stringify({ namespace: 'default', key: 'a', value })}\n`);
  const db = open(':memory:');
  db.import(file);
  const stored = db.get('a');
  assert.equal(stored.length, value.length);
  assert.equal(stored, value);
  assert.ok(!stored.includes('\ufffd'));
});

test('opening a corrupt file fails with a Qeed error, not SQLite internals', () => {
  const dir = tmp();
  const file = path.join(dir, 'corrupt.sqlite');
  fs.writeFileSync(file, 'not a database'.repeat(100));
  try {
    open(file);
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(error instanceof Qeed.QeedError);
    assert.equal(error.code, 'QEED_OPEN');
    assert.ok(!/SQLITE|sqlite3|not a database/i.test(error.message));
    assert.ok(!error.message.includes(dir));
  }
});

test('opening a directory fails with a Qeed error', () => {
  const dir = tmp();
  assert.throws(() => open(dir), (error) => error.code === 'QEED_OPEN');
});

test('vacuum inside a transaction raises a Qeed error', () => {
  const db = open(':memory:');
  assert.throws(() => db.transaction(() => db.vacuum()), Qeed.QeedError);
});

test('sweeping and querying after close report a closed database', () => {
  const db = open(':memory:');
  db.set('a', 1);
  const query = db.query();
  db.close();
  assert.throws(() => db.database.sweep(), (error) => error.code === 'QEED_CLOSED');
  assert.throws(() => query.get(), (error) => error.code === 'QEED_CLOSED');
});

test('an error listener that throws does not break the write that reported it', () => {
  const db = open(':memory:');
  db.on('error', () => { throw new Error('handler boom'); });
  db.on('set', () => { throw new Error('listener boom'); });
  db.set('a', 1);
  assert.equal(db.get('a'), 1);
});

test('first() does not shrink the builder limit', () => {
  const db = open(':memory:');
  for (let i = 0; i < 5; i += 1) db.set(`k${i}`, i);
  const query = db.query();
  assert.equal(query.first().key, 'k0');
  assert.equal(query.get().length, 5);
});

test('ttl beyond the exact timestamp range is rejected', () => {
  const db = open(':memory:');
  assert.throws(() => db.set('k', 1, { ttl: Number.MAX_SAFE_INTEGER }), Qeed.ValidationError);
  assert.equal(db.set('k', 1, { ttl: 8.64e15 }).expiresAt > Date.now(), true);
});

test('merge into a non-object value is refused', () => {
  const db = open(':memory:');
  db.set('arr', [1, 2]);
  db.set('str', 'text');
  assert.throws(() => db.merge('arr', { a: 1 }), Qeed.InvalidValueError);
  assert.throws(() => db.merge('str', { a: 1 }), Qeed.InvalidValueError);
  assert.deepEqual(db.get('arr'), [1, 2]);
});

test('inc refuses to leave the safe integer range', () => {
  const db = open(':memory:');
  db.set('c', Number.MAX_SAFE_INTEGER);
  assert.throws(() => db.inc('c'), Qeed.InvalidValueError);
  assert.equal(db.get('c'), Number.MAX_SAFE_INTEGER);
});

test('a handle with the cache disabled does not join a shared enabled cache', () => {
  const dir = tmp();
  const file = path.join(dir, 'cache.sqlite');
  const a = open(file);
  const b = open(file, { cacheEnabled: false });
  a.set('k', 1);
  b.get('k');
  a.set('k', 2);
  assert.equal(b.cache.enabled, false);
  assert.equal(b.cache.size, 0);
  a.close();
  b.close();
});

test('a failed restore leaves the handle usable', () => {
  const dir = tmp();
  const file = path.join(dir, 'db.sqlite');
  const db = open(file);
  db.set('a', 1);
  const bad = path.join(dir, 'bad.sqlite');
  fs.writeFileSync(bad, 'junk'.repeat(200));
  assert.throws(() => db.restore(bad), Qeed.BackupError);
  assert.equal(db.get('a'), 1);
  db.close();
});

test('backup and export still refuse to overwrite by default', () => {
  const dir = tmp();
  const file = path.join(dir, 'db.sqlite');
  const db = open(file);
  db.set('a', 1);
  const target = path.join(dir, 'copy.sqlite');
  db.backup(target);
  assert.throws(() => db.backup(target), Qeed.BackupError);
  const ndjson = path.join(dir, 'rows.ndjson');
  db.export(ndjson);
  assert.throws(() => db.export(ndjson), Qeed.ValidationError);
  db.close();
});

test('export and import round trip buffers, unicode and meta', () => {
  const dir = tmp();
  const file = path.join(dir, 'rows.ndjson');
  const db = open(':memory:');
  db.set('buf', Buffer.from([0, 255, 128]));
  db.set('text', { '🔥': 'é', nested: [1, null, true] }, { meta: { tag: 'x' } });
  db.export(file);
  const other = open(':memory:');
  const report = other.import(file);
  assert.equal(report.count, 2);
  assert.equal(other.get('buf').toString('hex'), '00ff80');
  assert.deepEqual(other.get('text'), { '🔥': 'é', nested: [1, null, true] });
  assert.deepEqual(other.query().where('key', 'text').pluck('meta').get(), [{ tag: 'x' }]);
});
