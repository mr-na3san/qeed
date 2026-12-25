'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-attack-recovery-'));
let counter = 0;

function fresh(extension = 'sqlite') {
  counter += 1;
  return path.join(root, `${counter}.${extension}`);
}

function fill(db, count = 20) {
  for (let index = 0; index < count; index += 1) {
    db.set(`key${index}`, { n: index, text: `value-${index}` });
  }
}

function replay(sqlFile) {
  const file = fresh();
  const raw = new BetterSqlite3(file);
  try {
    raw.exec(fs.readFileSync(sqlFile, 'utf8'));
  } finally {
    raw.close();
  }
  return file;
}

attack('a dump replays into a database with the same rows', () => {
  const source = new Qeed(':memory:');
  fill(source, 10);
  const dump = fresh('sql');
  source.dump(dump);
  const file = replay(dump);
  const restored = new Qeed(file);
  try {
    assert.equal(restored.stats().keys, 10);
    assert.deepEqual(restored.get('key7'), { n: 7, text: 'value-7' });
    assert.equal(restored.verify().ok, true);
  } finally {
    restored.close();
    source.close();
  }
});

attack('replaying a dump over an existing schema is refused by SQLite, not half-applied', () => {
  const source = new Qeed(':memory:');
  fill(source, 5);
  const dump = fresh('sql');
  source.dump(dump);
  const file = fresh();
  const raw = new BetterSqlite3(file);
  raw.exec(fs.readFileSync(dump, 'utf8'));
  assert.throws(() => raw.exec(fs.readFileSync(dump, 'utf8')), /already exists/i);
  raw.close();
  const restored = new Qeed(file);
  try {
    assert.equal(restored.stats().keys, 5);
    assert.equal(restored.verify().ok, true);
  } finally {
    restored.close();
    source.close();
  }
});

const dumpFractions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

for (const fraction of dumpFractions) {
  attack(`a dump cut at ${Math.round(fraction * 100)}% never produces a readable wrong value`, () => {
    const source = new Qeed(':memory:');
    fill(source, 20);
    const dump = fresh('sql');
    source.dump(dump);
    const text = fs.readFileSync(dump, 'utf8');
    const cut = fresh('sql');
    fs.writeFileSync(cut, text.slice(0, Math.floor(text.length * fraction)));
    let file = null;
    try {
      file = replay(cut);
    } catch (error) {
      assert.match(String(error.code || error.message), /SQLITE|syntax|incomplete/i);
      return;
    }
    const restored = new Qeed(file);
    try {
      const stats = restored.stats();
      assert.ok(stats.keys <= 20, `a truncated dump produced ${stats.keys} keys from 20`);
      for (let index = 0; index < 20; index += 1) {
        const value = restored.get(`key${index}`);
        if (value !== undefined) assert.deepEqual(value, { n: index, text: `value-${index}` }, `key${index} came back with a different value`);
      }
    } finally {
      restored.close();
      source.close();
    }
  });
}

attack('a dump keeps ttl and meta through the replay', () => {
  const source = new Qeed(':memory:');
  source.set('ttl-key', 'value', { ttl: 60_000 });
  source.set('meta-key', 'value', { meta: { owner: 'ada', tags: ['x'] } });
  const dump = fresh('sql');
  source.dump(dump);
  const restored = new Qeed(replay(dump));
  try {
    assert.ok(restored.inspect('ttl-key').expiresAt > 0, 'the replay dropped the ttl');
    assert.deepEqual(restored.getMeta('meta-key'), { owner: 'ada', tags: ['x'] });
  } finally {
    restored.close();
    source.close();
  }
});

attack('a dump of an empty database replays into an empty one', () => {
  const source = new Qeed(':memory:');
  const dump = fresh('sql');
  source.dump(dump);
  const restored = new Qeed(replay(dump));
  try {
    assert.equal(restored.stats().keys, 0);
    assert.equal(restored.verify().ok, true);
  } finally {
    restored.close();
    source.close();
  }
});

attack('a dump of hostile keys and values replays exactly', () => {
  const source = new Qeed(':memory:');
  const keys = ['key with spaces', "quote'key", 'quote"key', 'semi;colon', 'back\\slash', 'unicode-😀', 'dash-key', 'dot.key', 'slash/key', 'percent%key'];
  for (const key of keys) source.set(key, `value for ${key}`);
  const dump = fresh('sql');
  source.dump(dump);
  const restored = new Qeed(replay(dump));
  try {
    for (const key of keys) assert.equal(restored.get(key), `value for ${key}`, `the replay lost ${key}`);
  } finally {
    restored.close();
    source.close();
  }
});

function shardedSet(files, count) {
  const source = Qeed.sharded(files, { autoSweep: false });
  for (let index = 0; index < count; index += 1) source.set(`k${index}`, { n: index });
  return source;
}

attack('a rebalance with duplicate target paths is refused or keeps every key', () => {
  const dir = root;
  const from = [path.join(dir, 'r1.sqlite'), path.join(dir, 'r2.sqlite')];
  const source = shardedSet(from, 40);
  const duplicate = [path.join(dir, 'r3.sqlite'), path.join(dir, 'r3.sqlite')];
  try {
    try {
      source.rebalance(duplicate);
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, `a plain error escaped: ${error.name}`);
      return;
    }
    const target = Qeed.sharded([path.join(dir, 'r3.sqlite')], { autoSweep: false });
    assert.equal(target.stats().keys, 40);
    target.close();
  } finally {
    source.close();
  }
});

attack('a rebalance with no targets is refused', () => {
  const from = [path.join(root, 'e1.sqlite')];
  const source = shardedSet(from, 5);
  try {
    assert.throws(() => source.rebalance([]), (error) => error instanceof Qeed.QeedError);
  } finally {
    source.close();
  }
});

attack('a rebalance onto the source files keeps the data readable', () => {
  const from = [path.join(root, 's1.sqlite'), path.join(root, 's2.sqlite')];
  const source = shardedSet(from, 30);
  try {
    try {
      source.rebalance(from);
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError);
    }
  } finally {
    source.close();
  }
  const reopened = Qeed.sharded(from, { autoSweep: false });
  try {
    assert.equal(reopened.stats().keys, 30);
    assert.deepEqual(reopened.get('k11'), { n: 11 });
  } finally {
    reopened.close();
  }
});

attack('a rebalance of two thousand keys loses none', () => {
  const from = [path.join(root, 'big1.sqlite'), path.join(root, 'big2.sqlite'), path.join(root, 'big3.sqlite')];
  const to = [path.join(root, 'bigA.sqlite'), path.join(root, 'bigB.sqlite')];
  const source = shardedSet(from, 2000);
  try {
    const report = source.rebalance(to);
    assert.equal(report.keys, 2000);
    assert.equal(report.written, 2000);
  } finally {
    source.close();
  }
  const target = Qeed.sharded(to, { autoSweep: false });
  try {
    assert.equal(target.stats().keys, 2000);
    assert.deepEqual(target.get('k1999'), { n: 1999 });
  } finally {
    target.close();
  }
});

attack('a rebalance run twice leaves the same target state', () => {
  const from = [path.join(root, 'tw1.sqlite')];
  const to = [path.join(root, 'tw2.sqlite')];
  const source = shardedSet(from, 25);
  try {
    source.rebalance(to);
    const first = Qeed.sharded(to, { autoSweep: false });
    const before = first.stats().keys;
    first.close();
    assert.throws(() => source.rebalance(to), (error) => error.code === 'QEED_NOT_EMPTY', 'a rebalance over a populated target was allowed silently');
    source.rebalance(to, { overwrite: true });
    const second = Qeed.sharded(to, { autoSweep: false });
    try {
      assert.equal(second.stats().keys, before);
      assert.deepEqual(second.get('k3'), { n: 3 });
    } finally {
      second.close();
    }
  } finally {
    source.close();
  }
});

attack('a rebalance keeps ttl and meta with the value', () => {
  const from = [path.join(root, 'm1.sqlite')];
  const to = [path.join(root, 'm2.sqlite')];
  const source = Qeed.sharded(from, { autoSweep: false });
  source.set('with-ttl', 'value', { ttl: 60_000 });
  source.set('with-meta', 'value', { meta: { owner: 'ada' } });
  try {
    source.rebalance(to);
  } finally {
    source.close();
  }
  const target = Qeed.sharded(to, { autoSweep: false });
  try {
    const shard = target.shard('with-ttl');
    assert.ok(shard.inspect('with-ttl').expiresAt > 0, 'the rebalance dropped the ttl');
    assert.deepEqual(target.shard('with-meta').getMeta('with-meta'), { owner: 'ada' }, 'the rebalance dropped the meta');
  } finally {
    target.close();
  }
});

attack('a rebalance from an empty source writes nothing and does not throw a plain error', () => {
  const from = [path.join(root, 'emp1.sqlite')];
  const to = [path.join(root, 'emp2.sqlite')];
  const source = Qeed.sharded(from, { autoSweep: false });
  try {
    const report = source.rebalance(to);
    assert.equal(report.keys, 0);
    assert.equal(report.written, 0);
  } finally {
    source.close();
  }
});

test('the recovery attack cases behave as expected', async (t) => {
  let failed = 0;
  const failures = [];
  for (const entry of cases) {
    try {
      await entry.run();
    } catch (error) {
      failed += 1;
      failures.push(`${entry.name}: ${error.message.split('\n')[0]}`);
    }
  }
  if (failures.length > 0) {
    t.diagnostic(`${failed} of ${cases.length} recovery attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} recovery attack cases failed`);
  assert.ok(cases.length >= 15, `only ${cases.length} recovery attack cases ran`);
  t.diagnostic(`recovery attack suite: ${cases.length} distinct cases`);
  fs.rmSync(root, { recursive: true, force: true });
});
