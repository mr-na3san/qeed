'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

test('a migration runs once and is recorded', () => {
  const db = new Qeed(':memory:');
  let runs = 0;
  const first = db.migrate('add-roles', () => {
    runs += 1;
    db.set('role:ada', 'admin');
  });
  assert.deepEqual(first, { name: 'add-roles', applied: true });
  const second = db.migrate('add-roles', () => {
    runs += 1;
  });
  assert.deepEqual(second, { name: 'add-roles', applied: false });
  assert.equal(runs, 1);
  assert.equal(db.get('role:ada'), 'admin');
  assert.equal(db.migrations().length, 1);
  assert.equal(db.migrations()[0].name, 'add-roles');
  db.close();
});

test('a migration that throws leaves nothing behind and can be retried', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.migrate('broken', () => {
    db.set('half', 1);
    throw new Error('stop');
  }), /stop/);
  assert.equal(db.get('half'), undefined);
  assert.deepEqual(db.migrations(), []);
  const retried = db.migrate('broken', () => db.set('half', 2));
  assert.equal(retried.applied, true);
  assert.equal(db.get('half'), 2);
  db.close();
});

test('migrations are listed in the order they were applied', () => {
  const db = new Qeed(':memory:');
  db.migrate('one', () => {});
  db.migrate('two', () => {});
  db.migrate('three', () => {});
  assert.deepEqual(db.migrations().map((entry) => entry.name), ['one', 'two', 'three']);
  db.close();
});

test('the applied migrations survive reopening the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-migrations-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.migrate('add-roles', () => first.set('role:ada', 'admin'));
    first.close();
    const second = new Qeed(file);
    assert.deepEqual(second.migrations().map((entry) => entry.name), ['add-roles']);
    const again = second.migrate('add-roles', () => {
      throw new Error('should not run');
    });
    assert.equal(again.applied, false);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a migration needs a name and a function', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.migrate('', () => {}), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.migrate('name'), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.migrate('name', async () => {}), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

test('a read-only handle refuses to migrate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-migrations-ro-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.throws(() => reader.migrate('x', () => {}), (error) => error.code === 'QEED_READONLY');
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the migration bookkeeping lives in a reserved namespace', () => {
  const db = new Qeed(':memory:');
  db.migrate('one', () => {});
  assert.equal(db.get('one'), undefined);
  assert.equal(db.query().namespaces(['qeed_migrations']).count(), 1);
  assert.equal(db.stats().keys, 1);
  db.close();
});

test('an async migration is refused before it runs, so nothing writes after the rollback', async () => {
  const db = new Qeed(':memory:');
  assert.throws(
    () => db.migrate('late-write', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      db.set('late', 1);
    }),
    (error) => error.code === 'QEED_VALIDATION'
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(db.get('late'), undefined);
  assert.deepEqual(db.migrations(), []);
  db.close();
});
