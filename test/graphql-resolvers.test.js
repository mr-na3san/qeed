'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');
const { createResolvers } = require('../src/graphql');

const make = (options) => {
  const db = new Qeed(':memory:');
  return { db, resolvers: createResolvers(db, options) };
};

test('Query.get answers the value and null for a key that is not there', () => {
  const { db, resolvers } = make();
  db.set('user:1', { id: 1 });
  assert.deepEqual(resolvers.Query.get({}, { key: 'user:1' }), { id: 1 });
  assert.equal(resolvers.Query.get({}, { key: 'user:2' }), null);
  db.close();
});

test('Query.get takes the namespace from the context', () => {
  const { db, resolvers } = make({ namespace: 'app' });
  db.set('user:1', { id: 1 }, { namespace: 'other' });
  assert.equal(resolvers.Query.get({}, { key: 'user:1' }), null);
  assert.deepEqual(resolvers.Query.get({}, { key: 'user:1' }, { namespace: 'other' }), { id: 1 });
  db.close();
});

test('Query.list returns keys with their values, and honours a prefix', () => {
  const { db, resolvers } = make();
  db.set('user:1', 1);
  db.set('user:2', 2);
  db.set('post:1', 3);
  assert.deepEqual(resolvers.Query.list({}, {}).map((item) => item.key), ['post:1', 'user:1', 'user:2']);
  assert.deepEqual(resolvers.Query.list({}, { prefix: 'user:' }), [
    { key: 'user:1', value: 1 },
    { key: 'user:2', value: 2 }
  ]);
  db.close();
});

test('Query.list caps and validates the limit', () => {
  const { db, resolvers } = make();
  for (let index = 0; index < 5; index += 1) db.set(`k${index}`, index);
  assert.equal(resolvers.Query.list({}, { limit: 2 }).length, 2);
  assert.equal(resolvers.Query.list({}, {}).length, 5);
  assert.throws(() => resolvers.Query.list({}, { limit: 0 }), /from 1 to 1000/);
  assert.throws(() => resolvers.Query.list({}, { limit: 5000 }), /from 1 to 1000/);
  db.close();
});

test('Query.count counts what the prefix matches', () => {
  const { db, resolvers } = make();
  db.set('a:1', 1);
  db.set('a:2', 2);
  db.set('b:1', 3);
  assert.equal(resolvers.Query.count({}, {}), 3);
  assert.equal(resolvers.Query.count({}, { prefix: 'a:' }), 2);
  db.close();
});

test('Mutation.set stores the value and answers what it stored', () => {
  const { db, resolvers } = make();
  assert.deepEqual(resolvers.Mutation.set({}, { key: 'user:1', value: { id: 1 } }), { key: 'user:1', value: { id: 1 } });
  assert.deepEqual(db.get('user:1'), { id: 1 });
  db.close();
});

test('Mutation.set refuses a missing key or a missing value', () => {
  const { db, resolvers } = make();
  assert.throws(() => resolvers.Mutation.set({}, { value: 1 }), /args\.key/);
  assert.throws(() => resolvers.Mutation.set({}, { key: '' , value: 1 }), /args\.key/);
  assert.throws(() => resolvers.Mutation.set({}, { key: 'k' }), /args\.value/);
  db.close();
});

test('Mutation.delete answers whether the key was there', () => {
  const { db, resolvers } = make();
  db.set('k', 1);
  assert.equal(resolvers.Mutation.delete({}, { key: 'k' }), true);
  assert.equal(resolvers.Mutation.delete({}, { key: 'k' }), false);
  db.close();
});

test('a resolver ignores the arguments GraphQL passes it that it does not use', () => {
  const { db, resolvers } = make();
  db.set('k', 1);
  assert.equal(resolvers.Query.get({ parent: true }, { key: 'k' }, { user: 'x' }, { fieldName: 'get' }), 1);
  db.close();
});

test('resolvers need a handle and a sane namespace', () => {
  assert.throws(() => createResolvers({}), /open qeed handle/);
  const db = new Qeed(':memory:');
  assert.throws(() => createResolvers(db, { namespace: '' }), /namespace/);
  db.close();
});
