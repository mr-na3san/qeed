'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { createFlags } = require('../src/flags');

test('a flag is defined, read back and listed', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('beta', { default: false });
  assert.deepEqual(flags.read('beta'), { default: false });
  assert.deepEqual(flags.names(), ['beta']);
  assert.equal(flags.read('missing'), null);
  db.close();
});

test('a definition is validated field by field', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  assert.throws(() => flags.define('a', { default: true, extra: 1 }), /Unknown flag field/);
  assert.throws(() => flags.define('a', { rollout: 101 }), /whole number from 0 to 100/);
  assert.throws(() => flags.define('a', { rollout: 1.5 }), /whole number/);
  assert.throws(() => flags.define('a', { overrides: { production: 'yes' } }), /must be a boolean/);
  assert.throws(() => flags.define('a', null), /must be an object/);
  assert.throws(() => flags.define('not a name', {}), /flag name/);
  db.close();
});

test('the default answers when no override and no rollout apply', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db, { environment: 'production' });
  flags.define('on', { default: true });
  flags.define('off', { default: false });
  assert.equal(flags.enabled('on'), true);
  assert.equal(flags.enabled('off'), false);
  db.close();
});

test('an override for this environment beats the default, and another environment does not apply', () => {
  const db = new Qeed(':memory:');
  const production = createFlags(db, { environment: 'production' });
  const staging = createFlags(db, { environment: 'staging' });
  production.define('beta', { default: false, overrides: { production: true } });
  assert.equal(production.enabled('beta'), true);
  assert.equal(staging.enabled('beta'), false);
  db.close();
});

test('a kill switch beats the override and the default, and restore brings the flag back', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db, { environment: 'production' });
  flags.define('beta', { default: true, overrides: { production: true } });
  flags.kill('beta');
  assert.equal(flags.killed('beta'), true);
  assert.equal(flags.enabled('beta'), false);
  flags.restore('beta');
  assert.equal(flags.enabled('beta'), true);
  db.close();
});

test('a rollout of 0 and of 100 need no subject', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('none', { rollout: 0 });
  flags.define('everyone', { rollout: 100 });
  assert.equal(flags.enabled('none'), false);
  assert.equal(flags.enabled('everyone'), true);
  db.close();
});

test('a percentage rollout needs a subject and is stable for that subject', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('half', { rollout: 50 });
  assert.throws(() => flags.enabled('half'), /needs a subject/);
  assert.throws(() => flags.enabled('half', ''), /needs a subject/);
  const first = flags.enabled('half', 'user-1');
  for (let run = 0; run < 20; run += 1) assert.equal(flags.enabled('half', 'user-1'), first);
  let enabled = 0;
  for (let index = 0; index < 1000; index += 1) if (flags.enabled('half', `user-${index}`)) enabled += 1;
  assert.ok(enabled > 400 && enabled < 600, `a 50 percent rollout put ${enabled} of 1000 subjects in`);
  db.close();
});

test('two flags with the same rollout do not put the same subjects in', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('one', { rollout: 50 });
  flags.define('two', { rollout: 50 });
  let differ = 0;
  for (let index = 0; index < 200; index += 1) {
    const subject = `user-${index}`;
    if (flags.enabled('one', subject) !== flags.enabled('two', subject)) differ += 1;
  }
  assert.ok(differ > 50, `the two flags agreed on every subject but ${differ}`);
  db.close();
});

test('an unknown flag is an error rather than a silent false', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  assert.throws(() => flags.enabled('nope'), /No flag named nope/);
  db.close();
});

test('all answers for every flag at once', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('a', { default: true });
  flags.define('b', { default: false });
  assert.deepEqual(flags.all(), { a: true, b: false });
  db.close();
});

test('forget removes a definition', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  flags.define('a', { default: true });
  assert.equal(flags.forget('a'), true);
  assert.deepEqual(flags.names(), []);
  assert.equal(flags.forget('a'), false);
  db.close();
});

test('definitions survive a reopen and stay out of the way of other keys', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-flags-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const first = new Qeed(file);
    const flags = createFlags(first, { environment: 'production' });
    flags.define('beta', { default: false, overrides: { production: true } });
    first.set('user:1', { id: 1 });
    first.close();
    const second = new Qeed(file);
    const reopened = createFlags(second, { environment: 'production' });
    assert.equal(reopened.enabled('beta'), true);
    assert.deepEqual(second.keys({ namespace: 'flags', limit: 10 }), ['flag:beta']);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('onChange reports a flag change and stops when it is unsubscribed', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  const seen = [];
  const stop = flags.onChange((change) => seen.push(change));
  flags.define('a', { default: true });
  flags.kill('a');
  flags.forget('a');
  assert.deepEqual(seen, [
    { name: 'a', killed: false },
    { name: 'a', killed: true },
    { name: 'a', killed: false }
  ]);
  stop();
  flags.define('b', { default: true });
  assert.equal(seen.length, 3);
  db.close();
});

test('onChange ignores other namespaces and keys that are not flags', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db);
  const seen = [];
  flags.onChange((change) => seen.push(change));
  db.set('flag:elsewhere', { default: true }, { namespace: 'other' });
  db.set('user:1', 1, { namespace: 'flags' });
  assert.deepEqual(seen, []);
  db.close();
});

test('a flag namespace can be chosen, and the defaults are documented', () => {
  const db = new Qeed(':memory:');
  const flags = createFlags(db, { namespace: 'feature-flags' });
  flags.define('a', { default: true });
  assert.equal(flags.enabled('a'), true);
  assert.deepEqual(db.keys({ namespace: 'feature-flags', limit: 10 }), ['flag:a']);
  assert.throws(() => createFlags({}), /open qeed handle/);
  assert.throws(() => createFlags(db, { environment: '' }), /environment/);
  db.close();
});
