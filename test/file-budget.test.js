'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-budget-'));
  return { dir, file: path.join(dir, 'budget.db') };
}

test('a file budget stops the file from growing past its limit', () => {
  const { dir, file } = workspace();
  try {
    const db = new Qeed(file, { maxFileBytes: 200_000 });
    let error = null;
    let written = 0;
    try {
      for (; written < 20_000; written += 1) db.set(`key${written}`, { text: 'x'.repeat(200) });
    } catch (caught) {
      error = caught;
    }
    assert.ok(error, 'the budget never stopped the writes');
    assert.equal(error.code, 'QEED_DISK_FULL');
    assert.equal(error.details.reason, 'file-size');
    assert.equal(error.details.budget, 200_000);
    assert.ok(fs.statSync(file).size <= 200_000);
    assert.equal(db.fileBudget().remaining, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a write refused by the budget leaves nothing behind and keeps the database readable', () => {
  const { dir, file } = workspace();
  try {
    const db = new Qeed(file, { maxFileBytes: 120_000 });
    let written = 0;
    try {
      for (; written < 20_000; written += 1) db.set(`key${written}`, { text: 'y'.repeat(300) });
    } catch {
      written += 0;
    }
    assert.ok(written > 0);
    assert.equal(db.get('key0').text.length, 300);
    assert.equal(db.stats().keys, written);
    assert.equal(db.get('key' + written), undefined);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a refused write inside an explicit transaction reports the budget, not a rollback failure', () => {
  const { dir, file } = workspace();
  try {
    const db = new Qeed(file, { maxFileBytes: 120_000 });
    const rows = [];
    for (let index = 0; index < 5_000; index += 1) rows.push([`key${index}`, { text: 'z'.repeat(300) }]);
    assert.throws(() => db.transaction(() => db.bulkLoad(rows)), (error) => {
      assert.equal(error.code, 'QEED_DISK_FULL');
      assert.equal(error.details.reason, 'file-size');
      return true;
    });
    assert.equal(db.stats().keys, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fileBudget reports the limit, the bytes used and what is left', () => {
  const { dir, file } = workspace();
  try {
    const db = new Qeed(file, { maxFileBytes: 400_000 });
    db.set('a', { x: 1 });
    const budget = db.fileBudget();
    assert.equal(budget.limit, 400_000);
    assert.ok(budget.bytes > 0);
    assert.ok(budget.pages > 0);
    assert.ok(budget.maxPages >= budget.pages);
    const pageSize = budget.bytes / budget.pages;
    assert.equal(budget.remaining, Math.max(0, budget.maxPages * pageSize - budget.bytes));
    assert.ok(budget.maxPages * pageSize <= budget.limit);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no budget configured means no budget reported and no ceiling', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.fileBudget(), null);
  for (let index = 0; index < 500; index += 1) db.set(`key${index}`, { text: 'x'.repeat(200) });
  assert.equal(db.stats().keys, 500);
  db.close();
});

test('a budget is validated and refused when it is not a positive integer', () => {
  assert.throws(() => new Qeed(':memory:', { maxFileBytes: -1 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => new Qeed(':memory:', { maxFileBytes: 1.5 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => new Qeed(':memory:', { maxFileBytes: 'lots' }), (error) => error.code === 'QEED_VALIDATION');
});

test('a budget smaller than the file already is refused, naming the floor', () => {
  const { dir, file } = workspace();
  try {
    const first = new Qeed(file);
    for (let index = 0; index < 200; index += 1) first.set(`key${index}`, { text: 'x'.repeat(500) });
    first.close();
    const size = fs.statSync(file).size;
    assert.throws(() => new Qeed(file, { maxFileBytes: Math.floor(size / 2) }), (error) => {
      assert.equal(error.code, 'QEED_VALIDATION');
      assert.match(error.message, /at least \d+ bytes/);
      assert.ok(error.details.floor > 0);
      return true;
    });
    const db = new Qeed(file, { maxFileBytes: size });
    assert.equal(db.fileBudget().remaining, 0);
    assert.equal(db.get('key0').text.length, 500);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a budget below the size of an empty database is refused instead of failing to open', () => {
  const { dir, file } = workspace();
  try {
    let floor = 0;
    assert.throws(() => new Qeed(file, { maxFileBytes: 65_536 }), (error) => {
      assert.equal(error.code, 'QEED_VALIDATION');
      assert.match(error.message, /maxFileBytes must be at least \d+ bytes/);
      floor = error.details.floor;
      return true;
    });
    assert.ok(floor > 65_536, 'the floor did not come from the database');
    const db = new Qeed(file, { maxFileBytes: floor });
    assert.equal(db.fileBudget().limit, floor);
    assert.equal(db.fileBudget().remaining, 0);
    db.close();
    assert.equal(fs.statSync(file).size, floor);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the budget error keeps the disk-full code so existing handlers still see it', () => {
  const { dir, file } = workspace();
  try {
    const db = new Qeed(file, { maxFileBytes: 100_000 });
    let error = null;
    try {
      for (let index = 0; index < 20_000; index += 1) db.set(`key${index}`, { text: 'w'.repeat(400) });
    } catch (caught) {
      error = caught;
    }
    assert.equal(error.code, 'QEED_DISK_FULL');
    assert.match(error.message, /byte budget/);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
