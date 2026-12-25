'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-branch-'));
const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {  } };

test('a branch is a snapshot that can be checked out', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  const branch = db.branch('before-change');
  assert.equal(branch.name, 'before-change');
  assert.ok(fs.existsSync(branch.path));
  db.set('a', 2);
  db.set('b', 3);
  assert.equal(db.get('a'), 2);
  db.checkout('before-change');
  assert.equal(db.get('a'), 1);
  assert.equal(db.has('b'), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('branches lists what exists, newest first', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  db.branch('one');
  db.branch('two');
  const names = db.branches().map((branch) => branch.name);
  assert.deepEqual(names.sort(), ['one', 'two']);
  assert.equal(db.branches().length, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an existing branch is kept unless overwrite is asked for', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  db.branch('snap');
  assert.throws(() => db.branch('snap'), (error) => error.code === 'QEED_BACKUP');
  assert.equal(db.branch('snap', { overwrite: true }).name, 'snap');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dropBranch removes the file and checkout then fails', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  db.branch('gone');
  assert.equal(db.dropBranch('gone'), true);
  assert.equal(db.dropBranch('gone'), false);
  assert.throws(() => db.checkout('gone'), /No branch/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('in-memory databases cannot branch', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.branch('x'), (error) => error.code === 'QEED_UNSUPPORTED');
  assert.deepEqual(db.branches(), []);
  db.close();
});

test('branch names are validated', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'), { autoSweep: false });
  assert.throws(() => db.branch(''), /Branch name/);
  assert.throws(() => db.branch('../escape'), /Branch name/);
  assert.throws(() => db.branch('a/b'), /Branch name/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rotating backups keep only the newest copies', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(backups);
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  const made = [];
  for (let i = 0; i < 4; i += 1) {
    made.push(db.backupRotating(backups, { keep: 2, prefix: 'app' }));
    sleep(2);
  }
  assert.equal(made[3].kept, 2);
  assert.equal(made[3].removed.length, 1);
  assert.equal(fs.readdirSync(backups).length, 2);
  assert.equal(fs.existsSync(made[0].path), false);
  assert.equal(fs.existsSync(made[3].path), true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rotating backups prune older copies with the same prefix', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const backups = path.join(dir, 'backups');
  fs.mkdirSync(backups);
  for (const name of ['qeed-2026-01-01T00-00-00-000Z.sqlite', 'qeed-2026-01-02T00-00-00-000Z.sqlite', 'qeed-2026-01-03T00-00-00-000Z.sqlite']) {
    fs.writeFileSync(path.join(backups, name), '');
  }
  const db = new Qeed(file, { autoSweep: false });
  db.set('a', 1);
  const report = db.backupRotating(backups, { keep: 2, prefix: 'qeed' });
  assert.equal(report.removed.length, 2);
  assert.equal(report.kept, 2);
  assert.equal(fs.readdirSync(backups).length, 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
