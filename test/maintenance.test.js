const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-maint-'));

test('maintenance is due until it has run once', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    const before = db.maintenanceDue({ everyMs: 60000 });
    assert.equal(before.due, true);
    assert.equal(before.lastAt, null);
    assert.equal(before.count, 0);
    const ran = db.runMaintenance();
    assert.equal(ran.task, 'optimize');
    assert.equal(ran.count, 1);
    const after = db.maintenanceDue({ everyMs: 60000 });
    assert.equal(after.due, false);
    assert.equal(after.lastAt, ran.at);
    assert.equal(after.count, 1);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the record survives a reopen, so a fleet shares one schedule', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    first.runMaintenance();
    first.close();
    const second = new Qeed(file);
    assert.equal(second.maintenanceDue({ everyMs: 60000 }).count, 1);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run becomes due again once the interval has passed', () => {
  const db = new Qeed(':memory:');
  db.runMaintenance();
  assert.equal(db.maintenanceDue({ everyMs: 60000 }).due, false);
  db.database.statements.metaSet.run('maintenance.lastAt', String(Date.now() - 120000));
  const later = db.maintenanceDue({ everyMs: 60000 });
  assert.equal(later.due, true);
  assert.equal(later.count, 1);
  db.close();
});

test('vacuum is the other task and is recorded as such', () => {
  const db = new Qeed(':memory:');
  const ran = db.runMaintenance({ vacuum: true });
  assert.equal(ran.task, 'vacuum');
  assert.equal(db.maintenanceDue({ everyMs: 60000 }).count, 1);
  db.close();
});

test('a read-only handle refuses to run maintenance', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.throws(() => reader.runMaintenance(), /read-only/i);
    assert.equal(reader.maintenanceDue({ everyMs: 60000 }).due, true);
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the arguments are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.maintenanceDue({}), /everyMs/);
  assert.throws(() => db.maintenanceDue({ everyMs: -1 }), /everyMs/);
  db.close();
});
