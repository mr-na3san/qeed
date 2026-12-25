'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-crdt-'));
const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };

function pair() {
  const a = new Qeed(':memory:');
  const b = new Qeed(':memory:');
  return { a, b, ca: a.crdt({ replicaId: 'a' }), cb: b.crdt({ replicaId: 'b' }) };
}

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

test('a register takes the value with the later clock', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('profile');
  const second = cb.doc('profile');
  first.set('name', 'Ada');
  sleep(2);
  second.set('name', 'Grace');
  ca.sync(cb);
  assert.equal(first.get('name'), 'Grace');
  assert.equal(second.get('name'), 'Grace');
  assert.deepEqual(first.value(), second.value());
  a.close();
  b.close();
});

test('a concurrent register converges to the same winner on both replicas', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('profile');
  const second = cb.doc('profile');
  first.set('name', 'Ada');
  second.set('name', 'Grace');
  ca.sync(cb);
  assert.equal(first.get('name'), second.get('name'));
  a.close();
  b.close();
});

test('an add that the remover never saw survives the remove', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('tags');
  const second = cb.doc('tags');
  first.add('tags', 'x');
  ca.sync(cb);
  second.remove('tags', 'x');
  first.add('tags', 'x');
  ca.sync(cb);
  assert.deepEqual(first.value().tags, ['x']);
  assert.deepEqual(second.value().tags, ['x']);
  a.close();
  b.close();
});

test('removing an element both replicas saw removes it everywhere', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('tags');
  const second = cb.doc('tags');
  first.add('tags', 'x');
  first.add('tags', 'y');
  ca.sync(cb);
  second.remove('tags', 'x');
  ca.sync(cb);
  assert.deepEqual(first.value().tags, ['y']);
  assert.deepEqual(second.value().tags, ['y']);
  a.close();
  b.close();
});

test('a set field keeps concurrent adds from both replicas', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('tags');
  const second = cb.doc('tags');
  first.add('tags', 'x');
  second.add('tags', 'y');
  ca.sync(cb);
  assert.deepEqual(first.value().tags.sort(), ['x', 'y']);
  assert.deepEqual(second.value().tags.sort(), ['x', 'y']);
  a.close();
  b.close();
});

test('concurrent inserts converge to one order', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('list');
  const second = cb.doc('list');
  first.insert('list', 0, 'from-a');
  second.insert('list', 0, 'from-b');
  ca.sync(cb);
  assert.deepEqual(first.value().list, second.value().list);
  assert.equal(first.value().list.length, 2);
  assert.deepEqual([...first.value().list].sort(), ['from-a', 'from-b']);
  a.close();
  b.close();
});

test('an insert in the middle lands in the right place', () => {
  const { a, ca } = pair();
  const doc = ca.doc('list');
  doc.insert('list', 0, 'a');
  doc.insert('list', 1, 'c');
  doc.insert('list', 1, 'b');
  assert.deepEqual(doc.value().list, ['a', 'b', 'c']);
  a.close();
});

test('a deleted sequence entry disappears on every replica', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('list');
  const second = cb.doc('list');
  first.insert('list', 0, 'a');
  first.insert('list', 1, 'b');
  ca.sync(cb);
  second.deleteAt('list', 0);
  ca.sync(cb);
  assert.deepEqual(first.value().list, ['b']);
  assert.deepEqual(second.value().list, ['b']);
  a.close();
  b.close();
});

test('two replicas that receive the same operations in opposite orders agree', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('doc');
  const second = cb.doc('doc');
  first.set('title', 'A');
  first.add('tags', 'x');
  first.insert('items', 0, 'a1');
  second.set('title', 'B');
  second.add('tags', 'y');
  second.insert('items', 0, 'b1');

  const left = new Qeed(':memory:');
  const right = new Qeed(':memory:');
  const cl = left.crdt({ replicaId: 'left' });
  const cr = right.crdt({ replicaId: 'right' });
  cl.applyOps([...ca.exportOps(), ...cb.exportOps()]);
  cr.applyOps([...cb.exportOps(), ...ca.exportOps()]);
  ca.sync(cb);
  assert.deepEqual(cl.doc('doc').value(), cr.doc('doc').value());
  assert.deepEqual(cl.doc('doc').value(), first.value());
  left.close();
  right.close();
  a.close();
  b.close();
});

test('applying the same operations twice changes nothing', () => {
  const { a, ca } = pair();
  const doc = ca.doc('doc');
  doc.set('title', 'A');
  doc.add('tags', 'x');
  const ops = ca.exportOps();
  const before = JSON.stringify(doc.value());
  const again = ca.applyOps(ops);
  assert.equal(again.applied, 0);
  assert.equal(again.skipped, ops.length);
  assert.equal(JSON.stringify(doc.value()), before);
  a.close();
});

test('sync reports what crossed in each direction', () => {
  const { a, b, ca, cb } = pair();
  ca.doc('doc').set('title', 'A');
  cb.doc('doc').set('body', 'B');
  const first = ca.sync(cb);
  assert.equal(first.sent, 1);
  assert.equal(first.received, 1);
  assert.deepEqual(ca.sync(cb), { sent: 0, received: 0 });
  a.close();
  b.close();
});

test('a replica keeps its operations across a reopen', () => {
  const dir = tmp();
  const file = path.join(dir, 'r.sqlite');
  const first = new Qeed(file, { autoSweep: false });
  const replica = first.crdt({ replicaId: 'persisted' });
  replica.doc('doc').set('title', 'A');
  replica.doc('doc').add('tags', 'x');
  first.close();

  const second = new Qeed(file, { autoSweep: false });
  const again = second.crdt({ replicaId: 'persisted' });
  assert.equal(again.size(), 2);
  assert.deepEqual(again.doc('doc').value(), { title: 'A', tags: ['x'] });
  const other = new Qeed(':memory:');
  const peer = other.crdt({ replicaId: 'peer' });
  again.sync(peer);
  assert.deepEqual(peer.doc('doc').value(), { title: 'A', tags: ['x'] });
  second.close();
  other.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a document value carries scalars, sets and sequences together', () => {
  const { a, ca } = pair();
  const doc = ca.doc('mixed');
  doc.set('count', 2);
  doc.add('tags', 'x');
  doc.insert('items', 0, 'one');
  assert.deepEqual(doc.value(), { count: 2, tags: ['x'], items: ['one'] });
  assert.deepEqual(ca.documents(), ['mixed']);
  assert.equal(ca.size(), 3);
  a.close();
});

test('random concurrent edits converge over many seeds', () => {
  for (let seed = 1; seed <= 100; seed += 1) {
    const random = mulberry32(seed * 2654435761);
    const stores = [new Qeed(':memory:'), new Qeed(':memory:'), new Qeed(':memory:')];
    const replicas = stores.map((store, index) => store.crdt({ replicaId: `r${index}` }));
    const docs = replicas.map((replica) => replica.doc('doc'));
    const fields = ['a', 'b', 'tags', 'items'];
    for (let step = 0; step < 12; step += 1) {
      const doc = docs[Math.floor(random() * replicas.length)];
      const field = fields[Math.floor(random() * fields.length)];
      const kind = Math.floor(random() * 5);
      if (kind === 0) doc.set(field, Math.floor(random() * 100));
      else if (kind === 1) doc.add('tags', Math.floor(random() * 5));
      else if (kind === 2) doc.remove('tags', Math.floor(random() * 5));
      else if (kind === 3) doc.insert('items', Math.floor(random() * 3), `v${step}`);
      else doc.deleteAt('items', Math.floor(random() * 2));
    }
    for (let round = 0; round < 6; round += 1) {
      const i = Math.floor(random() * replicas.length);
      const j = Math.floor(random() * replicas.length);
      if (i !== j) replicas[i].sync(replicas[j]);
    }
    for (const replica of replicas) {
      for (const peer of replicas) if (peer !== replica) replica.sync(peer);
    }
    const values = docs.map((doc) => JSON.stringify(doc.value()));
    assert.equal(new Set(values).size, 1, `seed ${seed}: replicas disagreed: ${values.join(' | ')}`);
    for (const store of stores) store.close();
  }
});

test('bad operations are skipped instead of corrupting the replica', () => {
  const { a, ca } = pair();
  const result = ca.applyOps([
    null,
    'string',
    { kind: 'unknown', doc: 'doc', field: 'x' },
    { kind: 'register', doc: '', field: 'x', clock: { ts: 1, counter: 0, replica: 'a' } },
    { kind: 'register', doc: 'doc', field: 'x', clock: null },
    { kind: 'register', doc: 'doc', field: 'x', clock: { ts: 1, counter: 0, replica: 'a' }, value: 1 }
  ]);
  assert.equal(result.applied, 1);
  assert.equal(result.skipped, 5);
  assert.deepEqual(ca.doc('doc').value(), { x: 1 });
  a.close();
});

test('replica ids, document names and fields are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.crdt({ replicaId: '' }), /replicaId/);
  assert.throws(() => db.crdt({ replicaId: 'a'.repeat(33) }), /replicaId/);
  assert.throws(() => db.crdt({ replicaId: 'has space' }), /replicaId/);
  const replica = db.crdt({ replicaId: 'ok' });
  assert.throws(() => replica.doc(''), /Document name/);
  assert.throws(() => replica.doc('a/b'), /Document name/);
  assert.throws(() => replica.doc('doc').set('', 1), /Field name/);
  assert.throws(() => replica.applyOps('nope'), /array of operations/);
  assert.throws(() => replica.sync({}), /another Crdt replica/);
  db.close();
});

test('operations from a peer without a sequence number are kept apart', () => {
  const a = new Qeed(':memory:');
  const replica = a.crdt({ replicaId: 'a' });
  const result = replica.applyOps([
    { kind: 'register', doc: 'doc', field: 'x', value: 1, clock: { ts: 1, counter: 0, replica: 'b' } },
    { kind: 'register', doc: 'doc', field: 'y', value: 2, clock: { ts: 2, counter: 0, replica: 'b' } }
  ]);
  assert.equal(result.applied, 2);
  assert.deepEqual(replica.doc('doc').value(), { x: 1, y: 2 });
  a.close();
});

test('compaction keeps the state and drops what a tombstone already covers', () => {
  const { a, ca } = pair();
  const doc = ca.doc('doc');
  doc.set('title', 'one');
  doc.set('title', 'two');
  doc.add('tags', 'x');
  doc.remove('tags', 'x');
  doc.add('tags', 'y');
  doc.insert('items', 0, 'first');
  doc.insert('items', 1, 'second');
  doc.deleteAt('items', 1);
  const before = JSON.stringify(doc.value());
  const sizeBefore = ca.size();
  const result = ca.compact();
  assert.ok(result.dropped > 0, 'something should have been dropped');
  assert.equal(ca.size(), sizeBefore - result.dropped);
  assert.equal(JSON.stringify(doc.value()), before);
  a.close();
});

test('compaction leaves nothing to drop the second time', () => {
  const { a, ca } = pair();
  const doc = ca.doc('doc');
  doc.set('title', 'one');
  doc.set('title', 'two');
  doc.add('tags', 'x');
  ca.compact();
  const again = ca.compact();
  assert.equal(again.dropped, 0);
  assert.deepEqual(doc.value(), { title: 'two', tags: ['x'] });
  a.close();
});

test('a replica that syncs after compaction reaches the same state', () => {
  const { a, b, ca, cb } = pair();
  const doc = ca.doc('doc');
  doc.set('title', 'one');
  doc.set('title', 'two');
  doc.add('tags', 'x');
  doc.remove('tags', 'x');
  doc.add('tags', 'y');
  doc.insert('items', 0, 'a');
  ca.compact();
  ca.sync(cb);
  assert.deepEqual(cb.doc('doc').value(), doc.value());
  a.close();
  b.close();
});

test('an old add that arrives after compaction cannot resurrect a removed element', () => {
  const { a, b, ca, cb } = pair();
  const first = ca.doc('doc');
  const second = cb.doc('doc');
  first.add('tags', 'x');
  ca.sync(cb);
  second.remove('tags', 'x');
  ca.sync(cb);
  const staleOps = cb.exportOps();
  ca.compact();
  ca.applyOps(staleOps);
  assert.deepEqual(first.value().tags, [], 'the kept remove must still suppress the old add');
  ca.sync(cb);
  assert.deepEqual(first.value().tags, []);
  assert.deepEqual(second.value().tags, []);
  a.close();
  b.close();
});

test('compaction keeps a deleted entry that a live entry is anchored to', () => {
  const { a, ca } = pair();
  const doc = ca.doc('doc');
  doc.insert('items', 0, 'a');
  doc.insert('items', 1, 'b');
  doc.deleteAt('items', 0);
  const result = ca.compact();
  const survivors = ca.ops({ doc: 'doc' }).filter((op) => op.kind === 'seq-insert' || op.kind === 'seq-delete');
  assert.ok(survivors.length >= 2, 'the anchor and its tombstone both survive compaction');
  assert.deepEqual(result.documents, 1);
  assert.deepEqual(doc.value().items, ['b']);
  a.close();
});

test('compaction can be limited to one document', () => {
  const { a, ca } = pair();
  ca.doc('one').set('title', 'one');
  ca.doc('one').set('title', 'two');
  ca.doc('two').set('title', 'kept');
  const before = ca.size();
  const result = ca.compact({ doc: 'one' });
  assert.equal(result.documents, 1);
  assert.equal(ca.size(), before - result.dropped);
  assert.deepEqual(ca.doc('two').value(), { title: 'kept' });
  a.close();
});

test('compaction on an empty replica reports nothing to do', () => {
  const { a, ca } = pair();
  assert.deepEqual(ca.compact(), { documents: 0, kept: 0, dropped: 0 });
  a.close();
});

test('compaction keeps convergence over many seeds', () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const random = mulberry32(seed * 15485863);
    const stores = [new Qeed(':memory:'), new Qeed(':memory:')];
    const replicas = stores.map((store, index) => store.crdt({ replicaId: `r${index}` }));
    const docs = replicas.map((replica) => replica.doc('doc'));
    for (let step = 0; step < 14; step += 1) {
      const doc = docs[Math.floor(random() * docs.length)];
      const kind = Math.floor(random() * 5);
      if (kind === 0) doc.set('a', Math.floor(random() * 50));
      else if (kind === 1) doc.add('tags', Math.floor(random() * 4));
      else if (kind === 2) doc.remove('tags', Math.floor(random() * 4));
      else if (kind === 3) doc.insert('items', Math.floor(random() * 3), `v${step}`);
      else doc.deleteAt('items', Math.floor(random() * 2));
    }
    replicas[0].sync(replicas[1]);
    const before = JSON.stringify(docs[0].value());
    replicas[0].compact();
    replicas[1].compact();
    assert.equal(JSON.stringify(docs[0].value()), before, `seed ${seed}: compaction changed the state`);
    replicas[0].sync(replicas[1]);
    assert.equal(JSON.stringify(docs[1].value()), before, `seed ${seed}: replicas diverged after compaction`);
    for (const store of stores) store.close();
  }
});
