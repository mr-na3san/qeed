'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const token = 'server-ops-token-value';

test('each op receives only the options it declares, and still answers 200', async (t) => {
  const db = new Qeed(':memory:', { changeLog: true });
  const app = db.listen({ token });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const post = (key, body) => fetch(`${app.url}/v1/kv/${encodeURIComponent(key)}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const put = (key, body) => fetch(`${app.url}/v1/kv/${encodeURIComponent(key)}`, { method: 'PUT', headers: auth, body: JSON.stringify(body) });

  const created = await put('counter', { value: 1 });
  assert.ok([200, 201].includes(created.status), `PUT answered ${created.status}`);

  const incMeta = await post('counter', { op: 'inc', amount: 1, meta: { note: 'x' } });
  assert.equal(incMeta.status, 200, 'inc with meta used to be refused after the key check');

  const pushMeta = await post('list', { op: 'push', value: 'a', meta: { note: 'x' } });
  assert.equal(pushMeta.status, 200);

  const pullTtl = await post('list', { op: 'pull', value: 'a', ttl: 5000 });
  assert.equal(pullTtl.status, 200);

  const incTtl = await post('counter', { op: 'inc', amount: 1, ttl: 5000 });
  assert.equal(incTtl.status, 200);
  assert.equal((await incTtl.json()).result, 3);

  const setIfMeta = await post('guarded', { op: 'setIf', expected: undefined, missing: true, value: 1, meta: { a: 1 } });
  assert.equal(setIfMeta.status, 200);
  assert.equal((await setIfMeta.json()).result, true);

  const decMeta = await post('counter', { op: 'dec', amount: 1, meta: { note: 'x' } });
  assert.equal(decMeta.status, 200);

  const mergeTtl = await post('merged', { op: 'merge', value: { a: 1 }, ttl: 5000 });
  assert.equal(mergeTtl.status, 200);

  assert.equal(db.get('counter'), 2, 'inc, inc and dec leave the counter at two');
});
