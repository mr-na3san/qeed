'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('@na3san/qeed');
const { QeedSessionStore } = require('..');

const store = (pageSize) => {
  const db = new Qeed(':memory:');
  return { db, store: new QeedSessionStore({ db, pageSize }) };
};

const save = (instance, id) => new Promise((resolve, reject) => {
  instance.set(id, { cookie: { expires: new Date(Date.now() + 60000) }, user: id }, (error) => (error ? reject(error) : resolve()));
});

test('all() reads every session across pages', async () => {
  const { db, store: instance } = store(4);
  for (let index = 0; index < 30; index += 1) await save(instance, `s${index}`);
  const all = await new Promise((resolve, reject) => instance.all((error, sessions) => (error ? reject(error) : resolve(sessions))));
  assert.equal(all.length, 30);
  db.close();
});

test('clear() removes every session across pages', async () => {
  const { db, store: instance } = store(4);
  for (let index = 0; index < 30; index += 1) await save(instance, `s${index}`);
  await new Promise((resolve, reject) => instance.clear((error) => (error ? reject(error) : resolve())));
  const left = await new Promise((resolve, reject) => instance.all((error, sessions) => (error ? reject(error) : resolve(sessions))));
  assert.deepEqual(left, []);
  assert.equal(db.count({ namespace: 'sessions' }), 0);
  db.close();
});
