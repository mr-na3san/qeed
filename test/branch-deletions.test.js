'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-branch-del-'));

const open = () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  return { dir, file, db };
};

test('a key deleted after the branch was made does not come back from the merge', () => {
  const { dir, db } = open();
  db.set('keep', 1);
  db.set('gone', 2);
  db.branch('side');
  db.delete('gone');
  const report = db.mergeBranch('side');
  assert.equal(report.deleted, 1);
  assert.equal(report.added, 0);
  assert.equal(db.has('gone'), false);
  assert.deepEqual(report.conflicts[0].reason, 'deleted here since the branch was made');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a key the branch itself created is still added by the merge', () => {
  const { dir, db } = open();
  db.set('anchor', 1);
  db.branch('side');
  const side = new Qeed(path.join(dir, '.qeed-branches', 'app.sqlite.side.sqlite'));
  side.set('fresh', 'from branch');
  side.close();
  db.delete('anchor');
  const report = db.mergeBranch('side');
  assert.equal(report.added, 1);
  assert.equal(report.deleted, 1, 'anchor was deleted here after the branch was made');
  assert.equal(db.get('fresh'), 'from branch');
  assert.equal(db.has('anchor'), false, 'the deletion of a key the branch never held still stands');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readd: true restores a key that was deleted here', () => {
  const { dir, db } = open();
  db.set('gone', 2);
  db.branch('side');
  db.delete('gone');
  assert.equal(db.mergeBranch('side').deleted, 1);
  const again = db.mergeBranch('side', { readd: true });
  assert.equal(again.added, 1);
  assert.equal(db.get('gone'), 2);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a dry run counts the deletions without writing', () => {
  const { dir, db } = open();
  db.set('gone', 2);
  db.branch('side');
  db.delete('gone');
  const report = db.mergeBranch('side', { dryRun: true });
  assert.equal(report.deleted, 1);
  assert.equal(db.has('gone'), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a branch with no snapshot behaves as it did before', () => {
  const { dir, db } = open();
  db.set('a', 1);
  db.branch('side');
  const branchPath = path.join(dir, '.qeed-branches', 'app.sqlite.side.sqlite');
  fs.rmSync(`${branchPath}.keys.json`, { force: true });
  db.delete('a');
  const report = db.mergeBranch('side');
  assert.equal(report.deleted, 0);
  assert.equal(report.added, 1);
  assert.equal(db.get('a'), 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dropping a branch removes its snapshot file too', () => {
  const { dir, db } = open();
  db.set('a', 1);
  const created = db.branch('side');
  assert.equal(fs.existsSync(`${created.path}.keys.json`), true);
  assert.equal(db.dropBranch('side'), true);
  assert.equal(fs.existsSync(`${created.path}.keys.json`), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
