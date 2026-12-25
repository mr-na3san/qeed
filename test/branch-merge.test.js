'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-'));
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  const branchPath = path.join(dir, '.qeed-branches', 'app.sqlite.work.sqlite');
  const openBranch = () => new Qeed(branchPath, { autoSweep: false });
  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, file, db, branchPath, openBranch, cleanup };
}

test('a key that only the branch has is added', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 1);
  db.branch('work');
  const branch = openBranch();
  branch.set('b', 2);
  branch.close();
  const report = db.mergeBranch('work');
  assert.equal(report.added, 1);
  assert.equal(db.get('b'), 2);
  cleanup();
});

test('a key that only the live database has is kept', () => {
  const { db, openBranch, cleanup } = setup();
  db.branch('work');
  db.set('mine', 'kept');
  const branch = openBranch();
  branch.set('theirs', 1);
  branch.close();
  db.mergeBranch('work');
  assert.equal(db.get('mine'), 'kept');
  assert.equal(db.get('theirs'), 1);
  cleanup();
});

test('the newer write wins under the newest strategy', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 'old');
  db.set('b', 'old');
  db.branch('work');
  sleep(5);
  db.set('a', 'mine newer');
  const branch = openBranch();
  sleep(5);
  branch.set('b', 'theirs newer');
  branch.close();
  const report = db.mergeBranch('work');
  assert.equal(db.get('a'), 'mine newer');
  assert.equal(db.get('b'), 'theirs newer');
  assert.equal(report.updated, 1);
  assert.equal(report.kept, 1);
  assert.deepEqual(report.conflicts.map((entry) => entry.key).sort(), ['b']);
  cleanup();
});

test('the ours strategy only fills gaps', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 'mine');
  db.branch('work');
  const branch = openBranch();
  branch.set('a', 'theirs');
  branch.set('b', 'theirs only');
  branch.close();
  const report = db.mergeBranch('work', { strategy: 'ours' });
  assert.equal(db.get('a'), 'mine');
  assert.equal(db.get('b'), 'theirs only');
  assert.equal(report.added, 1);
  assert.equal(report.updated, 0);
  cleanup();
});

test('the branch strategy overwrites every shared key', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 'mine');
  db.branch('work');
  db.set('a', 'mine again');
  const branch = openBranch();
  branch.set('a', 'theirs');
  branch.close();
  const report = db.mergeBranch('work', { strategy: 'branch' });
  assert.equal(db.get('a'), 'theirs');
  assert.equal(report.updated, 1);
  cleanup();
});

test('a dry run reports without writing', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 1);
  db.branch('work');
  const branch = openBranch();
  branch.set('b', 2);
  branch.close();
  const report = db.mergeBranch('work', { dryRun: true });
  assert.equal(report.added, 1);
  assert.equal(db.get('b'), undefined);
  cleanup();
});

test('a deletion made after the branch does not come back from the merge', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('a', 1);
  db.set('b', 2);
  db.branch('work');
  db.delete('b');
  const branch = openBranch();
  branch.close();
  const report = db.mergeBranch('work');
  assert.equal(report.added, 0);
  assert.equal(report.deleted, 1, 'the report names the deletion rather than counting it as an add');
  assert.equal(db.get('b'), undefined, 'the deletion stands');
  cleanup();
});

test('an expired key in the branch is skipped', () => {
  const { db, openBranch, cleanup } = setup();
  db.branch('work');
  const branch = openBranch();
  branch.set('short', 'lived', { ttl: 40 });
  branch.close();
  sleep(60);
  const report = db.mergeBranch('work');
  assert.equal(report.skipped, 1);
  assert.equal(db.get('short'), undefined);
  cleanup();
});

test('namespaces are respected on both sides', () => {
  const { db, openBranch, cleanup } = setup();
  db.set('k', 'default', { namespace: 'one' });
  db.branch('work');
  const branch = openBranch();
  branch.set('k', 'other', { namespace: 'two' });
  branch.close();
  db.mergeBranch('work');
  assert.equal(db.get('k', { namespace: 'one' }), 'default');
  assert.equal(db.get('k', { namespace: 'two' }), 'other');
  assert.equal(db.get('k'), undefined);
  cleanup();
});

test('every stored type survives the merge', () => {
  const { db, openBranch, cleanup } = setup();
  db.branch('work');
  const branch = openBranch();
  branch.set('object', { a: [1, 2], b: { c: true } });
  branch.set('number', 42.5);
  branch.set('text', 'hello');
  branch.set('buffer', Buffer.from('bytes'));
  branch.close();
  db.mergeBranch('work');
  assert.deepEqual(db.get('object'), { a: [1, 2], b: { c: true } });
  assert.equal(db.get('number'), 42.5);
  assert.equal(db.get('text'), 'hello');
  assert.deepEqual(db.get('buffer'), Buffer.from('bytes'));
  cleanup();
});

test('an unknown branch, a bad strategy and an in-memory database are refused', () => {
  const { db, cleanup } = setup();
  assert.throws(() => db.mergeBranch('nope'), (error) => error.code === 'QEED_NOT_FOUND');
  assert.throws(() => db.mergeBranch('work', { strategy: 'mine' }), /strategy must be/);
  assert.throws(() => db.mergeBranch('bad/name'), /Branch name/);
  const memory = new Qeed(':memory:');
  assert.throws(() => memory.mergeBranch('work'), (error) => error.code === 'QEED_UNSUPPORTED');
  memory.close();
  cleanup();
});
