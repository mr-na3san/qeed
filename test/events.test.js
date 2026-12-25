'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('on receives set and delete events', () => {
  const db = new Qeed(':memory:');
  const events = [];
  db.on('set', (payload) => events.push(['set', payload.key, payload.created]));
  db.on('delete', (payload) => events.push(['delete', payload.key]));
  db.set('a', 1);
  db.set('a', 2);
  db.delete('a');
  assert.deepEqual(events, [['set', 'a', true], ['set', 'a', false], ['delete', 'a']]);
  db.close();
});

test('off removes a listener', () => {
  const db = new Qeed(':memory:');
  let count = 0;
  const listener = () => { count += 1; };
  db.on('set', listener);
  db.set('a', 1);
  db.off('set', listener);
  db.set('b', 2);
  assert.equal(count, 1);
  db.off('set');
  db.set('c', 3);
  assert.equal(count, 1);
  db.close();
});

test('once fires exactly one time', () => {
  const db = new Qeed(':memory:');
  let count = 0;
  db.once('set', () => { count += 1; });
  db.set('a', 1);
  db.set('b', 2);
  assert.equal(count, 1);
  db.close();
});

test('a throwing listener never breaks a write', () => {
  const db = new Qeed(':memory:');
  const errors = [];
  db.on('set', () => { throw new Error('listener failed'); });
  db.on('error', (error) => errors.push(error.message));
  assert.equal(db.set('a', 1).created, true);
  assert.equal(db.get('a'), 1);
  assert.deepEqual(errors, ['listener failed']);
  db.close();
});

test('a throwing listener without an error handler is swallowed', () => {
  const db = new Qeed(':memory:');
  db.on('set', () => { throw new Error('ignored'); });
  assert.equal(db.set('a', 1).created, true);
  db.close();
});

test('watch matches key globs', () => {
  const db = new Qeed(':memory:');
  const seen = [];
  db.watch('user:*', (payload) => seen.push(payload.key));
  db.set('user:1', 1);
  db.set('team:1', 1);
  db.set('user:2', 2);
  db.delete('user:1');
  assert.deepEqual(seen, ['user:1', 'user:2', 'user:1']);
  db.close();
});

test('watch supports single character wildcards and namespace filters', () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  const seen = [];
  db.watch('k?', (payload) => seen.push(payload.namespace), { namespace: 'app' });
  db.set('k1', 1);
  db.set('k2', 2, { namespace: 'other' });
  db.set('k3', 3);
  assert.deepEqual(seen, ['app', 'app']);
  db.close();
});

test('unwatch stops notifications', () => {
  const db = new Qeed(':memory:');
  let count = 0;
  const unwatch = db.watch('*', () => { count += 1; });
  db.set('a', 1);
  unwatch();
  db.set('b', 2);
  assert.equal(count, 1);
  db.close();
});

test('clear and expire emit events', async () => {
  const db = new Qeed(':memory:', { autoSweep: false });
  const events = [];
  db.on('clear', (payload) => events.push(['clear', payload.count]));
  db.on('expire', (payload) => events.push(['expire', payload.count]));
  db.set('a', 1);
  db.set('b', 2, { ttl: 10 });
  db.clear();
  assert.deepEqual(events, [['clear', 2]]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  db.set('c', 3, { ttl: 10 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  db.get('c');
  assert.deepEqual(events[1], ['expire', 1]);
  db.close();
});

test('listener validation rejects bad arguments', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.on('set', 'not a function'), Qeed.ValidationError);
  assert.throws(() => db.on('', () => {}), Qeed.ValidationError);
  assert.throws(() => db.watch('', () => {}), Qeed.ValidationError);
  db.close();
});
