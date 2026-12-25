'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('@na3san/qeed');
const { QeedLevel } = require('..');

const open = async (options = {}) => {
  const db = options.db || new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, ...options });
  await level.open();
  return { db, level };
};

const collect = async (iterator) => {
  const rows = [];
  for await (const entry of iterator) rows.push(entry);
  return rows;
};

test('it is an AbstractLevel and opens and closes', async () => {
  const { level, db } = await open();
  assert.equal(level.status, 'open');
  await level.close();
  assert.equal(level.status, 'closed');
  db.close();
});

test('put and get round-trip, and a missing key is undefined', async () => {
  const { level, db } = await open();
  await level.put('a', 'one');
  assert.equal(await level.get('a'), 'one');
  assert.equal(await level.get('missing'), undefined);
  assert.equal(await level.has('a'), true);
  assert.equal(await level.has('missing'), false);
  db.close();
});

test('getSync answers without a promise, which is what a synchronous store is for', async () => {
  const { level, db } = await open();
  await level.put('a', 'value');
  assert.equal(level.getSync('a'), 'value');
  assert.equal(level.getSync('missing'), undefined);
  db.close();
});

test('getMany answers each key it was given, present or missing', async () => {
  const { level, db } = await open();
  await level.batch([{ type: 'put', key: 'a', value: 'one' }, { type: 'put', key: 'b', value: 'two' }]);
  assert.deepEqual(await level.getMany(['a', 'nope', 'b']), ['one', undefined, 'two']);
  assert.deepEqual(await level.getMany([]), []);
  assert.deepEqual(await level.getMany(['nope']), [undefined]);
  db.close();
});

test('del removes one key and leaves the rest', async () => {
  const { level, db } = await open();
  await level.put('a', 'one');
  await level.put('b', 'two');
  await level.del('a');
  assert.equal(await level.get('a'), undefined);
  assert.equal(await level.get('b'), 'two');
  await level.del('a');
  db.close();
});

test('a batch writes and deletes together', async () => {
  const { level, db } = await open();
  await level.put('a', 'one');
  await level.batch([{ type: 'put', key: 'b', value: 'two' }, { type: 'del', key: 'a' }]);
  assert.equal(await level.get('a'), undefined);
  assert.equal(await level.get('b'), 'two');
  db.close();
});

test('an iterator walks in order, in reverse, within a range and up to a limit', async () => {
  const { level, db } = await open();
  await level.batch([
    { type: 'put', key: 'a', value: '1' },
    { type: 'put', key: 'b', value: '2' },
    { type: 'put', key: 'c', value: '3' },
    { type: 'put', key: 'd', value: '4' }
  ]);
  assert.deepEqual(await collect(level.iterator()), [['a', '1'], ['b', '2'], ['c', '3'], ['d', '4']]);
  assert.deepEqual(await collect(level.iterator({ reverse: true })), [['d', '4'], ['c', '3'], ['b', '2'], ['a', '1']]);
  assert.deepEqual(await collect(level.iterator({ gte: 'b', lt: 'd' })), [['b', '2'], ['c', '3']]);
  assert.deepEqual(await collect(level.iterator({ limit: 2 })), [['a', '1'], ['b', '2']]);
  db.close();
});

test('keys and values iterators yield their half', async () => {
  const { level, db } = await open();
  await level.batch([{ type: 'put', key: 'a', value: 'one' }, { type: 'put', key: 'b', value: 'two' }]);
  assert.deepEqual(await collect(level.keys()), ['a', 'b']);
  assert.deepEqual(await collect(level.values()), ['one', 'two']);
  db.close();
});

test('clear empties the level namespace and nothing else in the file', async () => {
  const { level, db } = await open();
  db.set('outside', 1);
  await level.batch([{ type: 'put', key: 'a', value: '1' }, { type: 'put', key: 'b', value: '2' }]);
  await level.clear();
  assert.equal(await level.get('a'), undefined);
  assert.equal(db.get('outside'), 1);
  db.close();
});

test('a sublevel is a prefixed view of the same store', async () => {
  const { level, db } = await open();
  const users = level.sublevel('users');
  await users.put('1', 'ada');
  assert.equal(await users.get('1'), 'ada');
  assert.equal(await level.get('!users!1'), 'ada');
  assert.deepEqual(await collect(users.keys()), ['1']);
  db.close();
});

test('a file-backed level keeps its keys across a reopen, and closing it closes the handle it owns', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-level-'));
  try {
    const file = path.join(dir, 'level.sqlite');
    const first = new QeedLevel(file);
    await first.open();
    await first.put('a', 'kept');
    await first.close();
    const second = new QeedLevel(file);
    await second.open();
    assert.equal(await second.get('a'), 'kept');
    await second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a handle passed in is not closed by the level, so two levels can share it', async () => {
  const db = new Qeed(':memory:');
  const one = new QeedLevel('unused', { db, namespace: 'one' });
  const two = new QeedLevel('unused', { db, namespace: 'two' });
  await one.open();
  await two.open();
  await one.put('a', 'one');
  await two.put('a', 'two');
  assert.equal(await one.get('a'), 'one');
  assert.equal(await two.get('a'), 'two');
  await one.close();
  assert.equal(await two.get('a'), 'two');
  assert.equal(db.get('a', { namespace: 'one' }), 'one');
  db.close();
});

test('clear honours a range instead of emptying the namespace', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'ranged' });
  await level.open();
  for (const key of ['a', 'b', 'c', 'd']) await level.put(key, key);
  await level.clear({ gte: 'b', lt: 'd' });
  assert.deepEqual(await level.iterator({}).all(), [['a', 'a'], ['d', 'd']]);
  await level.clear({ lte: 'a' });
  assert.deepEqual(await level.iterator({}).all(), [['d', 'd']]);
  await level.clear();
  assert.deepEqual(await level.iterator({}).all(), []);
  db.close();
});

test('clearing a sublevel leaves the parent keys alone', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'subs' });
  await level.open();
  await level.put('parent', 'kept');
  const users = level.sublevel('users', { valueEncoding: 'json' });
  const posts = level.sublevel('posts', { valueEncoding: 'json' });
  await users.put('u1', { name: 'one' });
  await users.put('u2', { name: 'two' });
  await posts.put('p1', { title: 'one' });
  await users.clear();
  assert.deepEqual(await level.iterator({}).all(), [['!posts!p1', '{"title":"one"}'], ['parent', 'kept']]);
  assert.deepEqual(await posts.iterator({}).all(), [['p1', { title: 'one' }]]);
  await posts.clear();
  assert.deepEqual(await level.iterator({}).all(), [['parent', 'kept']]);
  db.close();
});

test('range filters follow the byte order the store iterates in', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'order' });
  await level.open();
  const astral = '\u{1F600}';
  const wide = '\uFF5E';
  await level.put('a', 'a');
  await level.put(wide, 'wide');
  await level.put(astral, 'astral');
  const stored = (await level.iterator({}).all()).map(([key]) => key);
  assert.deepEqual(stored, ['a', wide, astral], 'the store iterates in UTF-8 byte order');
  const fromAstral = (await level.iterator({ gte: astral }).all()).map(([key]) => key);
  assert.deepEqual(fromAstral, [astral]);
  const underWide = (await level.iterator({ lt: astral }).all()).map(([key]) => key);
  assert.deepEqual(underWide, ['a', wide]);
  db.close();
});

test('the manifest matches what the adapter implements', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'manifest' });
  await level.open();
  assert.equal(level.supports.batch, true, 'batch is implemented, so it is declared');
  assert.equal(level.supports.snapshots, false, 'no snapshot is offered');
  assert.equal(level.supports.explicitSnapshots, false);
  assert.equal(level.supports.seek, true);
  await level.put('a', 'a');
  await level.put('c', 'c');
  const iterator = level.iterator({});
  const seen = [];
  await iterator.seek('b');
  for await (const [key] of iterator) seen.push(key);
  assert.deepEqual(seen, ['c'], 'seek works, which is what the declared support claims');
  db.close();
});

test('seek works on keys, values and reverse iterators', async () => {
  const db = new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'seek' });
  await level.open();
  for (const key of ['a', 'b', 'c', 'd']) await level.put(key, key.toUpperCase());
  const keys = level.keys();
  await keys.seek('c');
  assert.deepEqual(await keys.all(), ['c', 'd']);
  const values = level.values();
  await values.seek('b');
  assert.deepEqual(await values.all(), ['B', 'C', 'D']);
  const reverse = level.iterator({ reverse: true });
  const backwards = [];
  await reverse.seek('c');
  for await (const [key] of reverse) backwards.push(key);
  assert.deepEqual(backwards, ['c', 'b', 'a']);
  const past = level.keys();
  await past.seek('zz');
  assert.deepEqual(await past.all(), []);
  db.close();
});
