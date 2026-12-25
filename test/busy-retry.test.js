'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const Qeed = require('..');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-busy-'));

function holdLock(file, milliseconds) {
  const script = `const fs = require('node:fs');
const BetterSqlite3 = require(${JSON.stringify(path.join(root, 'node_modules', 'better-sqlite3'))});
const db = new BetterSqlite3(process.argv[1]);
db.exec('BEGIN IMMEDIATE');
fs.writeFileSync(process.argv[1] + '.locked', 'held');
const shared = new SharedArrayBuffer(4);
Atomics.wait(new Int32Array(shared), 0, 0, Number(process.argv[2]));
db.exec('ROLLBACK');
db.close();`;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script, file, String(milliseconds)], (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve();
    });
  });
}

async function waitForLock(file) {
  const marker = `${file}.locked`;
  const started = Date.now();
  while (!fs.existsSync(marker)) {
    if (Date.now() - started > 10_000) throw new Error('the lock holder never started');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('a write waits out a busy lock when retries are enabled', async () => {
  const dir = tmp();
  const file = path.join(dir, 'retry.sqlite');
  try {
    const setup = new Qeed(file);
    setup.set('a', 1);
    setup.close();
    const holder = holdLock(file, 400);
    await waitForLock(file);
    const db = new Qeed(file, { busyTimeout: 0, busyRetries: 40, busyRetryBudget: 5_000 });
    try {
      const started = Date.now();
      db.set('b', 2);
      assert.ok(Date.now() - started >= 50, 'the write did not wait for the lock');
      assert.equal(db.get('b'), 2);
    } finally {
      db.close();
    }
    await holder;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a write reports busy at once when retries are off', async () => {
  const dir = tmp();
  const file = path.join(dir, 'noretry.sqlite');
  try {
    const setup = new Qeed(file);
    setup.set('a', 1);
    setup.close();
    const holder = holdLock(file, 400);
    await waitForLock(file);
    const db = new Qeed(file, { busyTimeout: 0 });
    try {
      const started = Date.now();
      assert.throws(() => db.set('b', 2), (error) => error.code === 'QEED_BUSY');
      assert.ok(Date.now() - started < 400, 'the write blocked without a retry budget');
    } finally {
      db.close();
    }
    await holder;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the retry budget bounds the wait', async () => {
  const dir = tmp();
  const file = path.join(dir, 'budget.sqlite');
  try {
    const setup = new Qeed(file);
    setup.set('a', 1);
    setup.close();
    const holder = holdLock(file, 800);
    await waitForLock(file);
    const db = new Qeed(file, { busyTimeout: 0, busyRetries: 100, busyRetryBudget: 150 });
    try {
      const started = Date.now();
      assert.throws(() => db.set('b', 2), (error) => error.code === 'QEED_BUSY');
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 100 && elapsed < 800, `the write blocked for ${elapsed} ms`);
    } finally {
      db.close();
    }
    await holder;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the retry options are validated', () => {
  assert.throws(() => new Qeed(':memory:', { busyRetries: -1 }), (error) => error.name === 'ValidationError');
  assert.throws(() => new Qeed(':memory:', { busyRetries: 101 }), (error) => error.name === 'ValidationError');
  assert.throws(() => new Qeed(':memory:', { busyRetryBudget: 0 }), (error) => error.name === 'ValidationError');
  assert.throws(() => new Qeed(':memory:', { busyRetryBudget: 'later' }), (error) => error.name === 'ValidationError');
});

test('a non-busy error is not retried', () => {
  const db = new Qeed(':memory:', { busyRetries: 5, busyRetryBudget: 1_000 });
  try {
    const started = Date.now();
    assert.throws(() => db.set('', 1), (error) => error.code === 'QEED_INVALID_KEY');
    assert.ok(Date.now() - started < 500, 'a validation error was retried');
  } finally {
    db.close();
  }
});
