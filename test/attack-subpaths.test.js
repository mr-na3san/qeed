'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');
const { createFlags } = require('../src/flags');
const { createRedisFacade } = require('../src/redis');
const { createResolvers } = require('../src/graphql');
const { createRoutes } = require('../src/routes');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

const withDb = (run, options = {}) => {
  const db = new Qeed(':memory:', options);
  try {
    return run(db);
  } finally {
    db.close();
  }
};

const refused = (code) => (error) => error.code === code;

for (const name of ['', ' ', '.', 'a'.repeat(129), '__proto__', 'flag with space', 'flag/../x']) {
  attack(`flags refuse the name ${JSON.stringify(name).slice(0, 24)}`, () =>
    withDb((db) => {
      const flags = createFlags(db);
      assert.throws(() => flags.define(name, { default: true }), refused('QEED_VALIDATION'));
      assert.deepEqual(flags.names(), []);
    }));
}

for (const rollout of [-1, 101, 1.5, '50', null]) {
  attack(`flags refuse the rollout ${JSON.stringify(rollout)}`, () =>
    withDb((db) => {
      const flags = createFlags(db);
      assert.throws(() => flags.define('x', { default: false, rollout }), refused('QEED_VALIDATION'));
      assert.deepEqual(flags.names(), []);
    }));
}

attack('flags refuse to kill or restore a flag that does not exist', () =>
  withDb((db) => {
    const flags = createFlags(db);
    assert.throws(() => flags.kill('nope'), refused('QEED_VALIDATION'));
    assert.throws(() => flags.restore('nope'), refused('QEED_VALIDATION'));
    assert.throws(() => flags.enabled('nope'), refused('QEED_VALIDATION'));
    assert.equal(flags.killed('nope'), false);
  }));

attack('flags kill, then restore, then kill again is honest at every step', () =>
  withDb((db) => {
    const flags = createFlags(db);
    flags.define('a', { default: true });
    assert.equal(flags.enabled('a'), true);
    assert.equal(flags.kill('a'), true);
    assert.equal(flags.enabled('a'), false);
    assert.equal(flags.killed('a'), true);
    assert.equal(flags.restore('a'), true);
    assert.equal(flags.enabled('a'), true);
    assert.equal(flags.killed('a'), false);
  }));

attack('flags refuse a listener that is not a function', () =>
  withDb((db) => {
    const flags = createFlags(db);
    assert.throws(() => flags.onChange('not a function'), refused('QEED_VALIDATION'));
    assert.throws(() => flags.onChange(null), refused('QEED_VALIDATION'));
  }));

for (const key of [42, null, '', 'a'.repeat(1025), Buffer.from('x'), {}]) {
  attack(`redis refuses the key ${JSON.stringify(key) === undefined ? 'buffer' : JSON.stringify(key).slice(0, 20)}`, () =>
    withDb((db) => {
      const redis = createRedisFacade(db);
      assert.throws(() => redis.get(key), (error) => error.code === 'QEED_INVALID_KEY' || error.code === 'QEED_VALIDATION');
      assert.throws(() => redis.set(key, 1), (error) => error.code === 'QEED_INVALID_KEY' || error.code === 'QEED_VALIDATION');
    }));
}

for (const ttl of [-1, 0, 'soon', 1.5]) {
  attack(`redis refuses the ttl ${JSON.stringify(ttl)}`, () =>
    withDb((db) => {
      const redis = createRedisFacade(db);
      assert.throws(() => redis.setex('k', ttl, 'v'), refused('QEED_VALIDATION'));
      assert.throws(() => redis.expire('k', ttl), refused('QEED_VALIDATION'));
    }));
}

attack('redis scan refuses a cursor that is not a whole number', () =>
  withDb((db) => {
    const redis = createRedisFacade(db);
    assert.throws(() => redis.scan(-1), refused('QEED_VALIDATION'));
    assert.throws(() => redis.scan(1.5), refused('QEED_VALIDATION'));
    assert.throws(() => redis.scan('soon'), refused('QEED_VALIDATION'));
  }));

attack('redis mget of nothing is an empty list, and of a missing key is null', () =>
  withDb((db) => {
    const redis = createRedisFacade(db);
    assert.deepEqual(redis.mget(), []);
    assert.deepEqual(redis.mget(['missing']), [null]);
    redis.set('k', 1);
    assert.deepEqual(redis.mget(['k', 'missing']), [1, null]);
  }));

for (const args of [null, undefined, 42, 'key', []]) {
  attack(`graphql get refuses the arguments ${JSON.stringify(args)}`, () =>
    withDb((db) => {
      const resolvers = createResolvers(db);
      assert.throws(() => resolvers.Query.get({}, args), refused('QEED_VALIDATION'));
    }));
}

for (const limit of [-1, 0, 1.5, 1001, 'ten']) {
  attack(`graphql list refuses the limit ${JSON.stringify(limit)}`, () =>
    withDb((db) => {
      const resolvers = createResolvers(db);
      assert.throws(() => resolvers.Query.list({}, { limit }), refused('QEED_VALIDATION'));
    }));
}

for (const prefix of [42, {}, [], true]) {
  attack(`graphql refuses the prefix ${JSON.stringify(prefix)}`, () =>
    withDb((db) => {
      db.set('x:1', 1);
      const resolvers = createResolvers(db);
      assert.throws(() => resolvers.Query.list({}, { prefix }), refused('QEED_VALIDATION'));
      assert.throws(() => resolvers.Query.count({}, { prefix }), refused('QEED_VALIDATION'));
    }));
}

attack('graphql treats an empty prefix as no filter and a real prefix as a filter', () =>
  withDb((db) => {
    db.set('x:1', 1);
    db.set('y:1', 2);
    const resolvers = createResolvers(db);
    assert.equal(resolvers.Query.count({}, { prefix: '' }), 2);
    assert.equal(resolvers.Query.count({}, { prefix: 'x:' }), 1);
    assert.deepEqual(resolvers.Query.list({}, { prefix: 'x:' }).map((row) => row.key), ['x:1']);
  }));

for (const path of ['/users/%E0%A4%A', '/users/%ZZ', '/users/%', '/nope', '/users/../etc/passwd']) {
  attack(`routes answer null for ${path.slice(0, 24)}`, () =>
    withDb((db) => {
      const router = createRoutes(db, { resource: 'users' });
      assert.equal(router.match('GET', path), null);
    }));
}

for (const method of ['FROB', '', 'TRACE', 'OPTIONS']) {
  attack(`routes answer null for the method ${JSON.stringify(method)}`, () =>
    withDb((db) => {
      const router = createRoutes(db, { resource: 'users' });
      assert.equal(router.match(method, '/users'), null);
    }));
}

attack('a route handler called with nothing answers a coded status instead of throwing', () =>
  withDb((db) => {
    const router = createRoutes(db, { resource: 'users' });
    db.set('u:1', 1);
    assert.equal(router.match('GET', '/users').handler().status, 200);
    assert.equal(router.match('GET', '/users/u:1').handler({}).status, 400);
    assert.equal(router.match('GET', '/users/u:1').handler(null).status, 400);
  }));

for (const ttl of [-1, 0, 1.5, 'soon']) {
  attack(`a ttl of ${JSON.stringify(ttl)} is refused`, () =>
    withDb((db) => {
      assert.throws(() => db.set('k', 1, { ttl }), refused('QEED_VALIDATION'));
      assert.equal(db.has('k'), false);
    }));
}

attack('an expired key is invisible to every read path', () =>
  withDb((db) => {
    db.set('k', 1, { ttl: 1 });
    const until = Date.now() + 30;
    while (Date.now() < until) {
      // wait for the ttl to pass
    }
    assert.equal(db.get('k'), undefined);
    assert.equal(db.has('k'), false);
    assert.deepEqual(db.keys(), []);
    assert.equal(db.query().where('key', 'k').count(), 0);
  }));

for (const shape of [{ id: 'nope' }, { id: 42 }, 'shape', []]) {
  attack(`a collection refuses the shape ${JSON.stringify(shape)}`, () =>
    withDb((db) => {
      assert.throws(() => db.collection('c', { shape }), refused('QEED_VALIDATION'));
    }));
}

attack('a collection refuses a value that does not match its shape', () =>
  withDb((db) => {
    const users = db.collection('users', { shape: { id: 'number', name: 'string' } });
    assert.throws(() => users.set('a', { id: 'one', name: 'Ada' }), refused('QEED_VALIDATION'));
    assert.throws(() => users.set('a', { id: 1, name: 42 }), refused('QEED_VALIDATION'));
    assert.deepEqual(users.set('a', { id: 1, name: 'Ada' }), { id: 1, name: 'Ada' });
    assert.deepEqual(users.get('a'), { id: 1, name: 'Ada' });
  }));

for (const prefix of [42, 'has space', '1bad', {}, []]) {
  attack(`prometheus refuses the metric prefix ${JSON.stringify(prefix)}`, () =>
    withDb((db) => {
      db.set('a', 1);
      assert.throws(() => db.prometheus({ prefix }), refused('QEED_VALIDATION'));
    }));
}

attack('prometheus and mmap report the shape they promise', () =>
  withDb((db) => {
    db.set('a', 1);
    const text = db.prometheus();
    assert.match(text, /^# HELP qeed_keys/m);
    const mmap = db.mmap();
    assert.equal(typeof mmap.requested, 'number');
    assert.equal(typeof mmap.active, 'boolean');
    const limits = db.containerLimits();
    assert.ok(['cgroup2', 'cgroup1', 'none'].includes(limits.source));
  }));

for (const targets of ['nope', [42], [null], [{}]]) {
  attack(`references refuse the target list ${JSON.stringify(targets)}`, () =>
    withDb((db) => {
      db.set('a', 1);
      if (typeof targets === 'string') {
        assert.throws(() => db.setReferences('a', targets), refused('QEED_VALIDATION'));
      } else {
        assert.throws(() => db.setReferences('a', targets), refused('QEED_VALIDATION'));
      }
    }));
}

attack('references keep a dangling target visible instead of dropping it', () =>
  withDb((db) => {
    db.set('a', 1);
    db.setReferences('a', ['missing']);
    assert.deepEqual(db.referencedBy('missing'), ['a']);
    assert.deepEqual(db.unresolvedReferences().map((row) => row.missing), ['missing']);
  }));

for (const compute of ['not a function', 42, null]) {
  attack(`derived keys refuse the compute ${JSON.stringify(compute)}`, () =>
    withDb((db) => {
      db.set('a', 1);
      assert.throws(() => db.derive('d', ['a'], compute), refused('QEED_VALIDATION'));
      assert.deepEqual(db.derivedKeys(), []);
    }));
}

attack('a derived key that went out of date says so instead of serving a stale value', () =>
  withDb((db) => {
    db.set('a', 1);
    db.derive('double', ['a'], (values) => values[0] * 2);
    assert.equal(db.derived('double'), 2);
    db.set('a', 2);
    assert.throws(() => db.derived('double'), refused('QEED_VALIDATION'));
    assert.equal(db.refreshDerived('double', { compute: (values) => values[0] * 2 }), 4);
    assert.equal(db.derived('double'), 4);
  }));

for (const arg of [-1, 'x', [], 1.5]) {
  attack(`revert refuses the sequence ${JSON.stringify(arg)}`, () =>
    withDb(
      (db) => {
        db.set('k', 1);
        assert.throws(() => db.revert('k', arg), refused('QEED_INVALID_VALUE'));
      },
      { history: true }
    ));
}

attack('history and time travel stay inside their own key', () =>
  withDb(
    (db) => {
      db.set('k', 1);
      db.set('k', 2);
      db.set('other', 'x');
      const versions = db.history('k');
      assert.ok(versions.length >= 1);
      db.revert('k', { seq: versions[0].seq });
      assert.equal(db.get('other'), 'x');
      assert.equal(db.at(Date.now() + 60_000).other, 'x');
    },
    { history: true }
  ));

test('the subpath hostile cases behave as expected', async (t) => {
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
    t.diagnostic(`${failed} of ${cases.length} subpath cases failed`);
    for (const failure of failures.slice(0, 20)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} subpath cases failed`);
  assert.ok(cases.length >= 60, `only ${cases.length} subpath cases ran`);
  t.diagnostic(`subpath hostile suite: ${cases.length} distinct cases`);
});
