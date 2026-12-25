'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-tombstones-'));

test('a delete records a tombstone', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('a', 1);
    db.delete('a');
    const tombstones = db.tombstones();
    assert.equal(tombstones.length, 1);
    assert.equal(tombstones[0].key, 'a');
    assert.equal(tombstones[0].namespace, 'default');
    assert.ok(tombstones[0].deletedAt > 0);
  } finally {
    db.close();
  }
});

test('deleting a key that is not there records nothing', () => {
  const db = new Qeed(':memory:');
  try {
    assert.equal(db.delete('missing'), false);
    assert.deepEqual(db.tombstones(), []);
  } finally {
    db.close();
  }
});

test('writing a key again clears its tombstone', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('a', 1);
    db.delete('a');
    assert.equal(db.tombstones().length, 1);
    db.set('a', 2);
    assert.deepEqual(db.tombstones(), []);
    assert.equal(db.get('a'), 2);
  } finally {
    db.close();
  }
});

test('a delete inside a branch reaches the live database on merge', () => {
  const dir = tmp();
  const live = new Qeed(path.join(dir, 'live.sqlite'));
  try {
    live.set('a', 1);
    live.set('b', 2);
    live.set('c', 3);
    const made = live.branch('work');
    const branch = new Qeed(made.path);
    branch.delete('b');
    assert.equal(branch.tombstones().length, 1);
    branch.close();
    const report = live.mergeBranch('work');
    assert.equal(report.deleted, 1);
    assert.equal(live.get('b'), undefined, 'the delete inside the branch did not survive the merge');
    assert.equal(live.get('a'), 1);
    assert.equal(live.get('c'), 3);
    assert.equal(live.tombstones().some((row) => row.key === 'b'), true);
  } finally {
    live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a live write newer than the branch delete wins', () => {
  const dir = tmp();
  const live = new Qeed(path.join(dir, 'live.sqlite'));
  try {
    live.set('a', 'old');
    const made = live.branch('work');
    const branch = new Qeed(made.path);
    branch.delete('a');
    branch.close();
    const started = Date.now();
    while (Date.now() - started < 5) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
    live.set('a', 'rewritten');
    const report = live.mergeBranch('work');
    assert.equal(live.get('a'), 'rewritten', 'the branch delete removed a value written after it');
    assert.equal(report.kept >= 1, true);
    assert.equal(report.conflicts.some((conflict) => conflict.key === 'a' && conflict.winner === 'ours'), true);
  } finally {
    live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dry run reports the branch delete and changes nothing', () => {
  const dir = tmp();
  const live = new Qeed(path.join(dir, 'live.sqlite'));
  try {
    live.set('a', 1);
    const made = live.branch('work');
    const branch = new Qeed(made.path);
    branch.delete('a');
    branch.close();
    const report = live.mergeBranch('work', { dryRun: true });
    assert.equal(report.deleted, 1);
    assert.equal(live.get('a'), 1, 'a dry run deleted a key');
    assert.deepEqual(live.tombstones(), []);
  } finally {
    live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch file without a tombstone table still merges', () => {
  const dir = tmp();
  const file = path.join(dir, 'live.sqlite');
  const live = new Qeed(file);
  try {
    live.set('a', 1);
    const made = live.branch('old');
    const raw = new BetterSqlite3(made.path);
    raw.exec('DROP TABLE qeed_tombstones');
    raw.close();
    const report = live.mergeBranch('old');
    assert.equal(report.scanned, 1);
    assert.equal(live.get('a'), 1);
  } finally {
    live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dump carries the tombstones into the rebuilt file', () => {
  const dir = tmp();
  const source = new Qeed(path.join(dir, 'source.sqlite'));
  const dump = path.join(dir, 'dump.sql');
  try {
    source.set('kept', 1);
    source.set('gone', 2);
    source.delete('gone');
    source.dump(dump);
    const target = path.join(dir, 'rebuilt.sqlite');
    const raw = new BetterSqlite3(target);
    raw.exec(fs.readFileSync(dump, 'utf8'));
    raw.close();
    const restored = new Qeed(target);
    try {
      assert.deepEqual(restored.tombstones().map((row) => row.key), ['gone']);
      assert.equal(restored.get('kept'), 1);
    } finally {
      restored.close();
    }
  } finally {
    source.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a file written before tombstones existed is migrated on open', () => {
  const dir = tmp();
  const file = path.join(dir, 'old.sqlite');
  const db = new Qeed(file);
  db.set('a', 1);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.exec('DROP TABLE qeed_tombstones');
  raw.prepare("UPDATE qeed_meta SET value = '2' WHERE name = 'schema_version'").run();
  raw.close();
  const again = new Qeed(file);
  try {
    assert.equal(again.stats().schemaVersion, 3);
    again.delete('a');
    assert.equal(again.tombstones().length, 1);
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
