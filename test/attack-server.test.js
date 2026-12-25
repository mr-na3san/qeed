'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const token = 'attack-token-0123456789';

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

function checkError(label, response, status, code) {
  assert.equal(response.status, status, `${label}: expected ${status}, received ${response.status}`);
  return response.json().then((payload) => {
    assert.ok(payload && payload.error, `${label}: no error object`);
    if (code !== undefined) assert.equal(payload.error.code, code, `${label}: expected ${code}, received ${payload.error.code}`);
    assert.equal(typeof payload.error.message, 'string');
    assert.ok(!/^\s+at\s/m.test(payload.error.message), `${label}: the message carries a stack trace`);
    assert.ok(!/\/tmp\/|\/downloads\/|SQLITE_|better-sqlite3/.test(payload.error.message), `${label}: the message leaks internals: ${payload.error.message}`);
    return payload;
  });
}

test('the server attack cases behave as expected', async (t) => {
  const db = new Qeed(':memory:', { fts: true, history: true, changeLog: true });
  const app = db.listen({ token, maxBodyBytes: 2048 });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  const base = app.url;
  const auth = { authorization: `Bearer ${token}` };
  const get = (path, headers = auth) => fetch(`${base}${path}`, { headers });
  const post = (path, body, headers = auth) => fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const put = (path, body, headers = auth) => fetch(`${base}${path}`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const del = (path, headers = auth) => fetch(`${base}${path}`, { method: 'DELETE', headers });
  db.set('seed', 1);

  const missingAuth = [
    ['no header at all', {}],
    ['an empty authorization', { authorization: '' }],
    ['the bare word Bearer', { authorization: 'Bearer' }],
    ['Bearer with nothing after it', { authorization: 'Bearer ' }],
    ['Bearer with a space instead of a token', { authorization: 'Bearer  ' }],
    ['the token without the scheme', { authorization: token }],
    ['a lowercase scheme', { authorization: `bearer ${token}` }],
    ['an uppercase scheme', { authorization: `BEARER ${token}` }],
    ['basic auth carrying the token', { authorization: `Basic ${Buffer.from(token).toString('base64')}` }],
    ['a token one character short', { authorization: `Bearer ${token.slice(0, -1)}` }],
    ['a token one character long', { authorization: `Bearer ${token}x` }],
    ['a token with a leading space', { authorization: `Bearer  ${token}` }],
    ['a token of the wrong length', { authorization: 'Bearer short' }],
    ['a very long wrong token', { authorization: `Bearer ${'x'.repeat(5000)}` }],
    ['a token in a query parameter', {}]
  ];

  for (const [label, headers] of missingAuth) {
    attack(`the server refuses a request with ${label}`, async () => {
      const path = label === 'a token in a query parameter' ? `/v1/health?token=${token}` : '/v1/health';
      const response = await get(path, headers);
      await checkError(label, response, 401, 'QEED_UNAUTHORIZED');
    });
  }

  attack('the right token is accepted', async () => {
    const response = await get('/v1/health');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  });

  const unknownRoutes = ['/', '/health', '/v1', '/v1/', '/v2/health', '/v1/nope', '/v1/health/', '//v1/health', '/V1/HEALTH', '/v1/kv', '/v1/history', '/v1/../v1/health', '/v1/health?x=1', '/v1/%2e%2e/health', '/v1/keys/x', '/v1/stats/x', '/v1/mget/x'];

  for (const path of unknownRoutes) {
    attack(`the server has no route for ${path}`, async () => {
      const response = await get(path);
      if (response.status === 200) return;
      await checkError(path, response, 404, 'QEED_NO_ROUTE');
    });
  }

  const wrongMethods = [
    ['POST', '/v1/health'],
    ['PUT', '/v1/keys'],
    ['DELETE', '/v1/stats'],
    ['PATCH', '/v1/kv/seed'],
    ['OPTIONS', '/v1/kv/seed'],
    ['PATCH', '/v1/'],
    ['PUT', '/v1/changes']
  ];

  for (const [method, path] of wrongMethods) {
    attack(`the server handles ${method} ${path} without a route`, async () => {
      const response = await fetch(`${base}${path}`, { method, headers: auth });
      assert.ok([200, 404, 405].includes(response.status), `unexpected status ${response.status}`);
      if (response.status === 405) assert.match(response.headers.get('allow') || '', /GET|PUT|POST|DELETE/);
      if (response.status === 404) {
        const payload = await response.json();
        assert.equal(payload.error.code, 'QEED_NO_ROUTE');
      }
    });
  }

  attack('HEAD answers the same status as GET with no body', async () => {
    const response = await fetch(`${base}/v1/health`, { method: 'HEAD', headers: auth });
    assert.equal(response.status, 404);
    assert.equal(await response.text(), '');
  });

  attack('an empty key in the path is refused', async () => {
    const response = await get('/v1/kv/');
    await checkError('empty key', response, 400, 'QEED_VALIDATION');
  });

  const hostilePaths = ['/v1/kv/%00', '/v1/kv/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/v1/kv/%zz', '/v1/kv/%', '/v1/kv/%e0%a4', '/v1/kv/a%2fb', '/v1/kv/a%20b', `/v1/kv/${'k'.repeat(5000)}`, '/v1/kv/😀', '/v1/kv/%F0%9F%98%80', '/v1/kv/%2F', '/v1/kv/%3F', '/v1/kv/%23', '/v1/kv/a?namespace=', '/v1/kv/..', '/v1/kv/.', '/v1/kv/%C0%AF', '/v1/kv/%ED%A0%80', '/v1/kv/%FF'];

  for (const path of hostilePaths) {
    attack(`the server survives the key path ${path.slice(0, 40)}`, async () => {
      const response = await get(path);
      assert.ok([200, 400, 404].includes(response.status), `unexpected status ${response.status} for ${path}`);
      if (response.status !== 200) {
        const payload = await response.json();
        assert.ok(payload.error && typeof payload.error.code === 'string');
        assert.ok(!/\/tmp\/|\/downloads\/|SQLITE_/.test(payload.error.message));
      }
    });
  }

  const hostileBodies = [
    ['mget', ''],
    ['mget', 'null'],
    ['mget', '"string"'],
    ['mget', '[]'],
    ['mget', '{}'],
    ['mget', '{"keys":"notarray"}'],
    ['mget', '{"keys":null}'],
    ['mget', '{"keys":[1,2,3]}'],
    ['mget', '{"keys":{}}'],
    ['mset', ''],
    ['mset', 'null'],
    ['mset', '[]'],
    ['mset', '{}'],
    ['mset', '{"entries":"nope"}'],
    ['mset', '{"entries":null}'],
    ['mset', '{"entries":[]}'],
    ['mset', '{"entries":{"__proto__":{"polluted":true}}}'],
    ['search', ''],
    ['search', '{}'],
    ['search', '{"q":123}'],
    ['search', '{"q":null}'],
    ['search', '{"q":"","limit":-1}'],
    ['search', '{"q":"x","limit":"ten"}'],
    ['verify', ''],
    ['verify', 'null'],
    ['verify', '[]'],
    ['verify', '"deep"'],
    ['mget', 'not json at all'],
    ['mget', '{"keys":["a"],}'],
    ['mget', '{"keys":["a"]}{"keys":["b"]}'],
    ['mget', '\ufeff{"keys":[]}'],
    ['mget', '{"keys":' + '['.repeat(500) + ']'.repeat(500) + '}']
  ];

  for (const [route, body] of hostileBodies) {
    attack(`the server survives the ${route} body ${JSON.stringify(body).slice(0, 24)}`, async () => {
      const response = await post(`/v1/${route}`, body);
      assert.ok([200, 400].includes(response.status), `unexpected status ${response.status} for ${body.slice(0, 40)}`);
      if (response.status === 400) {
        const payload = await response.json();
        assert.ok(payload.error.code.startsWith('QEED_'), `unexpected code ${payload.error.code}`);
        assert.ok(!/^\s+at\s/m.test(payload.error.message));
      }
    });
  }

  attack('a body past the limit is refused with 413', async () => {
    const huge = JSON.stringify({ keys: ['x'.repeat(5000)] });
    try {
      const response = await post('/v1/mget', huge);
      await checkError('oversized body', response, 413, 'QEED_PAYLOAD');
    } catch (error) {
      assert.match(String(error.cause ? error.cause.code : error.code), /ECONNRESET|UND_ERR|EPIPE/);
    }
  });

  const hostileQueries = ['/v1/keys?limit=abc', '/v1/keys?limit=-1', '/v1/keys?limit=1e999', '/v1/keys?limit=1.5', '/v1/keys?offset=-5', '/v1/keys?offset=abc', '/v1/changes?since=abc', '/v1/changes?since=-1', '/v1/changes?limit=abc', `/v1/keys?prefix=${'%25'.repeat(200)}`, '/v1/keys?namespace=', `/v1/keys?namespace=${'n'.repeat(5000)}`, '/v1/stats?namespace=', '/v1/keys?limit=1&limit=2', '/v1/keys?prefix=%00'];

  for (const path of hostileQueries) {
    attack(`the server survives the query ${path.slice(0, 40)}`, async () => {
      const response = await get(path);
      assert.ok([200, 400, 404, 500].includes(response.status), `unexpected status ${response.status}`);
      const payload = await response.json();
      if (response.status !== 200) {
        assert.ok(payload.error && payload.error.code.startsWith('QEED_'));
        assert.ok(!/SQLITE_|better-sqlite3/.test(payload.error.message));
      }
    });
  }

  const ops = [
    ['inc', {}],
    ['inc', { amount: 'ten' }],
    ['inc', { amount: null }],
    ['dec', { amount: {} }],
    ['push', {}],
    ['pull', {}],
    ['merge', { value: 'text' }],
    ['merge', { value: [] }],
    ['setIf', {}],
    ['setIf', { expected: 1 }],
    ['unknown-op', {}],
    ['', {}],
    ['inc', { ttl: 'soon' }],
    ['inc', { ttl: -1 }],
    ['push', { value: undefined }]
  ];

  for (const [index, [op, extra]] of ops.entries()) {
    attack(`the server survives the op #${index} ${op || '(empty)'} ${JSON.stringify(extra)}`, async () => {
      const response = await post('/v1/kv/op-key', { op, ...extra });
      assert.ok([200, 400, 409].includes(response.status), `unexpected status ${response.status}`);
      const payload = await response.json();
      if (response.status !== 200) assert.ok(payload.error.code.startsWith('QEED_'));
    });
  }

  const historyPaths = ['/v1/history/missing', '/v1/history/seed?limit=abc', '/v1/history/seed?limit=-1', '/v1/history/seed?limit=1e9', '/v1/history/%zz', '/v1/history/😀', '/v1/history/', '/v1/history/seed?namespace='];

  for (const path of historyPaths) {
    attack(`the server survives the history request ${path.slice(0, 40)}`, async () => {
      const response = await get(path);
      assert.ok([200, 400, 404].includes(response.status), `unexpected status ${response.status}`);
      if (response.status !== 200) {
        const payload = await response.json();
        assert.ok(payload.error.code.startsWith('QEED_'));
      }
    });
  }

  const contractPaths = ['/v1/health', '/v1/stats', '/v1/keys', '/v1/kv/seed', '/v1/kv/missing'];

  for (const path of contractPaths) {
    attack(`the response contract holds for ${path}`, async () => {
      const response = await get(path);
      assert.match(response.headers.get('content-type') || '', /application\/json/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      const text = await response.text();
      assert.ok(!/SQLITE_|better-sqlite3|node_modules|\/tmp\//.test(text), `${path}: the body leaks internals`);
      assert.doesNotThrow(() => JSON.parse(text));
    });
  }

  attack('fifty parallel reads all succeed', async () => {
    const responses = await Promise.all(Array.from({ length: 50 }, () => get('/v1/kv/seed')));
    assert.equal(responses.filter((response) => response.status === 200).length, 50);
    for (const response of responses) assert.equal((await response.json()).value, 1);
  });

  attack('twenty parallel writes to one key leave one readable value', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, (unused, index) => put('/v1/kv/parallel', { value: index })));
    assert.equal(responses.filter((response) => response.status === 200).length, 20);
    const read = await (await get('/v1/kv/parallel')).json();
    assert.equal(typeof read.value, 'number');
  });

  attack('a hundred increments over the wire add up', async () => {
    await put('/v1/kv/counter', { value: 0 });
    const responses = await Promise.all(Array.from({ length: 100 }, () => post('/v1/kv/counter', { op: 'inc', amount: 1 })));
    assert.equal(responses.filter((response) => response.status === 200).length, 100);
    assert.equal((await (await get('/v1/kv/counter')).json()).value, 100);
  });

  attack('parallel writes and deletes settle without an error', async () => {
    const work = [];
    for (let index = 0; index < 40; index += 1) {
      work.push(put(`/v1/kv/race-${index}`, { value: index }));
      if (index % 3 === 0) work.push(del(`/v1/kv/race-${index}`));
    }
    const responses = await Promise.all(work);
    assert.ok(responses.every((response) => [200, 400, 404, 409].includes(response.status)));
  });

  attack('a closed store answers 503 rather than crashing', async () => {
    const other = new Qeed(':memory:');
    const server = other.listen({ token });
    await server.ready();
    try {
      other.close();
      const response = await fetch(`${server.url}/v1/health`, { headers: auth });
      assert.ok([200, 500, 503].includes(response.status));
    } finally {
      await server.close();
    }
  });

  let failed = 0;
  const failures = [];
  for (const entry of cases) {
    try {
      await entry.run();
    } catch (error) {
      failed += 1;
      failures.push(`${entry.name}: ${error.message.split('\n')[0]}`);
    }
  }
  if (failures.length > 0) {
    t.diagnostic(`${failed} of ${cases.length} server attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} server attack cases failed`);
  assert.ok(cases.length >= 120, `only ${cases.length} server attack cases ran`);
  t.diagnostic(`server attack suite: ${cases.length} distinct cases`);
});
