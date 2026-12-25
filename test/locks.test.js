'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Qeed = require('..');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-lock-'));

test('a lock is held until it is released', () => {
  const db = new Qeed(':memory:');
  const lock = db.acquireLock('job');
  assert.ok(lock.token);
  assert.equal(db.acquireLock('job'), null);
  assert.equal(db.releaseLock('job', lock.token), true);
  assert.ok(db.acquireLock('job'));
  db.close();
});

test('a lock cannot be released with the wrong token', () => {
  const db = new Qeed(':memory:');
  const lock = db.acquireLock('job');
  assert.equal(db.releaseLock('job', 'not-the-token'), false);
  assert.ok(db.locks().some((entry) => entry.name === 'job'));
  assert.equal(db.releaseLock('job', lock.token), true);
  db.close();
});

test('an expired lock can be taken over', () => {
  const db = new Qeed(':memory:');
  const first = db.acquireLock('job', { ttl: 5 });
  const until = Date.now() + 20;
  while (Date.now() < until) {  }
  const second = db.acquireLock('job');
  assert.ok(second);
  assert.notEqual(second.token, first.token);
  assert.equal(db.releaseLock('job', first.token), false);
  db.close();
});

test('renewing a lock extends it and needs the right token', () => {
  const db = new Qeed(':memory:');
  const lock = db.acquireLock('job', { ttl: 1000 });
  const renewed = db.renewLock('job', lock.token, 60_000);
  assert.ok(renewed.expiresAt > lock.expiresAt);
  assert.equal(db.renewLock('job', 'nope', 1000), null);
  db.close();
});

test('locks() never returns tokens', () => {
  const db = new Qeed(':memory:');
  db.acquireLock('a', { owner: 'worker-1' });
  db.acquireLock('b');
  const listed = db.locks();
  assert.equal(listed.length, 2);
  for (const entry of listed) assert.equal('token' in entry, false);
  assert.equal(listed[0].owner, 'worker-1');
  db.close();
});

test('withLock releases the lock even when the callback throws', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.withLock('job', () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(db.locks(), []);
  assert.equal(db.withLock('job', () => 'done'), 'done');
  db.close();
});

test('withLock waits for a lock whose lease runs out', () => {
  const db = new Qeed(':memory:');
  db.acquireLock('job', { ttl: 40 });
  const value = db.withLock('job', () => 7, { wait: 1000 });
  assert.equal(value, 7);
  assert.deepEqual(db.locks(), []);
  db.close();
});

test('withLock throws QEED_LOCK when the wait runs out', () => {
  const db = new Qeed(':memory:');
  db.acquireLock('job', { ttl: 60_000 });
  assert.throws(() => db.withLock('job', () => 1, { wait: 20 }), (error) => error.code === 'QEED_LOCK');
  db.close();
});

test('another process cannot take a held lock', () => {
  const dir = tmp();
  const file = path.join(dir, 'locks.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  const lock = db.acquireLock('shared', { ttl: 60_000 });
  const output = execFileSync(process.execPath, ['-e', `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000 });
process.stdout.write(db.acquireLock('shared') === null ? 'blocked' : 'acquired');
db.close();
`, root, file], { cwd: root }).toString();
  assert.equal(output, 'blocked');
  assert.equal(db.releaseLock('shared', lock.token), true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lock names and ttls are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.acquireLock(''), /Lock name/);
  assert.throws(() => db.acquireLock('a'.repeat(257)), /Lock name/);
  assert.throws(() => db.acquireLock('job', { ttl: 0 }), /ttl/);
  assert.throws(() => db.acquireLock('job', { ttl: 1.5 }), /ttl/);
  assert.throws(() => db.acquireLock('job', { ttl: 25 * 60 * 60 * 1000 }), /ttl/);
  db.close();
});

test('purge removes lapsed locks', () => {
  const db = new Qeed(':memory:');
  db.acquireLock('short', { ttl: 5 });
  const until = Date.now() + 20;
  while (Date.now() < until) {  }
  assert.equal(db.purgeLocks(), 1);
  db.close();
});
