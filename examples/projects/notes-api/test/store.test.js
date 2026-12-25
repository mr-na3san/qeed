'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../src/store');

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  return { dir, file: path.join(dir, 'notes.sqlite') };
}

test('a note is added, listed and completed', () => {
  const { dir, file } = temporary();
  try {
    const store = openStore(file);
    const first = store.add({ text: 'buy milk' });
    store.add({ text: 'call ada' });
    assert.deepEqual(store.list().map((note) => note.text).sort(), ['buy milk', 'call ada']);
    assert.equal(store.complete(first), true);
    assert.equal(store.list({ openOnly: true }).length, 1);
    assert.equal(store.list({ openOnly: true })[0].text, 'call ada');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a note without text is refused', () => {
  const { dir, file } = temporary();
  try {
    const store = openStore(file);
    assert.throws(() => store.add({}), /a note needs text/);
    assert.throws(() => store.add({ text: '   ' }), /a note needs text/);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removing a note that is not there reports false', () => {
  const { dir, file } = temporary();
  try {
    const store = openStore(file);
    assert.equal(store.remove('note:404'), false);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
