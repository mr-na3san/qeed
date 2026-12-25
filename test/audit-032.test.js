'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-032-'));

test('repair with readonly writes nothing and reports what it would do', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('good', { ok: true });
  db.set('bad', { ok: false });
  db.set('odd', { ok: 'meta' });
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('{not json'), 'bad');
  raw.prepare("UPDATE qeed SET meta = 'not json at all' WHERE key = ?").run('odd');
  raw.close();
  db.cache.clear();
  const before = db.verify();
  assert.equal(before.ok, false);
  const preview = db.repair({ readonly: true });
  assert.equal(preview.readonly, true);
  assert.equal(preview.removed, 0);
  assert.equal(preview.quarantined, 0);
  assert.equal(preview.wouldRemove, 1);
  assert.equal(preview.wouldQuarantine, 1);
  assert.equal(preview.wouldClearMeta, 1);
  assert.equal(preview.metaCleared, 0);
  assert.equal(preview.vacuumed, false);
  assert.equal(db.has('bad'), true, 'readonly repair must not delete the row');
  db.cache.clear();
  assert.equal(db.verify().ok, false, 'readonly repair must leave the file broken');
  const raw2 = new BetterSqlite3(file, { readonly: true });
  const rows = raw2.prepare('SELECT count(*) AS n FROM qeed_quarantine').get();
  const meta = raw2.prepare('SELECT meta FROM qeed WHERE key = ?').get('odd');
  raw2.close();
  assert.equal(rows.n, 0, 'readonly repair must not write quarantine rows');
  assert.equal(meta.meta, 'not json at all');
  const applied = db.repair();
  assert.equal(applied.removed, 1);
  assert.equal(applied.metaCleared, 1);
  assert.equal(applied.wouldRemove, undefined);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('repair clears an unparseable meta and keeps the value', () => {
  const dir = tmp();
  const file = path.join(dir, 'meta.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('odd', { ok: 'meta' }, { meta: { tag: 'x' } });
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed SET meta = '{broken' WHERE key = ?").run('odd');
  raw.close();
  db.cache.clear();
  const report = db.verify();
  assert.equal(report.ok, false, 'verify flags the broken meta before repair');
  assert.deepEqual(report.problems.map((problem) => problem.type), ['meta']);
  const repaired = db.repair();
  assert.equal(repaired.metaCleared, 1);
  assert.equal(repaired.removed, 0, 'the meta is not the data, so the row stays');
  assert.deepEqual(db.get('odd'), { ok: 'meta' });
  assert.equal(db.getMeta('odd'), null);
  db.cache.clear();
  assert.equal(db.verify().ok, true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rebalance refuses while a shard holds a live lease', () => {
  const dir = tmp();
  const files = [0, 1].map((index) => path.join(dir, `s${index}.sqlite`));
  const sharded = Qeed.sharded(files, { autoSweep: false });
  sharded.set('a', 1);
  const lease = sharded.acquireLock('job', { ttl: 60_000 });
  assert.throws(
    () => sharded.rebalance([path.join(dir, 'only.sqlite')]),
    (error) => error.code === 'QEED_LOCK' && /job/.test(error.message)
  );
  assert.equal(sharded.get('a'), 1, 'the refused rebalance left the shards in place');
  sharded.releaseLock('job', lease.token);
  const report = sharded.rebalance([path.join(dir, 'only.sqlite')]);
  assert.equal(report.keys, 1);
  sharded.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rebalance moves keys, TTL and meta and leaves the rest behind', () => {
  const dir = tmp();
  const files = [0, 1].map((index) => path.join(dir, `r${index}.sqlite`));
  const sharded = Qeed.sharded(files, { autoSweep: false });
  sharded.set('keep', { n: 1 }, { meta: { tag: 'kept' }, ttl: 60_000 });
  const target = path.join(dir, 'target.sqlite');
  sharded.rebalance([target]);
  const single = new Qeed(target, { autoSweep: false, history: true });
  assert.deepEqual(single.get('keep'), { n: 1 });
  assert.deepEqual(single.getMeta('keep'), { tag: 'kept' });
  assert.ok(single.expiring().some((row) => row.key === 'keep'), 'the ttl came across');
  assert.equal(single.history('keep').length, 0, 'history does not move');
  assert.equal(single.changes().length, 0, 'the change log does not move');
  single.close();
  sharded.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a sharded query validates its window like the builder', () => {
  const dir = tmp();
  const files = [0, 1].map((index) => path.join(dir, `w${index}.sqlite`));
  const sharded = Qeed.sharded(files, { autoSweep: false });
  sharded.set('a', 1);
  sharded.set('b', 2);
  for (const [label, build] of [
    ['negative limit', () => sharded.query().limit(-5)],
    ['negative offset', () => sharded.query().offset(-3)],
    ['fractional limit', () => sharded.query().limit(1.5)],
    ['string offset', () => sharded.query().offset('1')]
  ]) {
    assert.throws(
      () => build().get(),
      (error) => error.code === 'QEED_VALIDATION',
      `${label} must be refused`
    );
  }
  assert.equal(sharded.query().limit(0).get().length, 0);
  assert.equal(sharded.query().limit(1).get().length, 1);
  assert.equal(sharded.query().offset(1).get().length, 1);
  sharded.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a worker refuses an operation that is not on the allowlist', async (t) => {
  const worker = new Worker(path.join(__dirname, '..', 'src', 'worker', 'thread.js'), {
    workerData: { file: ':memory:', options: { autoSweep: false } }
  });
  t.after(() => worker.terminate().catch(() => {}));
  const ready = new Promise((resolve, reject) => {
    worker.once('message', (message) => (message.type === 'ready' && message.ok !== false ? resolve() : reject(new Error('worker did not open'))));
    worker.once('error', reject);
  });
  await ready;
  let id = 0;
  const call = (op, args = []) => new Promise((resolve, reject) => {
    id += 1;
    const mine = id;
    const onMessage = (message) => {
      if (message.type !== 'result' || message.id !== mine) return;
      worker.off('message', onMessage);
      resolve(message);
    };
    worker.on('message', onMessage);
    worker.once('error', reject);
    worker.postMessage({ type: 'call', id: mine, op, args });
  });
  for (const op of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
    const answer = await call(op);
    assert.equal(answer.ok, false, `${op} must not run`);
    assert.equal(answer.error.code, 'QEED_UNSUPPORTED', `${op} must be refused by the allowlist`);
  }
  const stored = await call('set', ['k', 1]);
  assert.equal(stored.ok, true, 'a real operation still runs');
  assert.equal((await call('get', ['k'])).result, 1);
});

test('liveQuery refuses a source that can never change', () => {
  const db = new Qeed(':memory:');
  assert.throws(
    () => db.liveQuery({ not: 'a source' }, () => {}),
    (error) => error.code === 'QEED_VALIDATION'
  );
  assert.throws(() => db.liveQuery('a constant', () => {}), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.liveQuery(null, () => {}), (error) => error.code === 'QEED_VALIDATION');
  const source = { get: () => db.get('k') };
  const live = db.liveQuery(source, () => {});
  assert.equal(typeof live.stop, 'function');
  assert.equal(typeof live.refresh, 'function');
  live.stop();
  db.close();
});

test('a readonly handle can preview a repair and still refuses the real one', () => {
  const dir = tmp();
  const file = path.join(dir, 'inspect.sqlite');
  const writer = new Qeed(file, { autoSweep: false });
  writer.set('good', { ok: true });
  writer.set('bad', { ok: false });
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('{not json'), 'bad');
  raw.close();
  writer.close();
  const reader = new Qeed(file, { readonly: true });
  const preview = reader.repair({ readonly: true });
  assert.equal(preview.readonly, true);
  assert.equal(preview.wouldRemove, 1);
  assert.equal(preview.removed, 0);
  assert.throws(() => reader.repair(), (error) => error.code === 'QEED_READONLY');
  reader.close();
  const check = new BetterSqlite3(file, { readonly: true });
  const rows = check.prepare('SELECT count(*) AS n FROM qeed').get();
  const quarantine = check.prepare('SELECT count(*) AS n FROM qeed_quarantine').get();
  check.close();
  assert.equal(rows.n, 2, 'the preview wrote nothing');
  assert.equal(quarantine.n, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a lease held on a target file blocks the rebalance into it', () => {
  const dir = tmp();
  const sources = [0, 1].map((index) => path.join(dir, `src${index}.sqlite`));
  const sharded = Qeed.sharded(sources, { autoSweep: false });
  sharded.set('k', 1);
  const target = path.join(dir, 'target.sqlite');
  const holder = new Qeed(target, { autoSweep: false });
  const lease = holder.acquireLock('job', { ttl: 60_000 });
  assert.throws(
    () => sharded.rebalance([target], { overwrite: true }),
    (error) => error.code === 'QEED_LOCK' && /job/.test(error.message)
  );
  holder.releaseLock('job', lease.token);
  holder.close();
  const report = sharded.rebalance([target], { overwrite: true });
  assert.equal(report.keys, 1);
  sharded.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the mixed-length refusal names the prefix that holds the odd vector', () => {
  const db = new Qeed(':memory:');
  const wide = db.vectors({ prefix: 'v' });
  const narrow = db.vectors({ prefix: 've' });
  wide.set('a', [1, 0]);
  narrow.set('a', [1, 0, 0]);
  assert.throws(
    () => wide.nearest([1, 0]),
    (error) => error.code === 'QEED_VALIDATION' && /"v"/.test(error.message) && /3/.test(error.message)
  );
  db.close();
});
