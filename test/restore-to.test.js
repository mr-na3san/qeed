'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Qeed = require('..');

const withDir = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-restoreto-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('restoreTo drops a crash-left -wal instead of replaying it', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const snapshot = path.join(dir, 'snapshot.sqlite');
    const script = `
      const Qeed = require(${JSON.stringify(path.resolve(__dirname, '..'))});
      const db = new Qeed(${JSON.stringify(file)});
      db.set('a', 1);
      db.backup(${JSON.stringify(snapshot)});
      db.set('b', 2);
      db.set('c', 3);
      process.exit(0);
    `;
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(fs.existsSync(`${file}-wal`), 'the crash left no -wal to test against');
    const staleWal = fs.readFileSync(`${file}-wal`);

    const restored = Qeed.restoreTo(snapshot, file, { overwrite: true });
    restored.close();

    const reopened = new Qeed(file);
    try {
      assert.deepEqual(reopened.keys().sort(), ['a']);
      assert.equal(reopened.get('b'), undefined);
      assert.equal(reopened.get('c'), undefined);
      assert.equal(reopened.verify().ok, true);
    } finally {
      reopened.close();
    }
    const freshWal = fs.existsSync(`${file}-wal`) ? fs.readFileSync(`${file}-wal`) : Buffer.alloc(0);
    assert.notDeepEqual(freshWal, staleWal, 'the stale -wal frames are still on disk');
  });
});

test('restoreTo and restore agree on the same file', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const snapshot = path.join(dir, 'snapshot.sqlite');
    const seed = new Qeed(file);
    seed.set('a', 1);
    seed.backup(snapshot);
    seed.set('b', 2);
    seed.close();

    const viaStatic = Qeed.restoreTo(snapshot, file, { overwrite: true });
    viaStatic.close();
    const afterStatic = new Qeed(file);
    const staticKeys = afterStatic.keys().sort();
    afterStatic.close();

    const writer = new Qeed(file);
    writer.set('b', 2);
    writer.close();
    const viaInstance = new Qeed(file);
    viaInstance.restore(snapshot);
    const instanceKeys = viaInstance.keys().sort();
    viaInstance.close();

    assert.deepEqual(staticKeys, ['a']);
    assert.deepEqual(instanceKeys, ['a']);
    assert.deepEqual(staticKeys, instanceKeys);
  });
});

test('a dry run on something that is not a Qeed database is a coded refusal', () => {
  withDir((dir) => {
    const empty = path.join(dir, 'empty.sqlite');
    fs.writeFileSync(empty, '');
    const junk = path.join(dir, 'junk.sqlite');
    fs.writeFileSync(junk, 'this is not a database at all');
    const target = path.join(dir, 'target.sqlite');
    for (const source of [empty, junk]) {
      assert.throws(
        () => Qeed.restoreTo(source, target, { dryRun: true }),
        (error) => error.code === 'QEED_BACKUP' && !(error instanceof Error && error.name === 'SqliteError'),
        `dry run on ${path.basename(source)}`
      );
    }
    const real = path.join(dir, 'real.sqlite');
    const db = new Qeed(real);
    db.set('a', 1);
    db.close();
    const preview = Qeed.restoreTo(real, target, { dryRun: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.keys, 1);
    assert.equal(fs.existsSync(target), false, 'a dry run must not create the target');
  });
});
