'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-crdt-file-'));

test('a replica writes its operations to a file and another replica reads them', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const source = first.crdt({ replicaId: 'a' });
  const target = second.crdt({ replicaId: 'b' });
  source.doc('doc').set('title', 'hello');
  source.doc('doc').add('tags', 'x');
  source.doc('doc').insert('items', 0, 'one');

  const written = source.exportTo(file);
  assert.equal(written.ops, 3);
  assert.equal(written.appended, false);

  const read = target.applyFrom(file);
  assert.equal(read.applied, 3);
  assert.equal(read.malformed, 0);
  assert.equal(read.headers, 1);
  assert.deepEqual(target.doc('doc').value(), source.doc('doc').value());
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the file starts with a header that names the format and the version', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  const db = new Qeed(':memory:');
  const replica = db.crdt({ replicaId: 'a' });
  replica.doc('doc').set('title', 'hello');
  replica.exportTo(file);
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
  const header = JSON.parse(lines[0]);
  assert.equal(header.qeed, 'crdt');
  assert.equal(header.version, 1);
  assert.equal(header.replica, 'a');
  assert.equal(header.ops, 1);
  assert.equal(lines.length, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reading the same file twice applies nothing the second time', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const source = first.crdt({ replicaId: 'a' });
  const target = second.crdt({ replicaId: 'b' });
  source.doc('doc').set('title', 'hello');
  source.exportTo(file);
  assert.equal(target.applyFrom(file).applied, 1);
  const again = target.applyFrom(file);
  assert.equal(again.applied, 0);
  assert.equal(again.skipped, 1);
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('append mode builds a stream a peer can replay in one go', () => {
  const dir = tmp();
  const file = path.join(dir, 'stream.ndjson');
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const source = first.crdt({ replicaId: 'a' });
  const target = second.crdt({ replicaId: 'b' });
  source.doc('doc').set('title', 'one');
  source.exportTo(file, { append: true });
  source.doc('doc').set('title', 'two');
  const secondWrite = source.exportTo(file, { append: true });
  assert.equal(secondWrite.appended, true);
  const read = target.applyFrom(file);
  assert.equal(read.headers, 2);
  assert.equal(read.applied, 2);
  assert.deepEqual(target.doc('doc').value(), source.doc('doc').value());
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a line that is not JSON is counted and skipped', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const source = first.crdt({ replicaId: 'a' });
  const target = second.crdt({ replicaId: 'b' });
  source.doc('doc').set('title', 'hello');
  source.exportTo(file);
  fs.appendFileSync(file, 'this is not json\n{"kind":"nonsense"}\n', 'utf8');
  const read = target.applyFrom(file);
  assert.equal(read.applied, 1);
  assert.equal(read.malformed, 1);
  assert.equal(read.skipped, 1);
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file with no header is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  fs.writeFileSync(file, '{"kind":"register"}\n', 'utf8');
  const db = new Qeed(':memory:');
  assert.throws(() => db.crdt({ replicaId: 'a' }).applyFrom(file), (error) => {
    assert.equal(error.code, 'QEED_CRDT_FILE');
    assert.equal(error.details.reason, 'header');
    return true;
  });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file from another version is refused', () => {
  const dir = tmp();
  const file = path.join(dir, 'delta.ndjson');
  fs.writeFileSync(file, '{"qeed":"crdt","version":99}\n', 'utf8');
  const db = new Qeed(':memory:');
  assert.throws(() => db.crdt({ replicaId: 'a' }).applyFrom(file), (error) => {
    assert.equal(error.code, 'QEED_CRDT_FILE');
    assert.equal(error.details.reason, 'version');
    return true;
  });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing file, an empty file and a bad path are reported', () => {
  const dir = tmp();
  const db = new Qeed(':memory:');
  const replica = db.crdt({ replicaId: 'a' });
  assert.throws(() => replica.applyFrom(path.join(dir, 'missing.ndjson')), (error) => error.details.reason === 'unreadable');
  const empty = path.join(dir, 'empty.ndjson');
  fs.writeFileSync(empty, '', 'utf8');
  assert.throws(() => replica.applyFrom(empty), (error) => error.details.reason === 'empty');
  assert.throws(() => replica.exportTo(''), /exportTo needs a file path/);
  assert.throws(() => replica.applyFrom(''), /applyFrom needs a file path/);
  assert.throws(() => replica.exportTo(42), /exportTo needs a file path/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file round trip converges two replicas that both wrote', () => {
  const dir = tmp();
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const a = first.crdt({ replicaId: 'a' });
  const b = second.crdt({ replicaId: 'b' });
  a.doc('doc').set('title', 'from a');
  a.doc('doc').add('tags', 'a');
  b.doc('doc').set('body', 'from b');
  b.doc('doc').add('tags', 'b');

  const fromA = path.join(dir, 'a.ndjson');
  const fromB = path.join(dir, 'b.ndjson');
  a.exportTo(fromA);
  b.exportTo(fromB);
  a.applyFrom(fromB);
  b.applyFrom(fromA);

  assert.deepEqual(a.doc('doc').value(), b.doc('doc').value());
  assert.deepEqual(a.doc('doc').value().tags.sort(), ['a', 'b']);
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
