'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');
const { createRedisFacade } = require('../src/redis');

const make = () => {
  const db = new Qeed(':memory:');
  return { db, r: createRedisFacade(db) };
};

test('set and get answer like a redis client, with null for a missing key', () => {
  const { db, r } = make();
  assert.equal(r.ping(), 'PONG');
  assert.equal(r.get('missing'), null);
  assert.equal(r.set('a', { id: 1 }), 'OK');
  assert.deepEqual(r.get('a'), { id: 1 });
  assert.equal(r.exists('a', 'missing'), 1);
  db.close();
});

test('del counts what it removed and works on a list', () => {
  const { db, r } = make();
  r.mset({ a: 1, b: 2, c: 3 });
  assert.equal(r.del('a', 'b', 'nope'), 2);
  assert.equal(r.del(['c']), 1);
  assert.equal(r.dbsize(), 0);
  db.close();
});

test('incr, decr, incrby and decrby start from zero and refuse a non-number', () => {
  const { db, r } = make();
  assert.equal(r.incr('n'), 1);
  assert.equal(r.incrby('n', 5), 6);
  assert.equal(r.decr('n'), 5);
  assert.equal(r.decrby('n', 5), 0);
  r.set('text', 'hello');
  assert.throws(() => r.incr('text'), /does not hold an integer/);
  assert.throws(() => r.incrby('n', 1.5), /needs an integer/);
  db.close();
});

test('mset and mget work over an object and a list', () => {
  const { db, r } = make();
  assert.equal(r.mset({ x: 'one', y: 'two' }), 'OK');
  assert.deepEqual(r.mget('x', 'y', 'z'), ['one', 'two', null]);
  assert.throws(() => r.mset([1, 2]), /object of key to value/);
  db.close();
});

test('a ttl in seconds is a ttl in seconds, and ttl answers -1, -2 or the remainder', () => {
  const { db, r } = make();
  r.set('t', 'v', 60);
  assert.equal(r.ttl('t'), 60);
  assert.equal(r.ttl('missing'), -2);
  r.set('plain', 'v');
  assert.equal(r.ttl('plain'), -1);
  assert.equal(r.expire('plain', 30), 1);
  assert.equal(r.ttl('plain'), 30);
  assert.equal(r.persist('plain'), 1);
  assert.equal(r.ttl('plain'), -1);
  assert.equal(r.expire('missing', 30), 0);
  assert.throws(() => r.expire('plain', 0), /positive integer ttl/);
  assert.throws(() => r.set('x', 1, 0), /positive integer ttl/);
  db.close();
});

test('setex sets with an expiry', () => {
  const { db, r } = make();
  assert.equal(r.setex('s', 45, 'v'), 'OK');
  assert.equal(r.get('s'), 'v');
  assert.equal(r.ttl('s'), 45);
  db.close();
});

test('keys and scan read the namespace in order', () => {
  const { db, r } = make();
  r.mset({ 'user:1': 1, 'user:2': 2, 'post:1': 3 });
  assert.deepEqual(r.keys('*'), ['post:1', 'user:1', 'user:2']);
  assert.deepEqual(r.keys('user:*'), ['user:1', 'user:2']);
  const [cursor, page] = r.scan(0, { count: 2 });
  assert.equal(cursor, '2');
  assert.equal(page.length, 2);
  const [done, rest] = r.scan(2, { count: 2 });
  assert.equal(done, '0');
  assert.equal(rest.length, 1);
  assert.throws(() => r.scan(-1), /non-negative/);
  db.close();
});

test('flushdb empties only its own namespace', () => {
  const { db, r } = make();
  r.mset({ a: 1, b: 2 });
  db.set('outside', 1);
  assert.equal(r.flushdb(), 2);
  assert.deepEqual(r.keys('*'), []);
  assert.equal(db.get('outside'), 1);
  db.close();
});

test('the facade keeps to its namespace', () => {
  const { db, r } = make();
  r.set('a', 1);
  assert.equal(db.get('a'), undefined);
  assert.equal(db.get('a', { namespace: 'redis' }), 1);
  db.close();
});

test('a facade needs a handle and a namespace', () => {
  assert.throws(() => createRedisFacade({}), /open qeed handle/);
  const db = new Qeed(':memory:');
  assert.throws(() => createRedisFacade(db, { namespace: '' }), /namespace/);
  db.close();
});
