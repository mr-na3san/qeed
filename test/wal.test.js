'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-wal-'));

test('an in-memory handle reports the memory journal and no lag', () => {
  const db = new Qeed(':memory:');
  const wal = db.wal();
  assert.equal(wal.mode, 'memory');
  assert.equal(wal.walBytes, 0);
  assert.equal(wal.checkpoints, 0);
  assert.equal(wal.lastCheckpointAt, null);
  assert.ok(wal.pageSize > 0);
  assert.ok(wal.pages > 0);
  db.close();
});

test('a file handle reports the lag, and a checkpoint clears it', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    assert.equal(db.wal().mode, 'wal');
    for (let i = 0; i < 2000; i += 1) db.set(`k:${i}`, { i });
    const busy = db.wal();
    assert.ok(busy.walBytes > 0);
    assert.equal(busy.checkpoints, 0);
    assert.equal(busy.lastCheckpointAt, null);
    db.optimize();
    const after = db.wal();
    assert.equal(after.walBytes, 0);
    assert.equal(after.checkpoints, 1);
    assert.ok(Number.isFinite(after.lastCheckpointAt));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the automatic checkpoint size is reported', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'), { walAutocheckpoint: 500 });
    assert.equal(db.wal().autoCheckpointPages, 500);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a read-only handle can read the lag', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    const wal = reader.wal();
    assert.equal(wal.mode, 'wal');
    assert.ok(wal.walBytes >= 0);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing wal file reports zero bytes rather than failing', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    db.set('a', 1);
    fs.rmSync(`${file}-wal`, { force: true });
    assert.equal(db.wal().walBytes, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wal needs an open handle', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.wal(), /closed/i);
});
