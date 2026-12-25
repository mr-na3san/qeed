'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { parseCron, nextCronTime } = require('../src/managers/queue');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-fuzz-'));

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(random, list) {
  return list[Math.floor(random() * list.length)];
}

function integer(random, min, max) {
  return min + Math.floor(random() * (max - min + 1));
}

const cases = [];
function fuzz(name, run) {
  cases.push({ name, run });
}

const keyPool = ['a', 'b', 'c', 'n', 'list', 'obj', 'user:1', 'user:2', 'x y', '😀', 'k'.repeat(40)];
const valuePool = [0, 1, -5, 2.5, 'text', '', true, false, null, [], [1, 2], {}, { a: 1 }, { a: { b: 2 } }, { name: 'Ada' }];

for (let seed = 1; seed <= 250; seed += 1) {
  fuzz(`operation sequence seed ${seed} matches the reference model`, () => {
    const random = mulberry32(seed * 7919);
    const db = new Qeed(':memory:', { autoSweep: false, maxValueSize: 10_000 });
    const model = new Map();
    try {
      for (let step = 0; step < 40; step += 1) {
        const key = pick(random, keyPool);
        const op = integer(random, 0, 6);
        if (op === 0) {
          const value = pick(random, valuePool);
          db.set(key, value);
          model.set(key, JSON.parse(JSON.stringify(value)));
        } else if (op === 1) {
          db.delete(key);
          model.delete(key);
        } else if (op === 2) {
          const current = model.get(key);
          if (typeof current === 'number') {
            const amount = integer(random, -3, 3);
            assert.equal(db.inc(key, amount), current + amount);
            model.set(key, current + amount);
          } else if (current === undefined) {
            assert.equal(db.inc(key, 1), 1);
            model.set(key, 1);
          }
        } else if (op === 3) {
          const current = model.get(key);
          if (current === undefined || Array.isArray(current)) {
            const item = integer(random, 0, 9);
            db.push(key, item);
            model.set(key, (current || []).concat(item));
          }
        } else if (op === 4) {
          const current = model.get(key);
          if (current === undefined || (current !== null && typeof current === 'object' && !Array.isArray(current))) {
            const partial = { ['f' + integer(random, 0, 3)]: integer(random, 0, 9) };
            const merged = db.merge(key, partial);
            model.set(key, merged);
          }
        } else if (op === 5) {
          const expected = model.get(key);
          const next = pick(random, valuePool);
          if (expected !== undefined) {
            const wrote = db.setIf(key, expected, next);
            if (wrote) model.set(key, JSON.parse(JSON.stringify(next)));
            assert.equal(wrote, true);
          }
        } else {
          const got = db.get(key);
          assert.deepEqual(got, model.get(key), `seed ${seed} step ${step} key ${key}`);
        }
      }
      for (const [key, value] of model) assert.deepEqual(db.get(key), value, `seed ${seed} final key ${key}`);
      assert.deepEqual(db.keys().sort(), [...model.keys()].sort(), `seed ${seed} keys`);
    } finally {
      db.close();
    }
  });
}

function randomValue(random, depth = 0) {
  const kind = integer(random, 0, depth > 2 ? 4 : 7);
  if (kind === 0) return null;
  if (kind === 1) return random() > 0.5;
  if (kind === 2) return integer(random, -1e6, 1e6);
  if (kind === 3) return random() * 1000 - 500;
  if (kind === 4) return 'text ' + integer(random, 0, 999);
  if (kind === 5) return Array.from({ length: integer(random, 0, 4) }, () => randomValue(random, depth + 1));
  if (kind === 6) {
    const out = {};
    const fields = integer(random, 0, 4);
    for (let i = 0; i < fields; i += 1) out['k' + i] = randomValue(random, depth + 1);
    return out;
  }
  return ['unicode 😀', '中文', 'مرحبا', '\t\n', '"quoted"', '\\backslash'][integer(random, 0, 5)];
}

for (let seed = 1; seed <= 150; seed += 1) {
  fuzz(`random value seed ${seed} round trips`, () => {
    const random = mulberry32(seed * 104729);
    const db = new Qeed(':memory:', { maxValueSize: 100_000 });
    try {
      for (let i = 0; i < 5; i += 1) {
        const value = randomValue(random);
        db.set('k', value);
        assert.deepEqual(db.get('k'), JSON.parse(JSON.stringify(value)));
      }
    } finally {
      db.close();
    }
  });
}

const keyAlphabet = ['a', 'Z', '0', ' ', '\t', '\n', '😀', '中', 'ñ', '-', '_', ':', '.', '/', '\\', '"', "'", ';', '%', '*', '?', '[', ']', '{', '}', '$', '@', '#', '&', '|', '^', '~', '`', '=', '+'];
for (let seed = 1; seed <= 100; seed += 1) {
  fuzz(`random key seed ${seed} round trips`, () => {
    const random = mulberry32(seed * 31337);
    const db = new Qeed(':memory:');
    try {
      const length = integer(random, 1, 60);
      let key = '';
      for (let i = 0; i < length; i += 1) key += pick(random, keyAlphabet);
      db.set(key, seed);
      assert.equal(db.get(key), seed);
      assert.deepEqual(db.keys(), [key]);
      assert.equal(db.delete(key), true);
      assert.equal(db.has(key), false);
    } finally {
      db.close();
    }
  });
}

const fields = ['a', 'b', 'c', 'meta', 'key', 'createdAt', 'updatedAt', 'expiresAt', 'a.b', 'nested.deep', 'missing'];
const operators = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'between', 'like', 'isNull', 'notNull'];
for (let seed = 1; seed <= 100; seed += 1) {
  fuzz(`random query seed ${seed} never corrupts the store`, () => {
    const random = mulberry32(seed * 2654435761);
    const db = new Qeed(':memory:');
    try {
      for (let i = 0; i < 10; i += 1) db.set(`k${i}`, { a: i, b: 'text', nested: { deep: i }, meta: null });
      const builder = db.query();
      const clauses = integer(random, 1, 4);
      for (let i = 0; i < clauses; i += 1) {
        const field = pick(random, fields);
        const operator = pick(random, operators);
        const value = pick(random, [0, 1, 'text', null, true, [1, 2], [1, 2, 3], '%t%', 'a.b']);
        try {
          if (operator === 'isNull' || operator === 'notNull') builder.where(field, operator);
          else builder.where(field, operator, value);
        } catch (error) {
          assert.ok(error instanceof Qeed.QeedError, `seed ${seed}: not a QeedError`);
        }
      }
      if (random() > 0.5) {
        try {
          builder.sort(pick(random, fields), random() > 0.5 ? 'asc' : 'desc');
        } catch (error) {
          assert.ok(error instanceof Qeed.QeedError);
        }
      }
      builder.limit(integer(random, 1, 20));
      const rows = builder.get();
      assert.ok(Array.isArray(rows));
      assert.equal(db.get('k0').a, 0);
      assert.equal(db.stats().keys, 10);
    } finally {
      db.close();
    }
  });
}

const tokens = ['alpha', 'beta', 'gamma', 'delta', 'OR', 'AND', 'NOT', 'NEAR', '*', '"', '(', ')', ':', '-', '😀', '中文', 'x'.repeat(30)];
for (let seed = 1; seed <= 100; seed += 1) {
  fuzz(`random search seed ${seed} is handled`, () => {
    const random = mulberry32(seed * 40503);
    const db = new Qeed(':memory:', { fts: true });
    try {
      db.set('a', 'alpha beta gamma');
      db.set('b', 'delta epsilon');
      const parts = [];
      for (let i = 0; i < integer(random, 1, 5); i += 1) parts.push(pick(random, tokens));
      const query = parts.join(' ');
      try {
        const hits = db.search(query, { limit: integer(random, 1, 10) });
        assert.ok(Array.isArray(hits));
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError, `seed ${seed}: not a QeedError`);
      }
      assert.equal(db.search('alpha').length, 1);
    } finally {
      db.close();
    }
  });
}

for (let seed = 1; seed <= 50; seed += 1) {
  fuzz(`random import file seed ${seed} is all or nothing`, () => {
    const random = mulberry32(seed * 65537);
    const dir = tmp();
    const file = path.join(dir, 'target.sqlite');
    const source = path.join(dir, 'in.ndjson');
    const lines = [];
    let valid = 0;
    for (let i = 0; i < integer(random, 1, 8); i += 1) {
      if (random() > 0.3) {
        lines.push(JSON.stringify({ key: `k${i}`, value: randomValue(random), namespace: 'default' }));
        valid += 1;
      } else {
        lines.push(pick(random, ['not json', '{"key":""}', '{"key":"x","type":"weird"}', '[]', '{"key":"y","expiresAt":"soon"}']));
      }
    }
    fs.writeFileSync(source, lines.join('\n') + '\n');
    const db = new Qeed(file, { autoSweep: false });
    try {
      try {
        const report = db.import(source);
        assert.equal(report.count, valid, `seed ${seed}: imported count`);
        assert.equal(db.stats().keys, valid);
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError, `seed ${seed}: not a QeedError`);
        assert.equal(db.stats().keys, 0, `seed ${seed}: a rejected file left rows behind`);
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (let seed = 1; seed <= 50; seed += 1) {
  fuzz(`random cron seed ${seed} computes a matching next time`, () => {
    const random = mulberry32(seed * 15485863);
    const minute = integer(random, 0, 59);
    const hour = integer(random, 0, 23);
    const expression = `${minute} ${hour} * * *`;
    const parsed = parseCron(expression);
    const from = Date.UTC(2026, 0, 1, 0, 0, 0);
    const next = nextCronTime(parsed, new Date(from).getTime());
    const date = new Date(next);
    assert.equal(date.getMinutes(), minute);
    assert.equal(date.getHours(), hour);
    assert.ok(next > from);
    assert.ok(next - from <= 2 * 24 * 60 * 60 * 1000);
  });
}

function crdtRandomDoc(random, doc) {
  const field = pick(random, ['a', 'b', 'c']);
  const kind = integer(random, 0, 6);
  if (kind === 0) doc.set(field, integer(random, 0, 20));
  else if (kind === 1) doc.set(field, pick(random, ['x', 'y', 'z']));
  else if (kind === 2) doc.add('tags', integer(random, 0, 4));
  else if (kind === 3) doc.remove('tags', integer(random, 0, 4));
  else if (kind === 4) doc.insert('items', integer(random, 0, 3), `v${integer(random, 0, 99)}`);
  else if (kind === 5) doc.deleteAt('items', integer(random, 0, 2));
  else doc.set('counter', integer(random, 0, 5));
}

for (let seed = 1; seed <= 60; seed += 1) {
  fuzz(`crdt random edits converge seed ${seed}`, () => {
    const random = mulberry32(seed * 104729);
    const stores = [new Qeed(':memory:'), new Qeed(':memory:'), new Qeed(':memory:'), new Qeed(':memory:')];
    try {
      const replicas = stores.map((store, index) => store.crdt({ replicaId: `r${index}` }));
      const docs = replicas.map((replica) => replica.doc('doc'));
      for (let step = 0; step < 16; step += 1) {
        crdtRandomDoc(random, pick(random, docs));
      }
      for (let round = 0; round < 8; round += 1) {
        const from = integer(random, 0, 3);
        const to = integer(random, 0, 3);
        if (from !== to) replicas[from].sync(replicas[to]);
      }
      for (const replica of replicas) for (const peer of replicas) replica.sync(peer);
      const values = docs.map((doc) => JSON.stringify(doc.value()));
      assert.equal(new Set(values).size, 1, `seed ${seed}: replicas disagreed: ${values.join(' | ')}`);
    } finally {
      for (const store of stores) store.close();
    }
  });
}

for (let seed = 1; seed <= 40; seed += 1) {
  fuzz(`crdt out-of-order delivery converges seed ${seed}`, () => {
    const random = mulberry32(seed * 7919);
    const source = new Qeed(':memory:');
    const target = new Qeed(':memory:');
    try {
      const origin = source.crdt({ replicaId: 'origin' });
      const doc = origin.doc('doc');
      for (let step = 0; step < 12; step += 1) crdtRandomDoc(random, doc);
      const ops = origin.exportOps();
      const shuffled = ops.slice();
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const replica = target.crdt({ replicaId: 'target' });
      const result = replica.applyOps(shuffled);
      assert.equal(result.applied, ops.length, `seed ${seed}: not every operation was applied`);
      assert.deepEqual(replica.doc('doc').value(), doc.value(), `seed ${seed}: shuffled delivery changed the state`);
      const replay = replica.applyOps(ops);
      assert.equal(replay.applied, 0, `seed ${seed}: replay applied operations twice`);
      assert.deepEqual(replica.doc('doc').value(), doc.value(), `seed ${seed}: replay changed the state`);
    } finally {
      source.close();
      target.close();
    }
  });
}

for (let seed = 1; seed <= 20; seed += 1) {
  fuzz(`crdt garbage mixed with real operations seed ${seed}`, () => {
    const random = mulberry32(seed * 31337);
    const clean = new Qeed(':memory:');
    const dirty = new Qeed(':memory:');
    try {
      const honest = clean.crdt({ replicaId: 'honest' });
      const honestDoc = honest.doc('doc');
      for (let step = 0; step < 10; step += 1) crdtRandomDoc(random, honestDoc);
      const ops = honest.exportOps();
      const garbage = [null, undefined, 'op', 42, [], {}, { kind: 'nope' }, { kind: 'register' },
        { kind: 'register', doc: 'doc', field: 'a', value: 1, clock: { ts: 'x', counter: 0, replica: 'h' } }];
      const mixed = [];
      for (const op of ops) {
        if (random() < 0.5) mixed.push(pick(random, garbage));
        mixed.push(op);
      }
      const replica = dirty.crdt({ replicaId: 'dirty' });
      const result = replica.applyOps(mixed);
      assert.equal(result.applied, ops.length, `seed ${seed}: real operations were dropped`);
      assert.deepEqual(replica.doc('doc').value(), honestDoc.value(), `seed ${seed}: garbage changed the state`);
    } finally {
      clean.close();
      dirty.close();
    }
  });
}

for (let seed = 1; seed <= 30; seed += 1) {
  fuzz(`cluster leadership churn keeps one leader and one log seed ${seed}`, () => {
    const random = mulberry32(seed * 15485863);
    const db = new Qeed(':memory:', { autoSweep: false });
    try {
      const nodes = ['a', 'b', 'c', 'd'].map((nodeId) => db.cluster('jobs', { nodeId, lease: 60_000 }));
      const written = [];
      let lastFence = 0;
      for (let step = 0; step < 25; step += 1) {
        const node = pick(random, nodes);
        const action = integer(random, 0, 5);
        if (action === 0) node.campaign();
        else if (action === 1) node.renew();
        else if (action === 2) node.resign();
        else if (action === 3) node.heartbeat();
        else if (action === 4) node.join();
        else if (node.isLeader()) {
          const outcome = node.write(() => step, { kind: 'step' });
          written.push(outcome.index);
          assert.equal(outcome.fence, outcome.term, `seed ${seed}: fence and term diverged`);
        }
        const leader = nodes[0].leader();
        if (leader) {
          assert.ok(leader.fence >= lastFence, `seed ${seed}: fence went backwards`);
          lastFence = leader.fence;
          const holders = nodes.filter((candidate) => candidate.isLeader());
          assert.ok(holders.length <= 1, `seed ${seed}: ${holders.length} nodes think they lead`);
        }
      }
      const entries = nodes[0].log();
      assert.deepEqual(entries.map((entry) => entry.index), written, `seed ${seed}: log order does not match the writes`);
      for (const entry of entries) {
        assert.equal(entry.term, entry.fence, `seed ${seed}: entry fence is not its term`);
      }
      assert.equal(nodes[0].lastIndex(), written.length);
    } finally {
      db.close();
    }
  });
}

for (let seed = 1; seed <= 15; seed += 1) {
  fuzz(`cluster follower catches up through duplicates seed ${seed}`, () => {
    const random = mulberry32(seed * 32452843);
    const source = new Qeed(':memory:', { autoSweep: false });
    const target = new Qeed(':memory:', { autoSweep: false });
    try {
      const leader = source.cluster('jobs', { nodeId: 'a', lease: 60_000 });
      leader.campaign();
      const total = integer(random, 3, 12);
      for (let index = 0; index < total; index += 1) leader.write(() => index, { kind: 'item' });

      const follower = target.cluster('jobs', { nodeId: 'f' });
      const seen = [];
      let cursor = 0;
      for (let round = 0; round < 6 && cursor < total; round += 1) {
        const batch = leader.exportLog({ since: cursor });
        const withDuplicates = [];
        for (const entry of batch) {
          if (random() < 0.3 && withDuplicates.length > 0) withDuplicates.push(withDuplicates[withDuplicates.length - 1]);
          withDuplicates.push(entry);
        }
        follower.applyLog(withDuplicates, (entry) => seen.push(entry.index));
        cursor = follower.appliedIndex();
      }
      assert.equal(follower.appliedIndex(), total, `seed ${seed}: follower did not catch up`);
      assert.deepEqual(seen, Array.from({ length: total }, (unused, index) => index + 1), `seed ${seed}: an entry was applied twice or skipped`);
    } finally {
      source.close();
      target.close();
    }
  });
}

for (let seed = 1; seed <= 15; seed += 1) {
  fuzz(`cluster follower rejects a corrupted stream seed ${seed}`, () => {
    const random = mulberry32(seed * 49979687);
    const source = new Qeed(':memory:', { autoSweep: false });
    const target = new Qeed(':memory:', { autoSweep: false });
    try {
      const leader = source.cluster('jobs', { nodeId: 'a', lease: 60_000 });
      leader.campaign();
      for (let index = 0; index < 6; index += 1) leader.write(() => index);
      const entries = leader.exportLog();
      const good = entries.slice(0, integer(random, 1, 4));
      const follower = target.cluster('jobs', { nodeId: 'f' });
      follower.applyLog(good, () => {});
      const applied = follower.appliedIndex();
      const corruption = pick(random, [
        [{ index: applied + 5 }],
        [{ index: applied + 1, kind: 'x' }, { index: applied + 4 }],
        [null],
        [{ index: 0 }]
      ]);
      assert.throws(() => follower.applyLog(corruption, () => {}), (error) => error.code === 'QEED_CLUSTER', `seed ${seed}: corruption was accepted`);
      assert.equal(follower.appliedIndex(), applied, `seed ${seed}: the applied index moved past the corruption`);
    } finally {
      source.close();
      target.close();
    }
  });
}

for (let seed = 1; seed <= 15; seed += 1) {
  fuzz(`crdt compaction then sync converges seed ${seed}`, () => {
    const random = mulberry32(seed * 86028121);
    const stores = [new Qeed(':memory:'), new Qeed(':memory:'), new Qeed(':memory:')];
    try {
      const replicas = stores.map((store, index) => store.crdt({ replicaId: `c${index}` }));
      const docs = replicas.map((replica) => replica.doc('doc'));
      for (let step = 0; step < 18; step += 1) {
        const doc = pick(random, docs);
        const kind = integer(random, 0, 5);
        if (kind === 0) doc.set('a', integer(random, 0, 30));
        else if (kind === 1) doc.add('tags', integer(random, 0, 3));
        else if (kind === 2) doc.remove('tags', integer(random, 0, 3));
        else if (kind === 3) doc.insert('items', integer(random, 0, 3), `v${step}`);
        else if (kind === 4) doc.deleteAt('items', integer(random, 0, 2));
        else pick(random, replicas).compact();
      }
      for (const replica of replicas) for (const peer of replicas) replica.sync(peer);
      const settled = JSON.stringify(docs[0].value());
      for (const replica of replicas) replica.compact();
      for (const doc of docs) {
        assert.equal(JSON.stringify(doc.value()), settled, `seed ${seed}: compaction changed the settled state`);
      }
      for (const replica of replicas) for (const peer of replicas) replica.sync(peer);
      const values = docs.map((doc) => JSON.stringify(doc.value()));
      assert.equal(new Set(values).size, 1, `seed ${seed}: replicas diverged after compaction and a sync`);
      assert.equal(values[0], settled, `seed ${seed}: the settled state moved after compaction`);
    } finally {
      for (const store of stores) store.close();
    }
  });
}

for (let seed = 1; seed <= 20; seed += 1) {
  fuzz(`memory churn keeps items and vectors together seed ${seed}`, () => {
    const random = mulberry32(seed * 6700417);
    const db = new Qeed(':memory:', { autoSweep: false, fts: true });
    try {
      const memory = db.memory('notes', { maxItems: 6 });
      const words = ['deploy', 'cairo', 'lunch', 'key', 'office', 'friday', 'ada', 'notes'];
      for (let step = 0; step < 20; step += 1) {
        const action = integer(random, 0, 3);
        if (action === 0 || action === 1) {
          const text = `${pick(random, words)} ${pick(random, words)} ${integer(random, 0, 20)}`;
          memory.remember(text, { importance: random() });
        } else if (action === 2) {
          memory.prune();
        } else {
          const result = memory.recall(`${pick(random, words)} ${pick(random, words)}`, { k: integer(random, 1, 5) });
          assert.ok(result.hits.length <= 5, `seed ${seed}: recall returned too many hits`);
          const known = new Set(memory.list().map((record) => record.id));
          for (const hit of result.hits) assert.ok(known.has(hit.id), `seed ${seed}: a hit was not a stored memory`);
        }
        const stats = memory.stats();
        assert.equal(stats.items, stats.vectors, `seed ${seed}: items and vectors drifted apart`);
        assert.ok(stats.items <= 6, `seed ${seed}: the capacity policy was not applied`);
      }
    } finally {
      db.close();
    }
  });
}

for (let seed = 1; seed <= 10; seed += 1) {
  fuzz(`memory recall is stable for the same query seed ${seed}`, () => {
    const random = mulberry32(seed * 2654435761);
    const db = new Qeed(':memory:', { autoSweep: false, fts: true });
    try {
      const memory = db.memory('notes');
      const words = ['alpha', 'beta', 'gamma', 'delta', 'deploy', 'cairo'];
      for (let index = 0; index < 8; index += 1) {
        memory.remember(`${pick(random, words)} ${pick(random, words)} item ${index}`, { importance: random() });
      }
      const query = `${pick(random, words)} ${pick(random, words)}`;
      const first = memory.recall(query, { k: 3, touch: false }).hits.map((hit) => hit.id);
      const second = memory.recall(query, { k: 3, touch: false }).hits.map((hit) => hit.id);
      assert.deepEqual(first, second, `seed ${seed}: the same query returned a different order`);
    } finally {
      db.close();
    }
  });
}

for (let seed = 1; seed <= 10; seed += 1) {
  fuzz(`branch merge keeps both sides seed ${seed}`, () => {
    const random = mulberry32(seed * 999983);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-f-'));
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file, { autoSweep: false });
    const branchPath = path.join(dir, '.qeed-branches', 'app.sqlite.work.sqlite');
    try {
      const keys = ['a', 'b', 'c', 'd', 'e'];
      for (const key of keys) if (random() < 0.6) db.set(key, `mine-${key}`);
      db.branch('work');
      const branch = new Qeed(branchPath, { autoSweep: false });
      const theirs = new Map();
      for (const key of keys) {
        if (random() < 0.6) {
          const value = `theirs-${key}`;
          branch.set(key, value);
          theirs.set(key, value);
        }
      }
      const mine = new Map(keys.filter((key) => db.get(key) !== undefined).map((key) => [key, db.get(key)]));
      branch.close();
      const strategy = pick(random, ['newest', 'branch', 'ours']);
      const first = db.mergeBranch('work', { strategy });
      for (const [key, value] of theirs) {
        if (strategy === 'ours' && mine.has(key)) continue;
        assert.equal(db.get(key), value, `seed ${seed}: the branch value for ${key} did not land under ${strategy}`);
      }
      for (const [key, value] of mine) {
        if (theirs.has(key) && (strategy === 'branch' || strategy === 'newest')) continue;
        assert.equal(db.get(key), value, `seed ${seed}: a local value for ${key} was lost under ${strategy}`);
      }
      const second = db.mergeBranch('work', { strategy });
      assert.equal(second.added, 0, `seed ${seed}: a second merge added something`);
      assert.equal(second.updated, 0, `seed ${seed}: a second merge updated something`);
      const expectedScan = new Set([...mine.keys(), ...theirs.keys()]).size;
      assert.equal(first.scanned, expectedScan, `seed ${seed}: the scan count does not match the branch`);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (let seed = 1; seed <= 10; seed += 1) {
  fuzz(`sharded query matches a single file seed ${seed}`, () => {
    const random = mulberry32(seed * 756839);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-shard-fuzz-'));
    const files = [0, 1, 2, 3].map((index) => path.join(dir, `s${index}.sqlite`));
    const singleFile = path.join(dir, 'single.sqlite');
    const sharded = Qeed.sharded(files, { autoSweep: false });
    const single = new Qeed(singleFile, { autoSweep: false });
    try {
      const total = integer(random, 5, 25);
      for (let index = 0; index < total; index += 1) {
        const key = `k${integer(random, 0, 40)}`;
        const value = { n: integer(random, 0, 50), even: random() < 0.5 };
        sharded.set(key, value);
        single.set(key, value);
      }
      assert.equal(sharded.query().count(), single.query().count(), `seed ${seed}: counts differ`);
      const shardedRows = sharded.query().sort('key', 'asc').get();
      const singleRows = single.query().sort('key', 'asc').get();
      assert.deepEqual(shardedRows.map((row) => row.key), singleRows.map((row) => row.key), `seed ${seed}: key order differs`);
      const limit = integer(random, 1, 5);
      const offset = integer(random, 0, 3);
      assert.deepEqual(
        sharded.query().sort('key', 'asc').offset(offset).limit(limit).get().map((row) => row.key),
        single.query().sort('key', 'asc').offset(offset).limit(limit).get().map((row) => row.key),
        `seed ${seed}: a windowed page differs`
      );
      const threshold = integer(random, 0, 50);
      assert.equal(
        sharded.query().where('n', '>=', threshold).count(),
        single.query().where('n', '>=', threshold).count(),
        `seed ${seed}: a filter count differs`
      );
    } finally {
      sharded.close();
      single.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the fuzz cases above behave as expected', async (t) => {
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
    for (const failure of failures.slice(0, 20)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} of ${cases.length} fuzz cases failed`);
  t.diagnostic(`fuzz suite: ${cases.length} distinct cases`);
});
