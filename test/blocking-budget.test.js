'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');
const { retryWithinBudget } = require('../src/core/retry');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-budget-'));
}

function busy() {
  return new Qeed.QeedError('Database is busy', 'QEED_BUSY', { reason: 'busy' });
}

test('a retry loop stops at its budget instead of sleeping through every attempt', () => {
  let attempts = 0;
  const started = Date.now();
  assert.throws(
    () => retryWithinBudget(() => {
      attempts += 1;
      throw busy();
    }, { attempts: 100, wait: 60_000, budget: 250 }),
    (error) => error.code === 'QEED_BUSY' && error.details.reason === 'budget'
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 200, `gave up after ${elapsed} ms, short of its 250 ms budget`);
  assert.ok(elapsed < 3_000, `blocked for ${elapsed} ms`);
  assert.ok(attempts >= 2, `only tried ${attempts} times`);
});

test('a retry loop returns as soon as the operation stops being busy', () => {
  let attempts = 0;
  const value = retryWithinBudget(() => {
    attempts += 1;
    if (attempts < 3) throw busy();
    return 'ok';
  }, { attempts: 100, wait: 10, budget: 5_000 });
  assert.equal(value, 'ok');
  assert.equal(attempts, 3);
});

test('a retry loop gives up at once on an error that is not busy', () => {
  let attempts = 0;
  const started = Date.now();
  assert.throws(
    () => retryWithinBudget(() => {
      attempts += 1;
      throw new Qeed.QeedError('gone', 'QEED_OPEN');
    }, { attempts: 100, wait: 60_000, budget: 5_000 }),
    (error) => error.code === 'QEED_OPEN'
  );
  assert.equal(attempts, 1);
  assert.ok(Date.now() - started < 500);
});

test('opening a locked file reports busy so a caller can retry', () => {
  const dir = tmp();
  const file = path.join(dir, 'locked.sqlite');
  const blocker = new BetterSqlite3(file);
  try {
    blocker.exec('CREATE TABLE t (a INTEGER)');
    blocker.exec('BEGIN EXCLUSIVE');
    assert.throws(
      () => new Qeed(file, { busyTimeout: 50 }),
      (error) => error.code === 'QEED_BUSY' && error.details.reason === 'busy'
    );
  } finally {
    try { blocker.exec('ROLLBACK'); } catch { blocker.close(); }
    blocker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reopen refuses a budget outside its range', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'db.sqlite'));
  try {
    assert.throws(() => Qeed.reopen(db, { reopenBudget: 0 }), (error) => error.name === 'ValidationError');
    assert.throws(() => Qeed.reopen(db, { reopenBudget: 600_001 }), (error) => error.name === 'ValidationError');
    db.set('still', 'open');
    assert.equal(db.get('still'), 'open');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reopen returns a working handle and closes the old one', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'db.sqlite'));
  db.set('k', 1);
  const next = Qeed.reopen(db);
  try {
    assert.equal(next.get('k'), 1);
    assert.throws(() => db.get('k'), (error) => error.code === 'QEED_CLOSED');
  } finally {
    next.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withLock refuses a wait that would block the thread for more than a minute', () => {
  const db = new Qeed(':memory:');
  try {
    assert.throws(() => db.withLock('job', () => 1, { wait: 3_600_000 }), (error) => error.name === 'ValidationError');
  } finally {
    db.close();
  }
});

test('withLock gives up inside its wait window when the lock is held', () => {
  const db = new Qeed(':memory:');
  try {
    const held = db.acquireLock('job', { ttl: 60_000 });
    assert.ok(held);
    const started = Date.now();
    assert.throws(() => db.withLock('job', () => 'never', { wait: 150 }), (error) => error.code === 'QEED_LOCK');
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3_000, `blocked for ${elapsed} ms`);
    assert.equal(db.releaseLock('job', held.token), true);
    assert.equal(db.withLock('job', () => 'ran'), 'ran');
  } finally {
    db.close();
  }
});
