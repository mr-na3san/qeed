'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-restore-'));

const backupOf = (dir, fill) => {
  const source = path.join(dir, 'source.sqlite');
  const db = new Qeed(source);
  fill(db);
  const backup = path.join(dir, 'backup.sqlite');
  db.backup(backup);
  db.close();
  return { source, backup };
};

test('a dry run reports what a restore would do and writes nothing', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => {
      db.set('a', 1);
      db.set('b', 2);
    });
    const target = path.join(dir, 'restored.sqlite');
    const preview = Qeed.restoreTo(backup, target, { dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.ok, true);
    assert.equal(preview.keys, 2);
    assert.equal(preview.schemaVersion, 3);
    assert.ok(preview.sourceBytes > 0);
    assert.equal(preview.targetExists, false);
    assert.equal(preview.wouldOverwrite, false);
    assert.deepEqual(preview.namespaces, [{ namespace: 'default', keys: 2 }]);
    assert.ok(!fs.existsSync(target), 'a dry run must not create the target');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dry run says when the target is there and would be replaced', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => db.set('a', 1));
    const target = path.join(dir, 'restored.sqlite');
    fs.writeFileSync(target, 'in the way');
    const preview = Qeed.restoreTo(backup, target, { dryRun: true });
    assert.equal(preview.targetExists, true);
    assert.equal(preview.wouldOverwrite, true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'in the way');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dry run previews the namespaces after a remap without applying it', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => {
      db.set('a', 1, { namespace: 'old' });
      db.set('b', 2, { namespace: 'keep' });
    });
    const preview = Qeed.restoreTo(backup, path.join(dir, 'restored.sqlite'), { dryRun: true, remap: { old: 'new' } });
    assert.deepEqual(preview.namespaces, [{ namespace: 'keep', keys: 1 }, { namespace: 'new', keys: 1 }]);
    assert.deepEqual(preview.remap, { old: 'new' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a remap rewrites the namespace on the restored copy, not on the backup', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => {
      db.set('a', 1, { namespace: 'old' });
      db.set('b', 2, { namespace: 'keep' });
    });
    const restored = Qeed.restoreTo(backup, path.join(dir, 'restored.sqlite'), { remap: { old: 'new' } });
    assert.deepEqual(restored.stats().namespaces, [{ namespace: 'keep', keys: 1 }, { namespace: 'new', keys: 1 }]);
    assert.equal(restored.get('a', { namespace: 'new' }), 1);
    assert.equal(restored.get('a', { namespace: 'old' }), undefined);
    restored.close();
    const check = new Qeed(backup);
    assert.deepEqual(check.stats().namespaces, [{ namespace: 'keep', keys: 1 }, { namespace: 'old', keys: 1 }]);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two namespaces can be remapped in one call, and an unmapped one is untouched', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => {
      db.set('a', 1, { namespace: 'one' });
      db.set('b', 2, { namespace: 'two' });
      db.set('c', 3, { namespace: 'three' });
    });
    const restored = Qeed.restoreTo(backup, path.join(dir, 'restored.sqlite'), { remap: { one: 'first', two: 'second' } });
    assert.deepEqual(restored.stats().namespaces.map((entry) => entry.namespace), ['first', 'second', 'three']);
    restored.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a remap that is not a map of names is refused', () => {
  const dir = tmp();
  try {
    const { backup } = backupOf(dir, (db) => db.set('a', 1));
    assert.throws(() => Qeed.restoreTo(backup, path.join(dir, 'x.sqlite'), { remap: ['old'] }), /remap must be an object/);
    assert.throws(() => Qeed.restoreTo(backup, path.join(dir, 'x.sqlite'), { remap: { old: '' } }), /remap values/);
    assert.ok(!fs.existsSync(path.join(dir, 'x.sqlite')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dry run of a missing backup is refused like a real restore', () => {
  const dir = tmp();
  try {
    assert.throws(() => Qeed.restoreTo(path.join(dir, 'nothing.sqlite'), path.join(dir, 'x.sqlite'), { dryRun: true }), /No backup/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
