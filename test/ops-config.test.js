'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-ops2-'));

test('a read-only follower sees a write after refresh', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1);
  const follower = new Qeed(file, { readonly: true });
  assert.equal(follower.get('a'), 1);
  assert.equal(follower.refresh(), false, 'nothing changed since it opened');
  writer.set('a', 2);
  assert.equal(follower.refresh(), true);
  assert.equal(follower.get('a'), 2);
  follower.close();
  writer.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refresh drops a cached value even when the writer is another process', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 'first');
  const follower = new Qeed(file);
  assert.equal(follower.get('a'), 'first');
  follower.refresh();
  writer.set('a', 'second');
  assert.equal(follower.refresh(), true);
  assert.equal(follower.get('a'), 'second');
  follower.close();
  writer.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refresh on a closed handle is refused', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.refresh(), (error) => error.code === 'QEED_CLOSED');
});

test('restoreTo writes a backup into a new file and opens it', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', { n: 1 });
  const backup = path.join(dir, 'backup.sqlite');
  db.backup(backup);
  const target = path.join(dir, 'restored.sqlite');
  const restored = Qeed.restoreTo(backup, target);
  assert.equal(restored.get('a').n, 1);
  assert.equal(fs.existsSync(target), true);
  assert.equal(fs.existsSync(file), true, 'the original file is untouched');
  restored.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restoreTo refuses an existing target unless overwrite is asked for', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  db.set('a', 1);
  const backup = path.join(dir, 'backup.sqlite');
  db.backup(backup);
  const target = path.join(dir, 'taken.sqlite');
  const first = Qeed.restoreTo(backup, target);
  first.set('b', 2);
  first.close();
  assert.throws(() => Qeed.restoreTo(backup, target), (error) => error.code === 'QEED_BACKUP');
  const second = Qeed.restoreTo(backup, target, { overwrite: true });
  assert.equal(second.get('b'), undefined, 'the overwritten file comes from the backup');
  second.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restoreTo refuses a missing backup, a bad path and restoring onto itself', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  const backup = path.join(dir, 'backup.sqlite');
  db.backup(backup);
  assert.throws(() => Qeed.restoreTo(path.join(dir, 'nothing.sqlite'), path.join(dir, 'x.sqlite')), (error) => error.code === 'QEED_BACKUP');
  assert.throws(() => Qeed.restoreTo('', path.join(dir, 'x.sqlite')), /source file/);
  assert.throws(() => Qeed.restoreTo(backup, ''), /target file/);
  assert.throws(() => Qeed.restoreTo(backup, backup), /two different paths/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('optionsFromEnv maps the documented variables and ignores the rest', () => {
  const options = Qeed.optionsFromEnv({
    QEED_NAMESPACE: 'work',
    QEED_PRESET: 'durable',
    QEED_FTS: '1',
    QEED_HISTORY: 'false',
    QEED_AUDIT: 'yes',
    QEED_CHANGE_LOG: '0',
    QEED_READONLY: 'true',
    QEED_BUSY_TIMEOUT: '250',
    QEED_CACHE_ENTRIES: '64',
    QEED_COMPRESSION: 'auto',
    QEED_ENCRYPTION_KEY: 'secret',
    QEED_JOURNAL_MODE: 'wal',
    QEED_SYNCHRONOUS: 'normal',
    SOMETHING_ELSE: 'ignored'
  });
  assert.deepEqual(options, {
    namespace: 'work',
    preset: 'durable',
    journalMode: 'wal',
    synchronous: 'normal',
    busyTimeout: 250,
    cacheEntries: 64,
    history: false,
    fts: true,
    audit: true,
    changeLog: false,
    readonly: true,
    compression: 'auto',
    encryptionKey: 'secret'
  });
});

test('optionsFromEnv returns nothing for an empty environment and honours a prefix', () => {
  assert.deepEqual(Qeed.optionsFromEnv({}), {});
  assert.deepEqual(Qeed.optionsFromEnv({ APP_NAMESPACE: 'x' }, 'APP_'), { namespace: 'x' });
  assert.deepEqual(Qeed.optionsFromEnv({ QEED_FTS: 'off' }), { fts: false });
});

test('options from the environment open a working database', () => {
  const dir = tmp();
  const file = path.join(dir, 'env.sqlite');
  const options = Qeed.optionsFromEnv({ QEED_NAMESPACE: 'env', QEED_FTS: '1' });
  const db = new Qeed(file, options);
  assert.equal(db.namespace, 'env');
  db.set('a', 'searchable text');
  assert.equal(db.search('searchable').length, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
