'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../src/store');
const { createServer } = require('../src/server');

test('the http layer adds, lists and completes a note', async () => {
  const store = openStore(':memory:');
  const server = createServer(store);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(`${base}/notes`, { method: 'POST', body: JSON.stringify({ text: 'ship it' }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const listed = await (await fetch(`${base}/notes`)).json();
    assert.deepEqual(listed.map((note) => note.text), ['ship it']);
    assert.equal((await fetch(`${base}/notes/${encodeURIComponent(id)}/done`, { method: 'POST' })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/notes?open=1`)).json(), []);
    assert.equal((await fetch(`${base}/notes`, { method: 'POST', body: '{}' })).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});
