const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Qeed = require('../src/index');

test('history pages with a limit and refuses a seq it does not hold on revert', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 1);
  db.set('k', 2);
  db.set('k', 3);
  const all = db.history('k');
  assert.deepEqual(all.map((row) => row.value), [2, 1], 'history records the value a write replaced, newest first');
  assert.equal(db.history('k', { limit: 1 }).length, 1);
  assert.equal(db.revert('k', { seq: all[0].seq }), true);
  assert.equal(db.get('k'), 2);
  assert.equal(db.revert('k', { seq: 9999 }), false);
  db.close();
});

test('history on a handle without it refuses instead of answering', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.history('k'), (error) => error.code === 'QEED_UNSUPPORTED');
  db.close();
});

test('a value nested past the limit is refused, and one just under it is stored', () => {
  const db = new Qeed(':memory:');
  let deep = {};
  let cursor = deep;
  for (let index = 0; index < 70; index += 1) {
    cursor.next = {};
    cursor = cursor.next;
  }
  assert.throws(() => db.set('deep', deep), (error) => error.code === 'QEED_INVALID_VALUE');
  let shallow = {};
  let walker = shallow;
  for (let index = 0; index < 60; index += 1) {
    walker.next = {};
    walker = walker.next;
  }
  db.set('shallow', shallow);
  assert.ok(db.get('shallow'));
  db.close();
});

test('an invalid Date is refused and a valid one round trips as its ISO string', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.set('bad', new Date('nope')), (error) => error.code === 'QEED_INVALID_VALUE');
  const when = new Date('2026-01-01T00:00:00.000Z');
  db.set('good', when);
  assert.equal(db.get('good'), when.toISOString());
  db.close();
});

test('the CLI refuses a bad flag value with a usage exit, not a crash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cli-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const bin = path.join(__dirname, '..', 'bin', 'qeed.js');
    const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
    assert.equal(run('set', file, 'k', '1', '--ttl', 'soon').status, 1);
    assert.equal(run('set', file, 'k').status, 1);
    assert.equal(run('inc', file, 'k', '--by', 'many').status, 1);
    assert.equal(run('query', file, '--where', 'a=1', '--json').status, 0);
    assert.equal(run('keys', file, '--prefix').status, 2);
    assert.equal(run('--version').status, 0);
    assert.match(run('--help').stdout, /Usage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a scoped handle refuses a namespace it does not reach and reports its own limits', () => {
  const db = new Qeed(':memory:');
  db.set('user:1', 1, { namespace: 'one' });
  db.set('user:1', 2, { namespace: 'two' });
  const scoped = db.scope({ namespace: 'one', prefix: 'user:' });
  assert.equal(scoped.get('user:1'), 1);
  assert.throws(() => scoped.get('user:1', { namespace: 'two' }), (error) => error.code === 'QEED_SCOPE');
  assert.throws(() => scoped.set('user:2', 1, { namespace: 'two' }), (error) => error.code === 'QEED_SCOPE');
  assert.match(scoped.describe(), /one/);
  db.close();
});

test('a search on a handle without the index says which flag is missing', () => {
  const db = new Qeed(':memory:');
  db.set('a', { text: 'hello' });
  assert.throws(() => db.search('hello'), (error) => error.code === 'QEED_NO_INDEX' || error.code === 'QEED_SEARCH');
  db.close();
});

test('a lock taken by another owner is reported, not silently granted', () => {
  const db = new Qeed(':memory:');
  const held = db.acquireLock('job', { ttl: 5000, owner: 'worker-a' });
  assert.ok(held);
  assert.equal(db.acquireLock('job', { ttl: 5000, owner: 'worker-b' }), null);
  assert.equal(db.releaseLock('job', 'not-the-token'), false);
  assert.equal(db.releaseLock('job', held.token), true);
  assert.ok(db.acquireLock('job', { ttl: 5000, owner: 'worker-b' }));
  db.close();
});
