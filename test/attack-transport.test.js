'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-attack-transport-'));
let counter = 0;

function fresh(name = 'delta.ndjson') {
  counter += 1;
  return path.join(root, `${counter}-${name}`);
}

function build(ops = 5) {
  const db = new Qeed(':memory:');
  const crdt = db.crdt({ replicaId: 'a' });
  const doc = crdt.doc('doc');
  for (let index = 0; index < ops; index += 1) {
    doc.set(`field${index}`, `value${index}`);
    doc.add('tags', `tag${index}`);
  }
  return { db, crdt, doc };
}

function snapshot(crdt) {
  return JSON.stringify(crdt.doc('doc').value());
}

attack('a full export applies to a second replica', () => {
  const { db, crdt } = build(4);
  const file = fresh();
  crdt.exportTo(file);
  const target = new Qeed(':memory:');
  const other = target.crdt({ replicaId: 'b' });
  const report = other.applyFrom(file);
  assert.equal(report.applied, 8);
  assert.equal(report.malformed, 0);
  assert.equal(snapshot(other), snapshot(crdt));
  db.close();
  target.close();
});

const truncationFractions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99];

for (const fraction of truncationFractions) {
  attack(`a transport file cut at ${Math.round(fraction * 100)}% is refused or applied as a prefix`, () => {
    const { db, crdt } = build(5);
    const file = fresh();
    crdt.exportTo(file);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.slice(0, Math.floor(text.length * fraction)));
    const target = new Qeed(':memory:');
    const other = target.crdt({ replicaId: 'b' });
    try {
      try {
        other.applyFrom(file);
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError, `a plain error escaped: ${error.name}: ${error.message}`);
        assert.ok(error.code.startsWith('QEED_'));
      }
      assert.equal(target.verify().ok, true, 'a truncated transport left the target unreadable');
      const full = fresh();
      crdt.exportTo(full);
      other.applyFrom(full);
      assert.equal(snapshot(other), snapshot(crdt), 'the target did not converge once the full file arrived');
    } finally {
      target.close();
      db.close();
    }
  });
}

const garbageLines = ['', ' ', 'not json', '{}', '[]', 'null', '{"op":"unknown"}', '{"kind":1}', '{"op":{"nested":true}}', 'nul\u0000byte', '{"clock":{"counter":"x"}}', '{"op":"set","doc":"doc","field":null}', 'x'.repeat(100_000), '{"op":"set","doc":"doc","field":"f","value":1}{"op":"set"}'];

for (const [index, line] of garbageLines.entries()) {
  attack(`a garbage line #${index} ${JSON.stringify(line).slice(0, 24)} is refused or skipped without corrupting the target`, () => {
    const { db, crdt } = build(3);
    const file = fresh();
    crdt.exportTo(file);
    fs.appendFileSync(file, `${line}\n`);
    const target = new Qeed(':memory:');
    const other = target.crdt({ replicaId: 'b' });
    try {
      try {
        other.applyFrom(file);
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError, `a plain error escaped: ${error.name}: ${error.message}`);
        assert.ok(error.code.startsWith('QEED_'));
      }
      assert.equal(target.verify().ok, true);
      const full = fresh();
      crdt.exportTo(full);
      other.applyFrom(full);
      assert.equal(snapshot(other), snapshot(crdt));
    } finally {
      target.close();
      db.close();
    }
  });
}

attack('applying the same export twice changes nothing the second time', () => {
  const { db, crdt } = build(5);
  const file = fresh();
  crdt.exportTo(file);
  const target = new Qeed(':memory:');
  const other = target.crdt({ replicaId: 'b' });
  other.applyFrom(file);
  const once = snapshot(other);
  const second = other.applyFrom(file);
  assert.equal(snapshot(other), once);
  assert.equal(second.applied, 0, 'the second apply re-applied operations it had already seen');
  assert.equal(second.skipped, 10, 'the second apply did not report the duplicates it skipped');
  db.close();
  target.close();
});

attack('two replicas appending to one file converge on both sides', () => {
  const first = new Qeed(':memory:');
  const second = new Qeed(':memory:');
  const a = first.crdt({ replicaId: 'a' });
  const b = second.crdt({ replicaId: 'b' });
  a.doc('doc').set('title', 'from-a');
  b.doc('doc').set('body', 'from-b');
  const file = fresh();
  a.exportTo(file);
  b.exportTo(file, { append: true });
  a.applyFrom(file);
  b.applyFrom(file);
  assert.equal(snapshot(a), snapshot(b));
  assert.equal(a.doc('doc').get('title'), 'from-a');
  assert.equal(a.doc('doc').get('body'), 'from-b');
  first.close();
  second.close();
});

attack('a shuffled transport file merges to the same state', () => {
  const { db, crdt } = build(6);
  const file = fresh();
  crdt.exportTo(file);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const target = new Qeed(':memory:');
  const other = target.crdt({ replicaId: 'b' });
  const shuffled = fresh('shuffled.ndjson');
  fs.writeFileSync(shuffled, `${[...lines].reverse().join('\n')}\n`);
  other.applyFrom(shuffled);
  assert.equal(snapshot(other), snapshot(crdt));
  db.close();
  target.close();
});

attack('an export from an unknown replica is still applied', () => {
  const { db, crdt } = build(3);
  const file = fresh();
  crdt.exportTo(file);
  const target = new Qeed(':memory:');
  const other = target.crdt({ replicaId: 'z' });
  other.applyFrom(file);
  assert.equal(snapshot(other), snapshot(crdt));
  db.close();
  target.close();
});

attack('an empty transport file is refused or applies nothing', () => {
  const file = fresh();
  fs.writeFileSync(file, '');
  const db = new Qeed(':memory:');
  const crdt = db.crdt({ replicaId: 'a' });
  try {
    const report = crdt.applyFrom(file);
    assert.equal(report.applied, 0);
  } catch (error) {
    assert.ok(error instanceof Qeed.QeedError);
  }
  assert.equal(db.verify().ok, true);
  db.close();
});

attack('a missing transport file is refused with a coded error', () => {
  const db = new Qeed(':memory:');
  const crdt = db.crdt({ replicaId: 'a' });
  assert.throws(() => crdt.applyFrom(path.join(root, 'missing.ndjson')), (error) => {
    assert.ok(error instanceof Qeed.QeedError);
    assert.ok(error.code.startsWith('QEED_'));
    return true;
  });
  db.close();
});

attack('a directory as a transport file is refused', () => {
  const db = new Qeed(':memory:');
  const crdt = db.crdt({ replicaId: 'a' });
  assert.throws(() => crdt.applyFrom(root), (error) => {
    assert.ok(error instanceof Qeed.QeedError);
    return true;
  });
  db.close();
});

attack('a binary transport file is refused or skipped without a crash', () => {
  const file = fresh();
  fs.writeFileSync(file, Buffer.from([0x00, 0xff, 0x10, 0x7f, 0x00, 0x0a]));
  const db = new Qeed(':memory:');
  const crdt = db.crdt({ replicaId: 'a' });
  try {
    crdt.applyFrom(file);
  } catch (error) {
    assert.ok(error instanceof Qeed.QeedError);
  }
  assert.equal(db.verify().ok, true);
  db.close();
});

test('the transport attack cases behave as expected', async (t) => {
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
    t.diagnostic(`${failed} of ${cases.length} transport attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} transport attack cases failed`);
  assert.ok(cases.length >= 25, `only ${cases.length} transport attack cases ran`);
  t.diagnostic(`transport attack suite: ${cases.length} distinct cases`);
  fs.rmSync(root, { recursive: true, force: true });
});
