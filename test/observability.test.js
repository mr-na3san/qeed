'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-observe-'));

function corrupt(file, offset) {
  const bytes = fs.readFileSync(file);
  const at = Math.min(offset, bytes.length - 1);
  bytes[at] ^= 0xff;
  fs.writeFileSync(file, bytes);
}

test('stats reports the page count, free pages and fragmentation', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'space.sqlite'));
  try {
    for (let index = 0; index < 500; index += 1) db.set(`key${index}`, 'x'.repeat(200));
    for (let index = 0; index < 500; index += 1) db.delete(`key${index}`);
    const space = db.stats().space;
    assert.ok(space.pageSize >= 512);
    assert.ok(space.pages > 0);
    assert.ok(space.freePages > 0, 'deleting every row left no free pages to report');
    assert.ok(space.fragmentation > 0 && space.fragmentation <= 1);
    db.vacuum();
    const after = db.stats().space;
    assert.equal(after.freePages, 0, 'vacuum did not reclaim the free pages');
    assert.equal(after.fragmentation, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function damagedFile(dir) {
  const base = path.join(dir, 'base.sqlite');
  const db = new Qeed(base);
  for (let index = 0; index < 400; index += 1) db.set(`key${index}`, 'y'.repeat(400));
  db.optimize();
  db.close();
  for (let page = 2; page <= 12; page += 1) {
    const candidate = path.join(dir, `damaged-${page}.sqlite`);
    fs.copyFileSync(base, candidate);
    corrupt(candidate, 4096 * page);
    let opened = null;
    try {
      opened = new Qeed(candidate);
    } catch {
      continue;
    }
    let broken = false;
    try {
      const result = opened.database.db.pragma('quick_check');
      broken = String(Object.values(result[0])[0]).toLowerCase() !== 'ok';
    } catch {
      broken = true;
    }
    opened.close();
    if (broken) return candidate;
  }
  throw new Error('no page offset produced a file that opens but fails the quick check');
}

test('quickCheck turns a damaged file into QEED_CORRUPT at open', () => {
  const dir = tmp();
  const file = damagedFile(dir);
  const lenient = new Qeed(file);
  lenient.close();
  assert.throws(() => new Qeed(file, { quickCheck: true }), (error) => {
    assert.ok(error instanceof Qeed.QeedError, `a raw ${error.name} escaped the constructor`);
    assert.equal(error.code, 'QEED_CORRUPT');
    assert.equal(error.details.reason, 'quick-check');
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('quickCheck accepts a healthy file', () => {
  const dir = tmp();
  const file = path.join(dir, 'healthy.sqlite');
  const db = new Qeed(file, { quickCheck: true });
  db.set('k', 1);
  db.close();
  const again = new Qeed(file, { quickCheck: true });
  assert.equal(again.get('k'), 1);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('quickCheck is refused when it is not a boolean', () => {
  assert.throws(() => new Qeed(':memory:', { quickCheck: 'yes' }), (error) => error.name === 'ValidationError');
});

test('walAutocheckpoint reaches the connection and is validated', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'wal.sqlite'), { walAutocheckpoint: 250 });
  try {
    assert.equal(Number(db.database.db.pragma('wal_autocheckpoint', { simple: true })), 250);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => new Qeed(':memory:', { walAutocheckpoint: -1 }), (error) => error.name === 'ValidationError');
});

test('an incremental vacuum on a file without auto_vacuum is refused with a code', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'inc.sqlite'));
  try {
    assert.throws(() => db.vacuum({ incremental: true }), (error) => error.code === 'QEED_UNSUPPORTED' && error.details.reason === 'auto-vacuum');
    assert.equal(db.vacuum(), true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stats counts failures by code and leaves successes out', () => {
  const db = new Qeed(':memory:');
  try {
    assert.deepEqual(db.stats().errors, {});
    assert.throws(() => db.set('', 1));
    assert.throws(() => db.set('', 1));
    assert.throws(() => db.inc('n', 'not a number'));
    db.set('ok', 1);
    const errors = db.stats().errors;
    assert.equal(errors.QEED_INVALID_KEY, 2);
    assert.equal(errors.QEED_INVALID_VALUE, 1);
    assert.equal(Object.keys(errors).length, 2);
  } finally {
    db.close();
  }
});

test('a failure inside a batch is counted once, not once per key', () => {
  const db = new Qeed(':memory:');
  try {
    assert.throws(() => db.mset({ a: 1, '': 2, b: 3 }));
    assert.equal(db.stats().errors.QEED_INVALID_KEY, 1);
  } finally {
    db.close();
  }
});

test('the error counters survive many failures without losing count', () => {
  const db = new Qeed(':memory:');
  try {
    for (let index = 0; index < 100; index += 1) {
      assert.throws(() => db.get(undefined));
    }
    assert.equal(db.stats().errors.QEED_INVALID_KEY, 100);
  } finally {
    db.close();
  }
});

test('health reports a healthy file in one call', () => {
  const dir = tmp();
  const db = new Qeed(path.join(dir, 'health.sqlite'));
  try {
    db.set('k', 1);
    const report = db.health();
    assert.equal(report.ok, true);
    assert.equal(report.version, Qeed.version);
    assert.equal(report.file.endsWith('health.sqlite'), true);
    assert.deepEqual(report.checks.map((check) => check.name), ['quick_check', 'readable']);
    assert.ok(report.checks.every((check) => check.ok));
    assert.equal(typeof report.durationMs, 'number');
    assert.ok(report.space.pages > 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('health reports a damaged file as not ok instead of throwing', () => {
  const dir = tmp();
  const file = damagedFile(dir);
  const reader = new Qeed(file);
  try {
    const report = reader.health();
    assert.equal(report.ok, false);
    assert.equal(report.checks[0].ok, false);
    assert.equal(report.checks[0].name, 'quick_check');
  } finally {
    reader.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('health on a closed handle is refused with QEED_CLOSED', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.health(), (error) => error.code === 'QEED_CLOSED');
});
