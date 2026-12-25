const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-budget-'));

test('a write budget spends and then refuses, and reports where it stands', () => {
  const db = new Qeed(':memory:', { writeBudget: { writes: 3, perMs: 60_000 } });
  assert.deepEqual(db.writeBudget(), { writes: 3, perMs: 60_000, used: 0, remaining: 3, resetAt: null });
  db.set('a', 1);
  db.set('b', 1);
  db.set('c', 1);
  assert.equal(db.writeBudget().remaining, 0);
  assert.throws(() => db.set('d', 1), (error) => error.code === 'QEED_WRITE' && error.details.reason === 'budget');
  assert.equal(db.get('d'), undefined);
  db.close();
});

test('the budget applies to every write entry point, and a refused batch writes nothing', () => {
  const db = new Qeed(':memory:', { writeBudget: { writes: 2, perMs: 60_000 } });
  db.set('a', 1);
  db.set('b', 1);
  assert.throws(() => db.mset({ c: 1 }), (error) => error.details.reason === 'budget');
  assert.throws(() => db.inc('a'), (error) => error.details.reason === 'budget');
  assert.equal(db.get('a'), 1);
  db.close();
});

test('the window slides: a write is allowed again once the window has passed', () => {
  const db = new Qeed(':memory:', { writeBudget: { writes: 1, perMs: 20 } });
  db.set('a', 1);
  assert.throws(() => db.set('b', 1), (error) => error.details.reason === 'budget');
  const wait = Date.now() + 30;
  while (Date.now() < wait) { /* the window is milliseconds */ }
  db.set('b', 1);
  assert.equal(db.get('b'), 1);
  db.close();
});

test('without a budget the report is null and nothing is refused', () => {
  const db = new Qeed(':memory:');
  assert.equal(db.writeBudget(), null);
  for (let index = 0; index < 100; index += 1) db.set(`k:${index}`, index);
  db.close();
});

test('the budget and the path options are validated', () => {
  assert.throws(() => new Qeed(':memory:', { writeBudget: { writes: 0, perMs: 1000 } }), /writeBudget/);
  assert.throws(() => new Qeed(':memory:', { writeBudget: { writes: 1, perMs: 0 } }), /writeBudget/);
  assert.throws(() => new Qeed(':memory:', { writeBudget: 5 }), /writeBudget/);
  assert.throws(() => new Qeed(':memory:', { allowPaths: [] }), /allowPaths/);
  assert.throws(() => new Qeed(':memory:', { allowPaths: [''] }), /allowPaths/);
});

test('allowPaths confines every file the handle writes', () => {
  const dir = tmp();
  const allowed = path.join(dir, 'inside');
  fs.mkdirSync(allowed);
  try {
    const db = new Qeed(path.join(allowed, 'app.sqlite'), { allowPaths: [allowed] });
    db.set('a', 1);
    const outside = path.join(dir, 'outside');
    for (const [name, run] of Object.entries({
      dump: () => db.dump(path.join(outside, 'a.sql')),
      export: () => db.export(path.join(outside, 'a.ndjson')),
      exportCSV: () => db.exportCSV(path.join(outside, 'a.csv')),
      exportSchema: () => db.exportSchema(path.join(outside, 'a.sql')),
      backup: () => db.backup(path.join(outside, 'a.sqlite'))
    })) {
      assert.throws(run, (error) => error.code === 'QEED_WRITE' && error.details.reason === 'path', name);
    }
    assert.equal(fs.existsSync(path.join(outside, 'a.sql')), false);
    db.dump(path.join(allowed, 'ok.sql'));
    assert.ok(fs.existsSync(path.join(allowed, 'ok.sql')));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('allowPaths does not confuse a sibling directory with a prefix match', () => {
  const dir = tmp();
  const allowed = path.join(dir, 'backups');
  const sibling = path.join(dir, 'backups-elsewhere');
  fs.mkdirSync(allowed);
  fs.mkdirSync(sibling);
  try {
    const db = new Qeed(':memory:', { allowPaths: [allowed] });
    db.set('a', 1);
    assert.throws(() => db.dump(path.join(sibling, 'x.sql')), (error) => error.details.reason === 'path');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
