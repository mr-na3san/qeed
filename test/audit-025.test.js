'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function processStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    return fields[19] === undefined ? null : fields[19];
  } catch (error) {
    return null;
  }
}

const withDir = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit25-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

function plant(dir, file, name, content) {
  const lockDir = `${file}.locks`;
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, name), typeof content === 'string' ? content : JSON.stringify(content));
}

test('a holder that exists but cannot be signalled still blocks restore', () => {
  const start = processStart(1);
  if (start === null) return;
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const backup = path.join(dir, 'app.backup');
    const db = new Qeed(file);
    db.set('a', 1);
    db.backup(backup);
    try {
      plant(dir, file, '1-holder.holder', { pid: 1, start, openedAt: Date.now() });
      assert.throws(() => db.restore(backup), (error) => error.code === 'QEED_RESTORE_IN_USE');
      assert.equal(db.get('a'), 1);
    } finally {
      db.close();
    }
  });
});

test('a holder whose start time does not match a live pid is stale', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const backup = path.join(dir, 'app.backup');
    const db = new Qeed(file);
    db.set('a', 1);
    db.backup(backup);
    db.set('b', 2);
    try {
      plant(dir, file, 'forged.holder', { pid: 1, start: 'not-the-real-start', openedAt: Date.now() });
      db.restore(backup);
      assert.equal(db.get('a'), 1);
      assert.equal(db.get('b'), undefined);
    } finally {
      db.close();
    }
  });
});

test('junk holder files do not block restore or opening', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const backup = path.join(dir, 'app.backup');
    const db = new Qeed(file);
    db.set('a', 1);
    db.backup(backup);
    try {
      const dead = 2 ** 22 + 7;
      plant(dir, file, 'dead.holder', { pid: dead, start: '1', openedAt: Date.now() });
      plant(dir, file, 'words.holder', { pid: 'abc', start: '1', openedAt: Date.now() });
      plant(dir, file, 'zero.holder', { pid: 0, start: '1', openedAt: Date.now() });
      plant(dir, file, 'negative.holder', { pid: -5, start: '1', openedAt: Date.now() });
      plant(dir, file, 'broken.holder', 'not json at all');
      plant(dir, file, 'restore.marker', { pid: dead, start: '1', at: Date.now() });
      const second = new Qeed(file);
      second.close();
      db.restore(backup);
      assert.equal(db.get('a'), 1);
      const left = fs.readdirSync(`${file}.locks`);
      for (const junk of ['dead.holder', 'words.holder', 'zero.holder', 'negative.holder', 'broken.holder', 'restore.marker']) {
        assert.ok(!left.includes(junk), `${junk} was not pruned`);
      }
    } finally {
      db.close();
    }
  });
});

test('a stale restore marker does not stop a handle from opening', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    db.set('a', 1);
    db.close();
    plant(dir, file, 'restore.marker', { pid: 2 ** 22 + 9, start: '1', at: Date.now() });
    const reopened = new Qeed(file);
    try {
      assert.equal(reopened.get('a'), 1);
    } finally {
      reopened.close();
    }
  });
});

test('a detached handle reads the old file and says so in the README', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    try {
      db.set('a', 1);
      const other = path.join(dir, 'other.sqlite');
      const scratch = new Qeed(other);
      scratch.set('z', 26);
      scratch.close();
      fs.copyFileSync(other, path.join(dir, 'swap.sqlite'));
      fs.renameSync(path.join(dir, 'swap.sqlite'), file);
      assert.equal(db.get('a'), 1);
      assert.throws(() => db.set('b', 2), (error) => error.code === 'QEED_FILE_REPLACED');
    } finally {
      db.close();
    }
  });
});

test('a restore attempt on a memory handle leaves nothing behind', () => {
  withDir((dir) => {
    const cwd = process.cwd();
    process.chdir(dir);
    const db = new Qeed(':memory:');
    try {
      db.set('a', 1);
      assert.throws(() => db.restore(path.join(dir, 'missing.backup')), (error) => error.code === 'QEED_BACKUP');
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally {
      db.close();
      process.chdir(cwd);
    }
  });
});
