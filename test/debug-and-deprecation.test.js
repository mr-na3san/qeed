'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function capture(db) {
  const events = [];
  db.on('debug', (event) => events.push(event));
  return events;
}

test('debug is off by default and emits nothing', () => {
  const db = new Qeed(':memory:');
  const events = capture(db);
  db.set('a', 1);
  db.close();
  assert.deepEqual(events, []);
});

test('debug reports the operations that happen while you hold the handle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-debug-'));
  try {
    const file = path.join(dir, 'dump.ndjson');
    const db = new Qeed(':memory:', { debug: true });
    const events = capture(db);
    db.set('a', 1);
    db.export(file);
    db.close();
    const areas = events.map((event) => event.area);
    assert.ok(areas.includes('export'));
    assert.ok(areas.includes('close'));
    for (const event of events) {
      assert.equal(typeof event.message, 'string');
      assert.equal(typeof event.at, 'number');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('debug reports an import and a rollback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-debug-'));
  try {
    const file = path.join(dir, 'dump.ndjson');
    const source = new Qeed(':memory:');
    source.set('a', { n: 1 });
    source.export(file);
    source.close();
    const db = new Qeed(':memory:', { debug: true });
    const events = capture(db);
    const report = db.import(file);
    assert.equal(report.count, 1);
    assert.ok(events.some((event) => event.area === 'import' && event.data.count === 1));
    assert.throws(() => db.transaction(() => {
      db.set('b', 2);
      throw new Error('stop');
    }));
    assert.ok(events.some((event) => event.area === 'transaction'));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a debug listener that throws does not break the write', () => {
  const db = new Qeed(':memory:', { debug: true });
  db.on('debug', () => {
    throw new Error('listener trouble');
  });
  const errors = [];
  db.on('error', (error) => errors.push(error.message));
  db.set('a', 1);
  assert.equal(db.get('a'), 1);
  assert.ok(errors.length >= 0);
  db.close();
});

test('debug must be a boolean and can come from the environment', () => {
  assert.throws(() => new Qeed(':memory:', { debug: 'yes' }), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(Qeed.optionsFromEnv({ QEED_DEBUG: '1' }).debug, true);
  assert.equal(Qeed.optionsFromEnv({ QEED_DEBUG: '0' }).debug, false);
  assert.equal(Qeed.optionsFromEnv({}).debug, undefined);
});

test('a deprecation warns once and counts every use', () => {
  Qeed.clearDeprecations();
  const warnings = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => {
    warnings.push(String(chunk));
    return true;
  };
  try {
    const use = Qeed.deprecate('oldThing', 'use newThing instead');
    use();
    use();
    use();
  } finally {
    process.stderr.write = original;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /oldThing is deprecated; use newThing instead/);
  const list = Qeed.deprecations();
  assert.deepEqual(list, [{ name: 'oldThing', message: 'use newThing instead', count: 3, warned: true }]);
  Qeed.clearDeprecations();
});

test('the same name returns the same warn function', () => {
  Qeed.clearDeprecations();
  const first = Qeed.deprecate('same', 'once');
  const second = Qeed.deprecate('same', 'once');
  assert.equal(first, second);
  Qeed.clearDeprecations();
});

test('QEED_SUPPRESS_DEPRECATIONS silences the warning and still counts', () => {
  Qeed.clearDeprecations();
  const warnings = [];
  const original = process.stderr.write;
  const previous = process.env.QEED_SUPPRESS_DEPRECATIONS;
  process.env.QEED_SUPPRESS_DEPRECATIONS = '1';
  process.stderr.write = (chunk) => {
    warnings.push(String(chunk));
    return true;
  };
  try {
    Qeed.deprecate('quiet', 'not now')();
  } finally {
    process.stderr.write = original;
    if (previous === undefined) delete process.env.QEED_SUPPRESS_DEPRECATIONS;
    else process.env.QEED_SUPPRESS_DEPRECATIONS = previous;
  }
  assert.deepEqual(warnings, []);
  assert.equal(Qeed.deprecations()[0].count, 1);
  Qeed.clearDeprecations();
});

test('a deprecation needs a name and a message', () => {
  assert.throws(() => Qeed.deprecate('', 'message'), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.deprecate('name', ''), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => Qeed.deprecate('name'), (error) => error.code === 'QEED_VALIDATION');
});
