'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-ops-'));

test('a full disk is reported as QEED_DISK_FULL, not a generic write failure', () => {
  const db = new Qeed(':memory:');
  const statements = db.database.statements;
  const original = statements.insertRow.run;
  statements.insertRow.run = () => {
    const error = new Error('database or disk is full');
    error.code = 'SQLITE_FULL';
    throw error;
  };
  try {
    assert.throws(() => db.set('k', 'v'), (error) => error.code === 'QEED_DISK_FULL');
  } finally {
    statements.insertRow.run = original;
    db.close();
  }
});

test('an io error keeps its own code', () => {
  const db = new Qeed(':memory:');
  const statements = db.database.statements;
  const original = statements.insertRow.run;
  statements.insertRow.run = () => {
    const error = new Error('disk I/O error');
    error.code = 'SQLITE_IOERR_WRITE';
    throw error;
  };
  try {
    assert.throws(() => db.set('k', 'v'), (error) => error.code === 'QEED_IO');
  } finally {
    statements.insertRow.run = original;
    db.close();
  }
});

test('advice reports free pages and recommends a vacuum only when they matter', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  for (let index = 0; index < 600; index += 1) db.set(`k:${index}`, 'x'.repeat(4096));
  for (let index = 0; index < 600; index += 1) db.delete(`k:${index}`);
  const report = db.advice();
  assert.equal(report.pageCount > 0, true);
  assert.equal(report.pageSize > 0, true);
  assert.equal(report.freePages > 0, true);
  assert.equal(report.freeBytes, report.freePages * report.pageSize);
  const vacuum = report.recommendations.find((entry) => entry.action === 'vacuum');
  assert.ok(vacuum, 'a file with reclaimed pages should recommend a vacuum');
  assert.ok(vacuum.reason.includes('free pages'));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('advice recommends a sweep when expired rows are still stored', () => {
  const db = new Qeed(':memory:', { sweeperInterval: 0 });
  db.set('gone', 'value', { ttl: 1 });
  db.set('kept', 'value');
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  const report = db.advice();
  assert.equal(report.expiredKeys, 1);
  assert.equal(report.liveKeys, 1);
  const sweep = report.recommendations.find((entry) => entry.action === 'sweep');
  assert.ok(sweep);
  db.close();
});

test('advice says none when there is nothing to reclaim', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const report = db.advice();
  assert.equal(report.freePages, 0);
  assert.deepEqual(report.recommendations.map((entry) => entry.action), ['none']);
  db.close();
});

test('a backup report counts keys, namespaces and expired rows in the copy', () => {
  const dir = tmp();
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file);
  db.set('a', { n: 1 });
  db.set('b', { n: 2 }, { namespace: 'other' });
  db.set('gone', 'x', { ttl: 1 });
  const target = path.join(dir, 'copy.sqlite');
  db.backup(target);
  const start = Date.now();
  while (Date.now() - start < 10) {
    continue;
  }
  const report = db.backupReport(target);
  assert.equal(report.integrity, 'ok');
  assert.equal(report.keys, 3);
  assert.equal(report.liveKeys, 2);
  assert.equal(report.expiredKeys, 1);
  assert.ok(report.bytes > 0);
  assert.deepEqual(report.namespaces.map((entry) => entry.namespace).sort(), ['default', 'other']);
  assert.ok(report.newestWrite > 0);
  assert.equal(report.schemaVersion, db.database.schemaVersion);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a backup report refuses a missing file and a file that is not a database', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'app.sqlite'));
  assert.throws(() => db.backupReport(path.join(dir, 'nothing.sqlite')), (error) => error.code === 'QEED_BACKUP');
  const junk = path.join(dir, 'junk.sqlite');
  fs.writeFileSync(junk, 'not a database at all');
  assert.throws(() => db.backupReport(junk), (error) => error.code === 'QEED_BACKUP');
  assert.throws(() => db.backupReport(''), /file path/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
