const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

test('set with previous reports the value it replaced', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.set('user:1', { name: 'Ada' }, { previous: true }).previous, undefined);
  const second = db.set('user:1', { name: 'Grace' }, { previous: true });
  assert.deepEqual(second.previous, { name: 'Ada' });
  assert.equal(second.created, false);
  assert.deepEqual(db.get('user:1'), { name: 'Grace' });
  db.close();
});

test('set without the option reports no previous value', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  const result = db.set('a', 2);
  assert.equal('previous' in result, false);
  db.close();
});

test('the previous value is the decoded one, buffers included', () => {
  const db = new Qeed(':memory:');
  db.set('blob', Buffer.from('old'));
  const result = db.set('blob', Buffer.from('new'), { previous: true });
  assert.ok(Buffer.isBuffer(result.previous));
  assert.equal(result.previous.toString(), 'old');
  db.close();
});

test('an expired row has no previous value', () => {
  const db = new Qeed(':memory:');
  db.set('gone', { name: 'Ada' }, { ttl: 1 });
  const wait = Date.now() + 5;
  while (Date.now() < wait) { /* spin, the ttl is milliseconds */ }
  const result = db.set('gone', { name: 'Grace' }, { previous: true });
  assert.equal(result.previous, undefined);
  assert.equal(result.created, true);
  db.close();
});

test('a rolled back write reports nothing and changes nothing', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  assert.throws(() => db.transaction(() => {
    db.set('a', 2, { previous: true });
    throw new Error('no');
  }), /no/);
  assert.equal(db.get('a'), 1);
  db.close();
});

test('previous works on a scoped handle inside its scope', () => {
  const db = new Qeed(':memory:');
  db.set('user:1', 'one');
  const users = db.scope({ prefix: 'user:' });
  assert.equal(users.set('user:1', 'two', { previous: true }).previous, 'one');
  assert.throws(() => users.set('other:1', 'two', { previous: true }), (error) => error.code === 'QEED_SCOPE');
  db.close();
});
