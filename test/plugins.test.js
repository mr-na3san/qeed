'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

test('a plugin is installed once with the store', () => {
  const db = new Qeed(':memory:');
  try {
    let received = null;
    const returned = db.use({
      name: 'greeter',
      install(store) {
        received = store;
        store.set('plugin:greeter', 'ready');
      }
    });
    assert.equal(returned, db, 'use does not chain');
    assert.equal(received, db);
    assert.equal(db.get('plugin:greeter'), 'ready');
    assert.deepEqual(db.plugins(), ['greeter']);
  } finally {
    db.close();
  }
});

test('plugins chain in the order they are installed', () => {
  const db = new Qeed(':memory:');
  try {
    db.use({ name: 'one', install() {} }).use({ name: 'two', install() {} });
    assert.deepEqual(db.plugins(), ['one', 'two']);
  } finally {
    db.close();
  }
});

test('installing the same name twice is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.use({ name: 'once', install() {} });
    assert.throws(() => db.use({ name: 'once', install() {} }), (error) => {
      assert.equal(error.code, 'QEED_EXISTS');
      assert.equal(error.details.plugin, 'once');
      return true;
    });
    assert.deepEqual(db.plugins(), ['once']);
  } finally {
    db.close();
  }
});

test('a plugin that throws is not registered and the error surfaces', () => {
  const db = new Qeed(':memory:');
  try {
    assert.throws(() => db.use({
      name: 'broken',
      install() {
        throw new Error('plugin failed');
      }
    }), /plugin failed/);
    assert.deepEqual(db.plugins(), []);
  } finally {
    db.close();
  }
});

test('a malformed plugin is refused', () => {
  const db = new Qeed(':memory:');
  try {
    for (const plugin of [null, undefined, 'plugin', 7, {}, { name: '' }, { name: '  ' }, { name: 7 }, { name: 'no-install' }, { name: 'x', install: 'not a function' }]) {
      assert.throws(() => db.use(plugin), (error) => error.name === 'ValidationError');
    }
    assert.deepEqual(db.plugins(), []);
  } finally {
    db.close();
  }
});

test('a plugin cannot install into a closed store', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.use({ name: 'late', install() {} }), (error) => error.code === 'QEED_CLOSED');
});
