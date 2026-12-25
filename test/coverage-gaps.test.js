const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cov-'));

test('backup refuses a bad destination and an in-memory handle', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.backup(''), (error) => error.code === 'QEED_BACKUP');
  assert.throws(() => db.backup(7), (error) => error.code === 'QEED_BACKUP');
  assert.throws(() => db.backup('/tmp/never.sqlite'), /In-memory databases cannot be backed up/);
  db.close();
});

test('backup under a path that is a file fails and leaves nothing behind', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    db.set('a', 1);
    const target = path.join(file, 'copy.sqlite');
    assert.throws(() => db.backup(target), (error) => error.code === 'QEED_BACKUP');
    assert.equal(fs.existsSync(target), false);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restore refuses a bad source, an in-memory handle and a directory', () => {
  const dir = tmp();
  try {
    const memory = new Qeed(':memory:');
    assert.throws(() => memory.restore(''), (error) => error.code === 'QEED_BACKUP');
    assert.throws(() => memory.restore(path.join(dir, 'x.sqlite')), /In-memory databases cannot be restored/);
    memory.close();
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    db.set('a', 1);
    assert.throws(() => db.restore(path.join(dir, 'nothing.sqlite')), (error) => error.code === 'QEED_BACKUP');
    assert.throws(() => db.restore(dir), (error) => error.code === 'QEED_BACKUP');
    assert.equal(db.get('a'), 1);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restore from a copy replaces the live data', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const copy = path.join(dir, 'copy.sqlite');
    const db = new Qeed(file);
    db.set('a', 1);
    db.backup(copy);
    db.set('b', 2);
    db.restore(copy);
    assert.equal(db.get('b'), undefined);
    assert.equal(db.get('a'), 1);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('history keeps versions, reverts one, and prunes to the limit', () => {
  const db = new Qeed(':memory:', { history: true, historyMaxVersions: 2 });
  db.set('k', 1);
  db.set('k', 2);
  db.set('k', 3);
  const versions = db.history('k');
  assert.equal(versions.length, 2);
  assert.deepEqual(versions.map((row) => row.value), [2, 1]);
  assert.equal(db.revert('k'), true);
  assert.equal(db.get('k'), 2);
  assert.equal(db.revert('k', { seq: 9999 }), false);
  assert.equal(db.get('k'), 2);
  db.set('gone', 1);
  db.set('gone', 2);
  db.delete('gone');
  assert.equal(db.history('gone').length >= 1, true);
  db.close();
});

test('integrity repair quarantines a row it cannot read and reports it', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    db.set('good', { a: 1 });
    db.set('bad', { a: 2 });
    db.close();
    const raw = require('better-sqlite3')(file);
    raw.prepare("UPDATE qeed SET value = 'not json' WHERE key = 'bad'").run();
    raw.close();
    const reopened = new Qeed(file);
    const report = reopened.verify();
    assert.equal(report.ok, false);
    assert.ok(report.problems.length >= 1);
    const repaired = reopened.repair();
    assert.ok(repaired.quarantined >= 1);
    assert.deepEqual(reopened.get('good'), { a: 1 });
    assert.equal(reopened.get('bad'), undefined);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a lock that expired cannot be renewed and a second holder can take it', () => {
  const db = new Qeed(':memory:');
  const first = db.acquireLock('job', { ttl: 1 });
  assert.ok(first && first.token);
  const wait = Date.now() + 5;
  while (Date.now() < wait) { /* the ttl is milliseconds */ }
  assert.equal(db.renewLock('job', 'not-the-token', 1000), null);
  const second = db.acquireLock('job', { ttl: 1000 });
  assert.ok(second && second.token !== first.token);
  db.releaseLock('job', second.token);
  assert.equal(db.releaseLock('job', 'no-such-token'), false);
  assert.equal(db.renewLock('job', second.token, 1000), null);
  db.close();
});

test('a search index can be rebuilt and reports what it indexed', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.set('note:1', { text: 'the quick brown fox' });
  assert.equal(db.search('fox').length, 1);
  const report = db.rebuildSearchIndex();
  assert.ok(report.indexed >= 1);
  assert.equal(db.search('fox').length, 1);
  assert.throws(() => db.search(''), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('an audit chain that was edited fails verification', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file, { audit: true });
    db.set('a', 1);
    db.set('b', 2);
    assert.equal(db.audit.verify().ok, true);
    db.close();
    const raw = require('better-sqlite3')(file);
    raw.prepare('UPDATE qeed_audit SET hash = ? WHERE seq = 1').run('0'.repeat(64));
    raw.close();
    const reopened = new Qeed(file, { audit: true });
    const report = reopened.audit.verify();
    assert.equal(report.ok, false);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a sharded store rebalances into a new set of files and keeps every key', () => {
  const dir = tmp();
  try {
    const source = [path.join(dir, 'one.sqlite'), path.join(dir, 'two.sqlite')];
    const target = [path.join(dir, 'three.sqlite'), path.join(dir, 'four.sqlite'), path.join(dir, 'five.sqlite')];
    const sharded = Qeed.sharded(source);
    for (let index = 0; index < 50; index += 1) sharded.set(`user:${index}`, { index });
    const report = sharded.rebalance(target);
    assert.equal(report.keys, 50);
    assert.equal(report.written, 50);
    const moved = Qeed.sharded(target);
    assert.equal(moved.get('user:7').index, 7);
    assert.equal(moved.keys().length, 50);
    assert.equal(sharded.keys().length, 50, 'the source keeps its data; the swap is yours');
    moved.close();
    sharded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a value the serializer refuses is refused with a code, not a crash', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('k', () => 1), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.set('k', Symbol('x')), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => db.set('k', 10n), (error) => error.code === 'QEED_INVALID_VALUE');
  const circular = {};
  circular.self = circular;
  assert.throws(() => db.set('k', circular), (error) => error.code === 'QEED_INVALID_VALUE');
  db.close();
});

test('a scoped handle refuses the methods it does not have and the keys it does not reach', () => {
  const db = new Qeed(':memory:');
  db.set('user:1', 1);
  const users = db.scope({ prefix: 'user:' });
  assert.throws(() => users.clear(), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => users.close(), (error) => error.code === 'QEED_SCOPE');
  assert.equal(typeof users.deletePrefix, 'undefined');
  assert.match(users.describe(), /user:/);
  assert.equal(users.get('user:1'), 1);
  db.close();
});

test('the CLI exits with the code its documentation promises', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const bin = path.join(__dirname, '..', 'bin', 'qeed.js');
    const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
    assert.equal(run('set', file, 'user:1', '{"a":1}').status, 0);
    assert.equal(run('get', file, 'user:1').status, 0);
    assert.equal(run('get', file, 'missing').status, 3);
    assert.equal(run('nonsense', file).status, 2);
    assert.equal(run('get').status, 2);
    const json = run('stats', file, '--json');
    assert.equal(json.status, 0);
    assert.ok(JSON.parse(json.stdout).keys >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
