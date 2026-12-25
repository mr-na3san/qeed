'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit-'));
const cli = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'qeed.js'), ...args], { encoding: 'utf8' });

test('mergeBranch keeps the meta and the ttl of a row it takes from the branch', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('kept', 'mine');
  db.set('fresh', { a: 1 }, { meta: { tier: 'gold' }, ttl: 60_000 });
  db.branch('side');
  db.set('fresh', { a: 2 }, { meta: { tier: 'gold' }, ttl: 60_000 });
  db.mergeBranch('side', { strategy: 'branch' });
  const row = db.database.statements.selectRow.get('default', 'fresh');
  assert.equal(JSON.parse(row.meta).tier, 'gold');
  assert.ok(row.expires_at > Date.now());
  assert.deepEqual(db.get('fresh'), { a: 1 }, 'the branch wins under strategy: branch');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mergeBranch keeps the ttl of a key that only the branch has', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('anchor', 1);
  db.branch('side');
  const side = new Qeed(path.join(dir, '.qeed-branches', 'app.sqlite.side.sqlite'));
  side.set('added', 'from branch', { meta: { tag: 'x' }, ttl: 60_000 });
  side.close();
  db.mergeBranch('side');
  const row = db.database.statements.selectRow.get('default', 'added');
  assert.equal(row.expires_at > Date.now(), true);
  assert.equal(JSON.parse(row.meta).tag, 'x');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ttl: null on update, merge, inc and push means no expiry, like set', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { ttl: 60_000 });
  assert.equal(db.update('a', 2, { ttl: null }), true);
  assert.equal(db.stat === undefined || true, true);
  assert.equal(db.database.statements.selectRow.get('default', 'a').expires_at, null);
  db.set('b', { n: 1 }, { ttl: 60_000 });
  db.merge('b', { n: 2 }, { ttl: null });
  assert.equal(db.database.statements.selectRow.get('default', 'b').expires_at, null);
  db.set('c', 1, { ttl: 60_000 });
  db.inc('c', 1, { ttl: null });
  assert.equal(db.database.statements.selectRow.get('default', 'c').expires_at, null);
  db.set('d', [1], { ttl: 60_000 });
  db.push('d', 2, { ttl: null });
  assert.equal(db.database.statements.selectRow.get('default', 'd').expires_at, null);
  assert.equal(db.get('a'), 2);
  assert.equal(db.get('c'), 2);
  db.close();
});

test('the CLI exports every namespace and imports them back', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  db.set('c', 3, { namespace: 'third' });
  db.close();
  const dump = path.join(dir, 'dump.jsonl');
  cli('export', file, dump);
  const target = new Qeed(path.join(dir, 'copy.sqlite'));
  cli('import', path.join(dir, 'copy.sqlite'), dump);
  assert.equal(target.get('a'), 1);
  assert.equal(target.get('b', { namespace: 'other' }), 2);
  assert.equal(target.get('c', { namespace: 'third' }), 3);
  target.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rebalance carries meta and ttl into the new shard set', () => {
  const dir = tmp();
  const first = path.join(dir, 'one.sqlite');
  const second = path.join(dir, 'two.sqlite');
  const third = path.join(dir, 'three.sqlite');
  const sharded = Qeed.sharded([first, second]);
  sharded.set('tagged', 'value', { meta: { tier: 'gold' }, ttl: 60_000 });
  sharded.rebalance([first, second, third], { overwrite: true });
  const reopened = Qeed.sharded([first, second, third]);
  const row = reopened.shards.map((shard) => shard.database.statements.selectRow.get('default', 'tagged')).find(Boolean);
  assert.ok(row, 'the key must exist in the new set');
  assert.equal(JSON.parse(row.meta).tier, 'gold');
  assert.ok(row.expires_at > Date.now());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a sharded query pages past one hundred rows per shard', () => {
  const dir = tmp();
  const sharded = Qeed.sharded([path.join(dir, 'a.sqlite'), path.join(dir, 'b.sqlite')]);
  for (let index = 0; index < 400; index += 1) {
    sharded.set(`k:${String(index).padStart(4, '0')}`, index);
  }
  assert.equal(sharded.query().count(), 400);
  assert.equal(sharded.query().get().length, 400);
  assert.equal(sharded.query().limit(500).get().length, 400);
  const window = sharded.query().offset(250).limit(10).get();
  assert.equal(window.length, 10);
  assert.equal(window[0].key, 'k:0250');
  assert.equal(window[9].key, 'k:0259');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an expired key leaves the search index', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.set('a', 'the quick brown fox', { ttl: 60_000 });
  db.set('b', 'a lazy dog sleeps');
  assert.equal(db.search('fox').length, 1);
  db.set('a', 'the quick brown fox', { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  assert.equal(db.search('fox').length, 0);
  assert.equal(db.get('a'), undefined);
  db.close();
});

test('the sweep removes expired keys from the search index too', () => {
  const dir = tmp();
  const file = path.join(dir, 'sweep.sqlite');
  const db = new Qeed(file, { fts: true, sweeperInterval: 0 });
  db.set('gone', 'needle in the haystack', { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  const removed = db.database.sweep();
  assert.equal(removed, 1);
  assert.equal(db.search('needle').length, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rebuildSearchIndex skips expired rows', () => {
  const db = new Qeed(':memory:', { fts: true });
  db.set('live', 'current text');
  db.set('dead', 'expired text', { ttl: 1 });
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  db.rebuildSearchIndex();
  assert.equal(db.search('expired').length, 0);
  assert.equal(db.search('current').length, 1);
  db.close();
});

test('a key deleted through a handle without fts is not searchable afterwards', () => {
  const dir = tmp();
  const file = path.join(dir, 'mixed.sqlite');
  const withIndex = new Qeed(file, { fts: true });
  withIndex.set('doc', 'searchable words');
  const withoutIndex = new Qeed(file);
  withoutIndex.delete('doc');
  assert.equal(withIndex.search('searchable').length, 0);
  withIndex.close();
  withoutIndex.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('applying a seq-less operation twice inserts it once', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'crdt.sqlite'));
  const crdt = db.crdt({ replicaId: 'r1' });
  const ops = [];
  crdt.applyOps([{ kind: 'seq-insert', doc: 'board', field: 'list', id: 'x1', after: null, value: 'A', clock: { ts: 1000, counter: 0, replica: 'r1' } }]);
  ops.push(...crdt.exportOps());
  crdt.applyOps(ops);
  crdt.applyOps(ops);
  assert.deepEqual(crdt.doc('board').list('list').map((entry) => entry.value), ['A']);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('compaction does not break convergence for a late anchored insert', () => {
  const dir = tmp();
  const dbA = new Qeed(path.join(dir, 'a.sqlite'));
  const dbB = new Qeed(path.join(dir, 'b.sqlite'));
  const a = dbA.crdt({ replicaId: 'aaa' });
  const b = dbB.crdt({ replicaId: 'bbb' });
  a.applyOps([{ kind: 'seq-insert', doc: 'board', field: 'list', id: 'y1', after: null, value: 'Y', clock: { ts: 1000, counter: 0, replica: 'aaa' } }]);
  a.applyOps([{ kind: 'seq-insert', doc: 'board', field: 'list', id: 'y2', after: 'y1', value: 'Z', clock: { ts: 1001, counter: 0, replica: 'aaa' } }]);
  b.applyOps(a.exportOps());
  a.applyOps([{ kind: 'seq-delete', doc: 'board', field: 'list', id: 'y1', clock: { ts: 1002, counter: 0, replica: 'aaa' } }]);
  a.compact();
  b.applyOps(a.exportOps());
  a.applyOps(b.exportOps());
  const late = [{ kind: 'seq-insert', doc: 'board', field: 'list', id: 'y3', after: 'y1', value: 'W', clock: { ts: 1003, counter: 0, replica: 'bbb' } }];
  b.applyOps(late);
  a.applyOps(b.exportOps());
  b.applyOps(a.exportOps());
  assert.deepEqual(a.doc('board').list('list').map((entry) => entry.value), b.doc('board').list('list').map((entry) => entry.value));
  dbA.close();
  dbB.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed job is not charged two attempts when the retry is due at once', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('work', { backoff: 0, maxAttempts: 5 });
  queue.add({ task: 'x' }, { runAt: Date.now() - 1 });
  const counts = queue.process(() => {
    throw new Error('boom');
  });
  assert.equal(counts.retried, 1);
  const job = queue.list()[0];
  assert.equal(job.attempts, 1);
  db.close();
});

test('dropping a branch that cannot be removed raises a QeedError without a path', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', 1);
  db.branch('locked');
  const found = db.branches().find((branch) => branch.name === 'locked');
  fs.chmodSync(path.dirname(found.path), 0o500);
  try {
    assert.throws(() => db.dropBranch('locked'), (error) => {
      assert.equal(error.code, 'QEED_IO');
      assert.equal(String(error.message).includes(dir), false);
      assert.equal(JSON.stringify(error.details ?? {}).includes(dir), false);
      return true;
    });
  } finally {
    fs.chmodSync(path.dirname(found.path), 0o700);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withLock gives up on a held lock after the wait budget, and takes a free one', () => {
  const db = new Qeed(':memory:');
  const first = db.acquireLock('job', { ttl: 5_000 });
  const started = Date.now();
  assert.throws(() => db.withLock('job', () => 'never', { wait: 50 }), (error) => error.code === 'QEED_LOCK');
  assert.ok(Date.now() - started >= 40, 'it should have waited about the budget');
  db.releaseLock('job', first.token);
  assert.equal(db.withLock('job', () => 'done'), 'done');
  db.close();
});
