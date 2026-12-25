const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-open-'));

test('an open is recorded and counts up across opens', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file, { openRecord: true });
    const record = first.openRecord();
    assert.equal(record.count, 1);
    assert.equal(record.firstOpenedAt, record.lastOpenedAt);
    assert.equal(record.lastOpenedBy.pid, process.pid);
    assert.equal(record.lastOpenedBy.version, Qeed.version);
    assert.equal(record.lastOpenedBy.node, process.version);
    first.close();
    const second = new Qeed(file, { openRecord: true });
    assert.equal(second.openRecord().count, 2);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a handle that does not record still reads the record', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file, { openRecord: true });
    writer.close();
    const reader = new Qeed(file);
    assert.equal(reader.openRecord().count, 1);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nothing is recorded unless the option is on', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    assert.equal(db.openRecord(), null);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a read-only handle never writes an open record', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file, { openRecord: true });
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true, openRecord: true });
    assert.equal(reader.openRecord().count, 1);
    reader.close();
    const check = new Qeed(file);
    assert.equal(check.openRecord().count, 1);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the open record does not touch the keys the caller stores', () => {
  const db = new Qeed(':memory:', { openRecord: true });
  db.set('a', 1);
  assert.deepEqual(db.keys(), ['a']);
  assert.equal(db.stats().keys, 1);
  db.close();
});

test('the option is validated', () => {
  assert.throws(() => new Qeed(':memory:', { openRecord: 'yes' }), /openRecord/);
});

test('a corrupted record reads as absent instead of NaN, and the next open repairs it', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file, { openRecord: true });
    db.close();
    const raw = new Qeed(file);
    raw.database.statements.metaSet.run('open.count', 'not a number');
    assert.equal(raw.openRecord(), null);
    raw.close();
    const again = new Qeed(file, { openRecord: true });
    assert.equal(again.openRecord().count, 1);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
