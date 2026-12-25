'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const root = path.resolve(__dirname, '..');
const bin = path.join(root, 'bin', 'qeed.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-hostile-'));

const cases = [];
function attack(name, run) {
  cases.push({ name, run });
}

function throwsWith(label, fn, code) {
  attack(label, () => {
    let threw = false;
    try {
      fn();
    } catch (error) {
      threw = true;
      assert.equal(error.code, code, `${label}: expected ${code}, received ${error.code} (${error.message})`);
      assert.ok(error instanceof Qeed.QeedError, `${label}: not a QeedError`);
      assert.ok(!/\/tmp\/|\/downloads\/|SELECT |INSERT |sqlite/i.test(error.message), `${label}: message leaks internals: ${error.message}`);
    }
    assert.equal(threw, true, `${label}: expected a throw`);
  });
}

function accepts(label, fn, check) {
  attack(label, () => {
    const value = fn();
    if (typeof check === 'function') check(value);
  });
}

const badKeys = [
  '', 'a'.repeat(1025), 'nul\u0000byte', null, undefined, 0, 1.5, true, false, [], {},
  () => {}, Symbol('k'), 10n, new Date(), /re/, new Map(), new Set(), new String('x'),
  Number.NaN, Infinity, -Infinity, Buffer.from('k'), new Uint8Array(2), ['a'], { key: 'a' }
];
badKeys.forEach((key, index) => {
  throwsWith(`key #${index} (${typeof key}) is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.set(key, 1);
    } finally {
      db.close();
    }
  }, 'QEED_INVALID_KEY');
});

const oddButLegalKeys = [
  ' ', '  spaced  ', 'emoji:😀', 'tab\there', 'newline\nkey', 'quote"key', "quote'key",
  'back\\slash', 'semi;colon', 'dash--comment', 'star*', 'question?', 'bracket[0]',
  'percent%s', 'brace{}', 'dollar$', 'at@sign', 'hash#', 'amp&', 'pipe|', 'caret^',
  'tilde~', 'backtick`', 'equals=', 'plus+', 'slash/', 'dot.', 'colon:', 'unicode:ñ',
  'rtl:مرحبا', 'cjk:中文', 'null-ish:null', 'json:{"a":1}', 'sql:\'; DROP TABLE qeed; --',
  'x'.repeat(1024)
];
oddButLegalKeys.forEach((key, index) => {
  accepts(`key #${index} round trips as data`, () => {
    const db = new Qeed(':memory:');
    try {
      db.set(key, index);
      assert.equal(db.get(key), index);
      assert.deepEqual(db.keys(), [key]);
    } finally {
      db.close();
    }
  });
});

const badNamespaces = [
  '', '.hidden', '-dash', '_under', 'a'.repeat(65), 'has space', 'nul\u0000', 'slash/',
  'back\\slash', 'quote"', "quote'", 'semi;', 'star*', 'paren(', 'at@', 'hash#', null,
  undefined, 5, {}, [], true
];
badNamespaces.forEach((namespace, index) => {
  throwsWith(`namespace #${index} is refused`, () => new Qeed(':memory:', { namespace }), 'QEED_VALIDATION');
});

const circular = {};
circular.self = circular;
const deep = (levels) => {
  let value = 1;
  for (let i = 0; i < levels; i += 1) value = { next: value };
  return value;
};
const badValues = [
  undefined, () => {}, Symbol('v'), 10n, Number.NaN, Infinity, -Infinity, circular,
  deep(70), { nested: { deeper: { deepest: () => 1 } } }, { ok: 1, bad: undefined },
  new Map([['a', 1]]), new Set([1]), /regex/, new (class Thing { constructor() { this.a = 1; } })(),
  { ['__proto__']: { polluted: true } }, { constructor: { prototype: { polluted: true } } },
  { nested: { prototype: { polluted: true } } }, new Date('invalid'), 'x'.repeat(2 * 1024 * 1024)
];
badValues.forEach((value, index) => {
  throwsWith(`value #${index} is refused`, () => {
    const db = new Qeed(':memory:', { maxValueSize: 1024 * 1024 });
    try {
      db.set('k', value);
    } finally {
      db.close();
    }
  }, index === 18 ? 'QEED_INVALID_VALUE' : 'QEED_INVALID_VALUE');
});

const goodValues = [
  null, true, false, 0, -0, 1.5, -1.5, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER,
  '', 'string', '😀', [], {}, [1, 2, 3], { a: [1, { b: null }] }, { '0': 'numeric key' },
  { 'a.b': 'dotted key' }, { '': 'empty key' }, [[1], [2]], Buffer.alloc(0), Buffer.from([0, 255]),
  { date: new Date('2026-01-01T00:00:00Z') }, deep(60), { unicode: '中文 مرحبا ñ' },
  { html: '<script>alert(1)</script>' }, { sql: "'; DROP TABLE qeed; --" },
  { template: '${process.exit(1)}' }, { proto: 'not a real prototype' }
];
goodValues.forEach((value, index) => {
  accepts(`value #${index} round trips`, () => {
    const db = new Qeed(':memory:');
    try {
      db.set('k', value);
      const back = db.get('k');
      if (Buffer.isBuffer(value)) {
        assert.deepEqual(back, value);
      } else {

        assert.deepEqual(back, JSON.parse(JSON.stringify(value)));
      }
    } finally {
      db.close();
    }
  });
});

attack('a value carrying __proto__ is refused before it is stored', () => {
  const db = new Qeed(':memory:');
  const payload = JSON.parse('{"__proto__":{"polluted":"yes"}}');
  assert.throws(() => db.set('k', payload), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.equal(db.has('k'), false);
  assert.equal({}.polluted, undefined);
  db.close();
});

attack('a hand edited file with __proto__ is sanitised on read', () => {
  const dir = tmp();
  const file = path.join(dir, 'edited.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', { safe: true });
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('{"__proto__":{"polluted":"yes"},"a":1}'), 'k');
  raw.close();
  const again = new Qeed(file, { autoSweep: false });
  const value = again.get('k');
  assert.equal({}.polluted, undefined);
  assert.equal(value.a, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(value, '__proto__'), false);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const queryAttacks = [
  ['field with a quote', (q) => q.where('a"b', 1)],
  ['field with a semicolon', (q) => q.where('a;DROP TABLE qeed', 1)],
  ['field with a json path escape', (q) => q.where('a".b', 1)],
  ['field with a dollar', (q) => q.where('$.a', 1)],
  ['field with a bracket', (q) => q.where('a[0]', 1)],
  ['field with a dash', (q) => q.where('a-b', 1)],
  ['field starting with a digit', (q) => q.where('0a', 1)],
  ['field that is only dots', (q) => q.where('...', 1)],
  ['field with __proto__', (q) => q.where('__proto__', 1)],
  ['field with constructor', (q) => q.where('a.constructor', 1)],
  ['field with prototype', (q) => q.where('prototype.x', 1)],
  ['field with 9 segments', (q) => q.where('a.b.c.d.e.f.g.h.i', 1)],
  ['empty field', (q) => q.where('', 1)],
  ['non string field', (q) => q.where(5, 1)],
  ['unknown operator', (q) => q.where('a', 'regex', 'x')],
  ['operator as a number', (q) => q.where('a', 5, 1)],
  ['in without an array', (q) => q.where('a', 'in', 'x')],
  ['in with an empty array', (q) => q.where('a', 'in', [])],
  ['between with one bound', (q) => q.where('a', 'between', [1])],
  ['between with three bounds', (q) => q.where('a', 'between', [1, 2, 3])],
  ['like with a number', (q) => q.where('a', 'like', 5)],
  ['like with a wildcard', (q) => q.where('a', 'like', '%')],
  ['like with an escape', (q) => q.where('a', 'like', 'a\\%b')],
  ['null with eq', (q) => q.where('a', null)],
  ['nan comparison', (q) => q.where('a', Number.NaN)],
  ['infinity comparison', (q) => q.where('a', Infinity)],
  ['object comparison', (q) => q.where('a', { b: 1 })],
  ['array comparison', (q) => q.where('a', [1])],
  ['function comparison', (q) => q.where('a', () => 1)],
  ['buffer comparison', (q) => q.where('a', Buffer.from('x'))],
  ['limit zero', (q) => q.limit(0)],
  ['limit over the cap', (q) => q.limit(10_001)],
  ['limit as a string', (q) => q.limit('10')],
  ['offset negative', (q) => q.offset(-1)],
  ['sort direction nonsense', (q) => q.sort('a', 'sideways')],
  ['sort on __proto__', (q) => q.sort('__proto__')],
  ['select nothing', (q) => q.select()],
  ['select __proto__', (q) => q.select('__proto__')],
  ['select a bad field', (q) => q.select('a"b')],
  ['pluck a bad field', (q) => q.pluck('a"b')],
  ['prefix empty', (q) => q.prefix('')],
  ['prefix with a wildcard', (q) => q.prefix('*')],
  ['prefix with a bracket', (q) => q.prefix('[')],
  ['prefix with a question mark', (q) => q.prefix('?')]
];
queryAttacks.forEach(([label, build]) => {
  attack(`query ${label} does not break the store`, () => {
    const db = new Qeed(':memory:');
    db.set('a', { b: 1 });
    db.set('a.b', 2);
    try {
      build(db.query()).get();
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, `${label}: not a QeedError`);
    }
    assert.equal(db.get('a').b, 1);
    db.close();
  });
});

const ftsQueries = [
  '"', '""', '"""', '"unclosed', 'a" OR "b', 'OR', 'AND', 'NOT', 'NEAR(a b)', 'a NEAR/2 b',
  'a*', '*a', '**', '-a', '+a', '^a', 'a^', 'a:b', 'body:a', 'column:value', '(a)', '((a))',
  'a AND (b OR c)', '{a}', '[a]', 'a\\', 'a\\"b', '\u0000', '\u0001\u0002', '😀', '中文',
  'a'.repeat(65), 'a '.repeat(40), '   ', '\t\n', 'null', 'undefined', 'SELECT * FROM qeed',
  "'; DROP TABLE qeed_fts; --", '%', '_', '?', '.', ',', ';', '!', '@', '#'
];
ftsQueries.forEach((query, index) => {
  attack(`search #${index} is handled without breaking the index`, () => {
    const db = new Qeed(':memory:', { fts: true });
    db.set('k', 'alpha beta gamma');
    try {
      const hits = db.search(query);
      assert.ok(Array.isArray(hits));
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, `search #${index}: not a QeedError`);
    }
    assert.equal(db.search('alpha').length, 1);
    db.close();
  });
});

const patterns = [
  '*', '**', '***', '*'.repeat(200), '?'.repeat(200), '*?*?*?*?', 'a*b*c*d*e*f*g*h',
  '['.repeat(50), ']', '[a-', '\\', '\\*', 'a'.repeat(1023), 'a'.repeat(1025),
  '**/**/**/**', '*a*a*a*a*a*a*a*a*a*a', 'user:*', 'user:?', 'user:[0-9]'
];
patterns.forEach((pattern, index) => {
  attack(`watch pattern #${index} matches in bounded time`, () => {
    const db = new Qeed(':memory:');
    const started = Date.now();
    let stop;
    try {
      stop = db.watch(pattern, () => {});
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError);
    }
    db.set('user:1', 1);
    db.set('a'.repeat(200), 2);
    if (stop) stop();
    assert.ok(Date.now() - started < 2000, `pattern #${index} took too long`);
    db.close();
  });
});

const badTtls = [0, -1, -0.5, 1.5, Number.NaN, Infinity, -Infinity, '1000', {}, [], true,
  Number.MAX_SAFE_INTEGER, Number.MAX_VALUE];
badTtls.forEach((ttl, index) => {
  throwsWith(`ttl #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.set('k', 1, { ttl });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const codecTamper = [];
for (const offset of [0, 1, 5, 11, 12, 15, 20]) {
  codecTamper.push(offset);
}
codecTamper.forEach((offset) => {
  attack(`flipping byte ${offset} of a sealed value is detected`, () => {
    const dir = tmp();
    const file = path.join(dir, 't.sqlite');
    const key = crypto.randomBytes(32);
    const db = new Qeed(file, { encryptionKey: key, autoSweep: false });
    db.set('k', 'a value long enough to have bytes');
    db.close();
    const raw = new BetterSqlite3(file);
    const row = raw.prepare('SELECT value FROM qeed WHERE key = ?').get('k');
    const bytes = Buffer.from(row.value);
    bytes[offset % bytes.length] ^= 0xff;
    raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(bytes, 'k');
    raw.close();
    const again = new Qeed(file, { encryptionKey: key, autoSweep: false });
    assert.throws(() => again.get('k'), (error) => error.code === 'QEED_DECRYPT');
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const badKeysForEncryption = [
  'short', Buffer.alloc(31), Buffer.alloc(33), 42, {}, [], true, Symbol('k')
];
badKeysForEncryption.forEach((key, index) => {
  throwsWith(`encryption key #${index} is refused`, () => new Qeed(':memory:', { encryptionKey: key }), 'QEED_VALIDATION');
});

attack('a truncated sealed value fails closed', () => {
  const dir = tmp();
  const file = path.join(dir, 'trunc.sqlite');
  const key = crypto.randomBytes(32);
  const db = new Qeed(file, { encryptionKey: key, autoSweep: false });
  db.set('k', 'value');
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.alloc(4), 'k');
  raw.close();
  const again = new Qeed(file, { encryptionKey: key, autoSweep: false });
  assert.throws(() => again.get('k'), (error) => error.code === 'QEED_DECRYPT');
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

attack('an unknown codec is refused instead of guessed', () => {
  const dir = tmp();
  const file = path.join(dir, 'codec.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', 1);
  db.close();
  const raw = new BetterSqlite3(file);
  raw.prepare("UPDATE qeed SET codec = 'zstd' WHERE key = ?").run('k');
  raw.close();
  const again = new Qeed(file, { autoSweep: false });
  assert.throws(() => again.get('k'), (error) => error.code === 'QEED_SCHEMA');
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const badLockNames = ['', 'a'.repeat(257), 'nul\u0000', null, 5, {}, []];
badLockNames.forEach((name, index) => {
  throwsWith(`lock name #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.acquireLock(name);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badLockTtls = [0, -1, 1.5, Number.NaN, Infinity, '1000', 25 * 60 * 60 * 1000];
badLockTtls.forEach((ttl, index) => {
  throwsWith(`lock ttl #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.acquireLock('job', { ttl });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

attack('a forged lock token cannot release or renew a lock', () => {
  const db = new Qeed(':memory:');
  const lock = db.acquireLock('job');
  assert.equal(db.releaseLock('job', 'forged'), false);
  assert.equal(db.renewLock('job', 'forged', 1000), null);
  assert.equal(db.releaseLock('job', lock.token), true);
  db.close();
});

attack('history refuses bad arguments', () => {
  const db = new Qeed(':memory:', { history: true });
  db.set('k', 1);
  db.set('k', 2);
  assert.throws(() => db.history('k', { limit: 0 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.history('k', { limit: 1001 }), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.at('now'), (error) => error.code === 'QEED_VALIDATION');
  assert.throws(() => db.at(Number.NaN), (error) => error.code === 'QEED_VALIDATION');
  assert.equal(db.revert('k', { seq: 999 }), false);
  db.close();
});

attack('a validator that throws is reported, not swallowed', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('k', () => {
    throw new Error('validator exploded');
  });
  assert.throws(() => db.set('k', 1), /validator exploded/);
  db.close();
});

attack('a predicate validator cannot smuggle a value through', () => {
  const db = new Qeed(':memory:');
  db.defineSchema('k', Qeed.validators.predicate(() => false));
  assert.throws(() => db.set('k', 1), (error) => error.code === 'QEED_VALIDATION');
  db.close();
});

const ndjsonValid = [
  '{"key":"a","value":1,"namespace":"default"}',
  '{"key":"a","value":1,"namespace":"ok"}'
];
const ndjsonLines = [
  '{"key":"","value":1}',
  '{"key":"a","value":{"__proto__":{"x":1}}}',
  '{"key":"a","type":"weird","value":1}',
  '{"key":"a","type":"buffer","value":"!!!not base64!!!"}',
  '{"key":"a","expiresAt":"soon"}',
  '{"key":"a","expiresAt":1.5}',
  '{"key":"a","value":1,"namespace":"bad namespace"}',
  '{"key":"a"}',
  '{"value":1}',
  '[]',
  'null',
  '"string"',
  'not json at all',
  '{"key":"a","value":1} trailing',
  '{"key":"a","value":1}{"key":"b","value":2}'
];
ndjsonValid.forEach((line, index) => {
  attack(`import accepts valid line #${index}`, () => {
    const dir = tmp();
    const file = path.join(dir, 'target.sqlite');
    const source = path.join(dir, 'in.ndjson');
    fs.writeFileSync(source, `${line}\n`);
    const db = new Qeed(file, { autoSweep: false });
    const report = db.import(source);
    assert.equal(report.count, 1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

ndjsonLines.forEach((line, index) => {
  attack(`import line #${index} is handled`, () => {
    const dir = tmp();
    const file = path.join(dir, 'target.sqlite');
    const source = path.join(dir, 'in.ndjson');
    fs.writeFileSync(source, `${line}\n`);
    const db = new Qeed(file, { autoSweep: false });
    try {
      db.import(source);
      assert.ok(db.stats().keys >= 0);
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, `line #${index}: not a QeedError`);
    }
    assert.equal(db.stats().keys, 0, `line #${index}: a rejected file left rows behind`);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const badDestinations = ['', '.', '/', '/tmp', '/proc/1/mem', '/dev/null', 'x'.repeat(5000)];
badDestinations.forEach((destination, index) => {
  attack(`export destination #${index} is refused or contained`, () => {
    const dir = tmp();
    const db = new Qeed(path.join(dir, 'db.sqlite'), { autoSweep: false });
    db.set('a', 1);
    try {
      const report = db.export(destination, { overwrite: true });
      assert.ok(typeof report.path === 'string');
      assert.ok(!fs.existsSync(destination) || fs.statSync(destination).isFile());
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, `destination #${index}: not a QeedError`);
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const fakeDatabases = {
  empty: '',
  garbage: 'this is not a sqlite file at all, not even close',
  header: 'SQLite format 3\u0000',
  sqliteOther: null
};
Object.entries(fakeDatabases).forEach(([name, content]) => {
  attack(`restore from a ${name} file is refused`, () => {
    const dir = tmp();
    const file = path.join(dir, 'db.sqlite');
    const source = path.join(dir, `${name}.sqlite`);
    if (name === 'sqliteOther') {
      const other = new BetterSqlite3(source);
      other.exec('CREATE TABLE unrelated (a TEXT)');
      other.close();
    } else {
      fs.writeFileSync(source, content);
    }
    const db = new Qeed(file, { autoSweep: false });
    db.set('a', 1);
    assert.throws(() => db.restore(source), (error) => error.code === 'QEED_BACKUP');
    assert.equal(db.get('a'), 1, 'the store must survive a bad restore');
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

const badBranchNames = ['', '..', '../escape', 'a/b', 'a\\b', 'a'.repeat(65), 'name with space', null, 5];
badBranchNames.forEach((name, index) => {
  throwsWith(`branch name #${index} is refused`, () => {
    const dir = tmp();
    const db = new Qeed(path.join(dir, 'db.sqlite'), { autoSweep: false });
    try {
      db.branch(name);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 'QEED_VALIDATION');
});

const badCrons = [
  '', '*', '* *', '* * *', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *',
  '* * 0 * *', '* * 32 * *', '* * * 0 *', '* * * 13 *', '* * * * 7', 'a * * * *',
  '* b * * *', '*/0 * * * *', '*/x * * * *', '5-1 * * * *', '1-1-1 * * * *',
  ', * * * *', '*, * * * *', '* * * * 1-7', '-5 * * * *', '1,,2 * * * *', '1/2/3 * * * *'
];
badCrons.forEach((expression, index) => {
  throwsWith(`cron expression #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.queue('jobs').cron(expression, {});
    } finally {
      db.close();
    }
  }, 'QEED_QUEUE');
});

attack('a queue rejects a payload it cannot store', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('jobs');
  assert.throws(() => queue.add(() => 1), (error) => error.code === 'QEED_INVALID_VALUE');
  assert.throws(() => queue.add(Symbol('x')), (error) => error.code === 'QEED_INVALID_VALUE');
  db.close();
});

const badVectors = [[], [Number.NaN], [Infinity], [1, 'a'], 'vector', null, {}, [null], [[]]];
badVectors.forEach((vector, index) => {
  throwsWith(`vector #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.vectors().set('k', vector);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badReplicas = [
  '', ' ', 'a'.repeat(33), '-lead', '.lead', 'has space', 'semi;colon', "quote's",
  'slash/es', 'nul\u0000', null, 7, {}, [], true
];
badReplicas.forEach((replica, index) => {
  throwsWith(`crdt replica id #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.crdt({ replicaId: replica });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badDocNames = [
  '', ' ', 'a'.repeat(129), '.lead', '-lead', 'has space', 'slash/es', 'semi;colon',
  'nul\u0000', null, 5, {}
];
badDocNames.forEach((name, index) => {
  throwsWith(`crdt document name #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.crdt({ replicaId: 'a' }).doc(name);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badFields = [
  '', ' ', 'a'.repeat(129), '.lead', 'has space', 'slash/es', 'colon:name', 'nul\u0000', null, 9
];
badFields.forEach((field, index) => {
  throwsWith(`crdt field name #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.crdt({ replicaId: 'a' }).doc('doc').set(field, 1);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const malformedOps = [
  ['null op', null],
  ['undefined op', undefined],
  ['string op', 'register'],
  ['number op', 42],
  ['array op', []],
  ['empty object', {}],
  ['unknown kind', { kind: 'merge', doc: 'doc', field: 'f', clock: { ts: 1, counter: 0, replica: 'b' } }],
  ['kind from prototype', { kind: 'toString', doc: 'doc', field: 'f', clock: { ts: 1, counter: 0, replica: 'b' } }],
  ['missing clock', { kind: 'register', doc: 'doc', field: 'f', value: 1 }],
  ['string clock', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: 'now' }],
  ['nan clock', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: { ts: NaN, counter: 0, replica: 'b' } }],
  ['infinite clock', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: { ts: Infinity, counter: 0, replica: 'b' } }],
  ['nan counter', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: { ts: 1, counter: NaN, replica: 'b' } }],
  ['numeric replica', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: { ts: 1, counter: 0, replica: 5 } }],
  ['bad doc name', { kind: 'register', doc: '', field: 'f', value: 1, clock: { ts: 1, counter: 0, replica: 'b' } }],
  ['bad field name', { kind: 'register', doc: 'doc', field: '', value: 1, clock: { ts: 1, counter: 0, replica: 'b' } }],
  ['string counter', { kind: 'register', doc: 'doc', field: 'f', value: 1, clock: { ts: 1, counter: '0', replica: 'b' } }],
  ['numeric doc', { kind: 'register', doc: 42, field: 'f', value: 1, clock: { ts: 1, counter: 0, replica: 'b' } }]
];
malformedOps.forEach(([label, op]) => {
  accepts(`crdt op is skipped: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      const replica = db.crdt({ replicaId: 'a' });
      const result = replica.applyOps([op]);
      assert.equal(result.applied, 0, `${label}: applied`);
      assert.equal(result.skipped, 1, `${label}: skipped`);
      assert.deepEqual(replica.doc('doc').value(), {}, `${label}: wrote state`);
    } finally {
      db.close();
    }
  });
});

const crdtBadValues = [
  ['function', () => {}],
  ['symbol', Symbol('v')],
  ['nan', NaN],
  ['infinity', Infinity],
  ['undefined', undefined],
  ['prototype key', JSON.parse('{"__proto__":{"polluted":true}}')],
  ['constructor key', JSON.parse('{"constructor":{"prototype":{"polluted":true}}}')]
];
crdtBadValues.forEach(([label, value]) => {
  throwsWith(`crdt value is refused: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.crdt({ replicaId: 'a' }).doc('doc').set('f', value);
    } finally {
      db.close();
    }
  }, 'QEED_INVALID_VALUE');
});

accepts('crdt insert clamps a huge index', () => {
  const db = new Qeed(':memory:');
  try {
    const doc = db.crdt({ replicaId: 'a' }).doc('doc');
    doc.insert('list', 0, 'a');
    doc.insert('list', 1e9, 'b');
    assert.deepEqual(doc.value().list, ['a', 'b']);
  } finally {
    db.close();
  }
});

accepts('crdt insert clamps a negative index', () => {
  const db = new Qeed(':memory:');
  try {
    const doc = db.crdt({ replicaId: 'a' }).doc('doc');
    doc.insert('list', 0, 'a');
    doc.insert('list', -5, 'b');
    assert.deepEqual(doc.value().list, ['b', 'a']);
  } finally {
    db.close();
  }
});

accepts('crdt deleteAt out of range is a no-op', () => {
  const db = new Qeed(':memory:');
  try {
    const doc = db.crdt({ replicaId: 'a' }).doc('doc');
    doc.insert('list', 0, 'a');
    assert.equal(doc.deleteAt('list', 1e9), null);
    assert.deepEqual(doc.value().list, ['a']);
  } finally {
    db.close();
  }
});

accepts('crdt delete of an unknown sequence id changes nothing', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('doc').insert('list', 0, 'a');
    replica.applyOps([{ kind: 'seq-delete', doc: 'doc', field: 'list', id: 'ghost', clock: { ts: 9e12, counter: 0, replica: 'b' } }]);
    assert.deepEqual(replica.doc('doc').value().list, ['a']);
  } finally {
    db.close();
  }
});

accepts('crdt insert with an unknown anchor stays visible', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.applyOps([{ kind: 'seq-insert', doc: 'doc', field: 'list', id: 'b:1', after: 'ghost', value: 'v', clock: { ts: 5, counter: 0, replica: 'b' } }]);
    assert.deepEqual(replica.doc('doc').value().list, ['v']);
  } finally {
    db.close();
  }
});

accepts('crdt skips a flood of junk operations', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    const result = replica.applyOps(new Array(5000).fill(null));
    assert.equal(result.applied, 0);
    assert.equal(result.skipped, 5000);
    assert.equal(replica.size(), 0);
  } finally {
    db.close();
  }
});

accepts('crdt sync with itself moves nothing', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('doc').set('f', 1);
    assert.deepEqual(replica.sync(replica), { sent: 0, received: 0 });
  } finally {
    db.close();
  }
});

throwsWith('crdt sync with a foreign object is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.crdt({ replicaId: 'a' }).sync({ replica: 'b' });
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

throwsWith('crdt applyOps without an array is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.crdt({ replicaId: 'a' }).applyOps({ ops: [] });
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

accepts('crdt keeps a replayed operation out of the log twice', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('doc').set('f', 1);
    const ops = replica.exportOps();
    const again = replica.applyOps(ops);
    assert.equal(again.applied, 0);
    assert.equal(replica.size(), ops.length);
  } finally {
    db.close();
  }
});

accepts('crdt reads a field it never wrote as undefined', () => {
  const db = new Qeed(':memory:');
  try {
    assert.equal(db.crdt({ replicaId: 'a' }).doc('doc').get('missing'), undefined);
  } finally {
    db.close();
  }
});

accepts('crdt exportOps filters by document and by clock', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('one').set('f', 1);
    replica.doc('two').set('f', 2);
    const first = replica.ops()[0].clock.ts;
    assert.equal(replica.exportOps({ doc: 'one' }).length, 1);
    assert.equal(replica.exportOps({ since: first - 1 }).length, 2);
    assert.equal(replica.exportOps({ since: Number.MAX_SAFE_INTEGER }).length, 0);
    assert.deepEqual(replica.documents().sort(), ['one', 'two']);
  } finally {
    db.close();
  }
});

const badClusterNames = ['', ' ', 'a'.repeat(65), '.lead', 'has space', 'slash/es', 'nul\u0000', null, 7, {}];
badClusterNames.forEach((name, index) => {
  throwsWith(`cluster name #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.cluster(name);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badNodeIds = ['', ' ', 'a'.repeat(65), '-lead', 'has space', 'slash/es', 'nul\u0000', null, 7, []];
badNodeIds.forEach((nodeId, index) => {
  throwsWith(`cluster node id #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.cluster('jobs', { nodeId });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badLeases = [0, 99, -1, 1.5, '1000', null, Number.NaN, Infinity];
badLeases.forEach((lease, index) => {
  throwsWith(`cluster lease #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.cluster('jobs', { lease });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

throwsWith('cluster write without a function is refused', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a' });
    node.campaign();
    node.write({ not: 'a function' });
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

throwsWith('cluster applyLog without an array is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.cluster('jobs', { nodeId: 'a' }).applyLog({ entries: [] }, () => {});
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

throwsWith('cluster applyLog without a handler is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.cluster('jobs', { nodeId: 'a' }).applyLog([], null);
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

accepts('cluster write from a follower is refused and writes nothing', () => {
  const db = new Qeed(':memory:');
  try {
    const leader = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    const follower = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
    leader.campaign();
    let threw = null;
    try {
      follower.write(() => db.set('smuggled', true));
    } catch (error) {
      threw = error;
    }
    assert.ok(threw, 'a follower write must throw');
    assert.equal(threw.code, 'QEED_NOT_LEADER');
    assert.equal(db.has('smuggled'), false, 'the callback ran anyway');
    assert.equal(leader.lastIndex(), 0);
  } finally {
    db.close();
  }
});

accepts('cluster stale fence is refused and writes nothing', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    node.campaign();
    node.campaign();
    assert.throws(() => node.write(() => db.set('stale', true), { fence: 1 }), (error) => error.code === 'QEED_NOT_LEADER');
    assert.equal(db.has('stale'), false);
    assert.equal(node.lastIndex(), 0);
  } finally {
    db.close();
  }
});

accepts('a callback that throws leaves no log entry and burns no index', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    node.campaign();
    assert.throws(() => node.write(() => { throw new Error('boom'); }), /boom/);
    assert.equal(node.lastIndex(), 0);
    assert.deepEqual(node.log(), []);
    assert.equal(node.write(() => 'after').index, 1);
  } finally {
    db.close();
  }
});

const badLogEntries = [
  ['null entry', null],
  ['string entry', 'entry'],
  ['empty object', {}],
  ['string index', { index: '1' }],
  ['float index', { index: 1.5 }],
  ['negative index', { index: -1 }],
  ['infinite index', { index: Infinity }],
  ['nan index', { index: NaN }]
];
badLogEntries.forEach(([label, entry]) => {
  throwsWith(`cluster applyLog refuses an entry: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.cluster('jobs', { nodeId: 'a' }).applyLog([entry], () => {});
    } finally {
      db.close();
    }
  }, 'QEED_CLUSTER');
});

throwsWith('cluster applyLog refuses a hole', () => {
  const db = new Qeed(':memory:');
  try {
    const follower = db.cluster('jobs', { nodeId: 'f' });
    follower.applyLog([{ index: 5 }], () => {});
  } finally {
    db.close();
  }
}, 'QEED_CLUSTER');

accepts('cluster applyLog skips a resent entry', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    node.campaign();
    node.write(() => 1);
    const follower = db.cluster('jobs', { nodeId: 'f' });
    assert.equal(follower.applyLog(node.exportLog(), () => {}).applied, 1);
    assert.equal(follower.applyLog(node.exportLog(), () => {}).applied, 0);
    assert.equal(follower.appliedIndex(), 1);
  } finally {
    db.close();
  }
});

accepts('cluster resign from a follower is a no-op', () => {
  const db = new Qeed(':memory:');
  try {
    const leader = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    const follower = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
    leader.campaign();
    assert.equal(follower.resign(), false);
    assert.equal(follower.renew(), false);
    assert.equal(leader.isLeader(), true);
  } finally {
    db.close();
  }
});

accepts('cluster leave is idempotent', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    node.join();
    assert.equal(node.leave(), true);
    assert.equal(node.leave(), false);
    assert.deepEqual(node.members(), []);
  } finally {
    db.close();
  }
});

accepts('cluster status on an empty cluster is null-safe', () => {
  const db = new Qeed(':memory:');
  try {
    const status = db.cluster('jobs', { nodeId: 'a' }).status();
    assert.equal(status.leader, null);
    assert.equal(status.fence, null);
    assert.equal(status.isLeader, false);
    assert.equal(status.members, 0);
    assert.equal(status.lastIndex, 0);
  } finally {
    db.close();
  }
});

accepts('cluster terms and fences only move forward', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    const terms = [node.campaign(), node.campaign(), node.campaign()].map((result) => result.term);
    assert.deepEqual(terms, [1, 2, 3]);
    assert.equal(node.fence(), 3);
    node.resign();
    assert.equal(node.campaign().term, 4);
  } finally {
    db.close();
  }
});

accepts('cluster log payloads go through the normal value checks', () => {
  const db = new Qeed(':memory:');
  try {
    const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
    node.campaign();
    assert.throws(() => node.write(() => 1, { payload: JSON.parse('{"__proto__":{"x":1}}') }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.equal(node.lastIndex(), 0);
  } finally {
    db.close();
  }
});

const crdtCompactCases = [
  ['empty name', ''],
  ['bad name', 'a/b'],
  ['too long', 'a'.repeat(129)],
  ['number', 42],
  ['null', null]
];
crdtCompactCases.forEach(([label, doc], index) => {
  throwsWith(`crdt compact refuses a document name: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.crdt({ replicaId: 'a' }).compact({ doc });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

accepts('crdt compact on a document with no operations is a no-op', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('other').set('f', 1);
    const result = replica.compact({ doc: 'empty' });
    assert.equal(result.kept, 0);
    assert.equal(result.dropped, 0);
    assert.equal(replica.size(), 1);
  } finally {
    db.close();
  }
});

accepts('crdt compact leaves a document it was not asked about alone', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    replica.doc('one').set('f', 1);
    replica.doc('one').set('f', 2);
    replica.doc('two').set('f', 1);
    replica.doc('two').set('f', 2);
    replica.compact({ doc: 'one' });
    assert.equal(replica.ops({ doc: 'two' }).length, 2);
    assert.equal(replica.doc('two').value().f, 2);
  } finally {
    db.close();
  }
});

accepts('crdt compact cannot be used to lose a live entry', () => {
  const db = new Qeed(':memory:');
  try {
    const replica = db.crdt({ replicaId: 'a' });
    const doc = replica.doc('doc');
    for (let index = 0; index < 12; index += 1) doc.insert('items', index, `v${index}`);
    for (let index = 0; index < 12; index += 2) doc.deleteAt('items', index);
    const before = JSON.stringify(doc.value());
    replica.compact();
    assert.equal(JSON.stringify(doc.value()), before);
    assert.ok(doc.value().items.length > 0);
  } finally {
    db.close();
  }
});

const badMemoryNames = ['', ' ', 'a'.repeat(65), '.lead', 'has space', 'slash/es', 'nul\u0000', null, 7, {}];
badMemoryNames.forEach((name, index) => {
  throwsWith(`memory name #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory(name);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badMemoryOptions = [
  ['ttl zero', { ttl: 0 }],
  ['ttl negative', { ttl: -5 }],
  ['ttl float', { ttl: 1.5 }],
  ['maxItems zero', { maxItems: 0 }],
  ['maxItems negative', { maxItems: -3 }],
  ['halfLife zero', { halfLife: 0 }],
  ['halfLife negative', { halfLife: -1 }],
  ['halfLife nan', { halfLife: NaN }],
  ['embedder number', { embedder: 42 }],
  ['embedder empty object', { embedder: {} }],
  ['rerank number', { rerank: 42 }]
];
badMemoryOptions.forEach(([label, options]) => {
  throwsWith(`memory option is refused: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory('notes', options);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badRememberTexts = [['empty', ''], ['spaces', '   '], ['number', 42], ['null', null], ['object', {}], ['array', []]];
badRememberTexts.forEach(([label, text]) => {
  throwsWith(`memory remember refuses text: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory('notes').remember(text);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badImportance = [-1, 1.5, 2, 'high', Number.NaN, Infinity];
badImportance.forEach((importance, index) => {
  throwsWith(`memory importance #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory('notes').remember('a fact', { importance });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

throwsWith('memory remember refuses an empty id', () => {
  const db = new Qeed(':memory:');
  try {
    db.memory('notes').remember('a fact', { id: '' });
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

const badQueries = [['empty', ''], ['spaces', '  '], ['number', 7], ['null', null], ['object', {}]];
badQueries.forEach(([label, query]) => {
  throwsWith(`memory recall refuses a query: ${label}`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory('notes').recall(query);
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

const badKs = [0, -1, 501, 1.5, '5', null, Number.NaN];
badKs.forEach((k, index) => {
  throwsWith(`memory recall k #${index} is refused`, () => {
    const db = new Qeed(':memory:');
    try {
      db.memory('notes').recall('a fact', { k });
    } finally {
      db.close();
    }
  }, 'QEED_VALIDATION');
});

throwsWith('memory rerank that does not return an array is refused', () => {
  const db = new Qeed(':memory:');
  try {
    const memory = db.memory('notes', { rerank: () => 'nope' });
    memory.remember('a fact about deploys');
    memory.recall('deploys');
  } finally {
    db.close();
  }
}, 'QEED_VALIDATION');

accepts('memory recall on an empty memory returns nothing', () => {
  const db = new Qeed(':memory:');
  try {
    const result = db.memory('notes').recall('anything at all');
    assert.deepEqual(result.hits, []);
    assert.deepEqual(result.sources, { lexical: 0, semantic: 0 });
  } finally {
    db.close();
  }
});

accepts('memory forget of an unknown id is false', () => {
  const db = new Qeed(':memory:');
  try {
    assert.equal(db.memory('notes').forget('never-stored'), false);
  } finally {
    db.close();
  }
});

accepts('memory with mismatched vector sizes refuses the second write instead of mixing', () => {
  const db = new Qeed(':memory:');
  try {
    const memory = db.memory('notes', { embedder: () => [1, 0, 0, 0, 0, 0, 0, 0] });
    memory.remember('a fact with an eight dim vector');
    assert.throws(
      () => memory.remember('a fact with a two dim vector', { vector: [1, 0] }),
      (error) => error.code === 'QEED_VALIDATION' && /8/.test(error.message) && /2/.test(error.message)
    );
    assert.equal(memory.recall('a fact').hits.length, 1, 'recall still searches the eight dim store');
    assert.equal(memory.stats().items, 1, 'the refused item was not stored');
  } finally {
    db.close();
  }
});

accepts('memory prune with an override does not change the stored policy', () => {
  const db = new Qeed(':memory:');
  try {
    const memory = db.memory('notes', { maxItems: 5 });
    memory.remember('one');
    memory.remember('two');
    assert.equal(memory.prune({ maxItems: 1 }).kept, 1);
    assert.equal(memory.stats().maxItems, 5);
  } finally {
    db.close();
  }
});

accepts('memory survives a value that JSON cannot hold', () => {
  const db = new Qeed(':memory:');
  try {
    const memory = db.memory('notes');
    assert.throws(() => memory.remember('a fact', { meta: { fn: () => 1 } }), (error) => error.code === 'QEED_INVALID_VALUE');
    assert.equal(memory.stats().items, 0);
    assert.equal(memory.stats().vectors, 0);
  } finally {
    db.close();
  }
});

const mergeBranchNames = ['', ' ', 'a'.repeat(65), 'bad/name', '..', null, 7, {}];
mergeBranchNames.forEach((name, index) => {
  throwsWith(`mergeBranch name #${index} is refused`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-h-'));
    const db = new Qeed(path.join(dir, 'app.sqlite'), { autoSweep: false });
    try {
      db.mergeBranch(name);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 'QEED_VALIDATION');
});

['mine', '', null, 5, {}].forEach((strategy, index) => {
  throwsWith(`mergeBranch strategy #${index} is refused`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-h-'));
    const db = new Qeed(path.join(dir, 'app.sqlite'), { autoSweep: false });
    try {
      db.branch('work');
      db.mergeBranch('work', { strategy });
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 'QEED_VALIDATION');
});

throwsWith('mergeBranch on a branch that does not exist is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-h-'));
  const db = new Qeed(path.join(dir, 'app.sqlite'), { autoSweep: false });
  try {
    db.mergeBranch('missing');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 'QEED_NOT_FOUND');

throwsWith('mergeBranch on an in-memory database is refused', () => {
  const db = new Qeed(':memory:');
  try {
    db.mergeBranch('work');
  } finally {
    db.close();
  }
}, 'QEED_UNSUPPORTED');

accepts('mergeBranch against a file that is not a database fails cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-merge-h-'));
  const file = path.join(dir, 'app.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  try {
    db.set('a', 1);
    const branchDir = path.join(dir, '.qeed-branches');
    fs.mkdirSync(branchDir, { recursive: true });
    fs.writeFileSync(path.join(branchDir, 'app.sqlite.work.sqlite'), 'not a database at all');
    let threw = null;
    try {
      db.mergeBranch('work');
    } catch (error) {
      threw = error;
    }
    assert.ok(threw, 'a corrupt branch must not merge silently');
    assert.ok(threw.code, 'the failure carries a code');
    assert.ok(!/\/tmp\/|\/downloads\//.test(threw.message), 'the message leaks a path');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


const shardQueryCases = [
  ['negative limit', () => { const s = shardedHostile(); try { return s.query().limit(-1).get(); } finally { s.close(); } }],
  ['zero limit', () => { const s = shardedHostile(); try { return s.query().limit(0).get(); } finally { s.close(); } }],
  ['string limit', () => { const s = shardedHostile(); try { return s.query().limit('5').get(); } finally { s.close(); } }],
  ['negative offset', () => { const s = shardedHostile(); try { return s.query().offset(-3).get(); } finally { s.close(); } }],
  ['bad sort direction', () => { const s = shardedHostile(); try { return s.query().sort('key', 'sideways').get(); } finally { s.close(); } }],
  ['unknown field', () => { const s = shardedHostile(); try { return s.query().where('nope', 1).get(); } finally { s.close(); } }],
  ['bad pluck field', () => { const s = shardedHostile(); try { return s.query().pluck('nope').get(); } finally { s.close(); } }]
];

function shardedHostile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-shard-hostile-'));
  const files = [0, 1, 2].map((index) => path.join(dir, `s${index}.sqlite`));
  const sharded = Qeed.sharded(files, { autoSweep: false });
  sharded.set('a', { n: 1 });
  sharded.set('b', { n: 2 });
  return sharded;
}

shardQueryCases.forEach(([label, run]) => {
  attack(`sharded query survives ${label}`, () => {
    let threw = null;
    let value;
    try {
      value = run();
    } catch (error) {
      threw = error;
    }
    if (threw) {
      assert.ok(threw.code, `${label}: the failure carries no code`);
      assert.ok(!/\/tmp\/|SELECT |sqlite/i.test(threw.message), `${label}: the message leaks internals: ${threw.message}`);
    } else {
      assert.ok(value !== undefined, `${label}: returned nothing at all`);
    }
  });
});

accepts('a sharded lock with a bad name is refused', () => {
  const sharded = shardedHostile();
  try {
    assert.throws(() => sharded.acquireLock('', { ttl: 1000 }), (error) => Boolean(error.code));
  } finally {
    sharded.close();
  }
});

test('the hostile cases above behave as expected', async (t) => {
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
    t.diagnostic(`${failed} of ${cases.length} hostile cases failed`);
    for (const failure of failures.slice(0, 20)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} hostile cases failed`);
  assert.ok(cases.length >= 300, `only ${cases.length} hostile cases ran`);
  t.diagnostic(`hostile suite part one: ${cases.length} distinct cases`);
});
