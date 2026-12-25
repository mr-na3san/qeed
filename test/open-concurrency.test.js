'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const Qeed = require('..');
const { QeedWorker } = require('../src/worker/client');
const { retrySqliteBusy } = require('../src/core/retry');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-open-'));

function openInChild(file, index) {
  const script = `const Qeed = require(${JSON.stringify(root)});
const db = new Qeed(process.argv[1]);
db.set('k' + process.argv[2], Number(process.argv[2]));
db.close();`;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script, file, String(index)], { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(`child ${index} failed: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}

test('the open retry waits out SQLITE_BUSY and gives up at its budget', () => {
  let attempts = 0;
  const value = retrySqliteBusy(() => {
    attempts += 1;
    if (attempts < 3) {
      const error = new Error('database is locked');
      error.code = 'SQLITE_BUSY';
      throw error;
    }
    return 'opened';
  }, { attempts: 10, wait: 5, budget: 1_000 });
  assert.equal(value, 'opened');
  assert.equal(attempts, 3);

  const started = Date.now();
  assert.throws(() => retrySqliteBusy(() => {
    const error = new Error('database is locked');
    error.code = 'SQLITE_BUSY';
    throw error;
  }, { attempts: 1000, wait: 20, budget: 150 }), (error) => error.code === 'SQLITE_BUSY');
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 100 && elapsed < 2_000, `the retry blocked for ${elapsed} ms`);

  let passed = 0;
  assert.throws(() => retrySqliteBusy(() => {
    passed += 1;
    const error = new Error('malformed');
    error.code = 'SQLITE_CORRUPT';
    throw error;
  }, { attempts: 10, wait: 5, budget: 1_000 }), (error) => error.code === 'SQLITE_CORRUPT');
  assert.equal(passed, 1, 'a non-busy error was retried');
});

test('four processes open one file at the same moment and all write', async () => {
  const dir = tmp();
  const file = path.join(dir, 'shared.sqlite');
  try {
    for (let round = 0; round < 3; round += 1) {
      await Promise.all([0, 1, 2, 3].map((index) => openInChild(file, round * 4 + index)));
    }
    const db = new Qeed(file);
    try {
      assert.equal(db.stats().keys, 12, 'a concurrent open lost a write');
      assert.equal(db.verify().ok, true);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opening a file another handle already has open does not report busy', () => {
  const dir = tmp();
  const file = path.join(dir, 'twice.sqlite');
  const first = new Qeed(file);
  try {
    first.set('a', 1);
    const second = new Qeed(file);
    try {
      second.set('b', 2);
      assert.equal(first.get('b'), 2);
    } finally {
      second.close();
    }
  } finally {
    first.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a worker whose open fails rejects ready instead of leaving it pending', async () => {
  const dir = tmp();
  const worker = new QeedWorker(path.join(dir, 'no-such-directory', 'db.sqlite'));
  try {
    await assert.rejects(worker.ready(), (error) => {
      assert.equal(error.code, 'QEED_OPEN', `expected the open error, received ${error.code}`);
      return true;
    });
  } finally {
    await worker.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a worker whose open fails answers later calls with a coded error', async () => {
  const dir = tmp();
  const worker = new QeedWorker(path.join(dir, 'missing', 'db.sqlite'));
  try {
    await worker.ready().catch(() => {});
    await assert.rejects(worker.get('k'), (error) => typeof error.code === 'string');
  } finally {
    await worker.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a healthy worker still opens and answers', async () => {
  const dir = tmp();
  const worker = new QeedWorker(path.join(dir, 'fine.sqlite'));
  try {
    await worker.ready();
    await worker.set('k', 1);
    assert.equal(await worker.get('k'), 1);
  } finally {
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
