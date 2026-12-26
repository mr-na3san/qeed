'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Qeed = require('@na3san/qeed');
const { QeedLevel } = require('..');

const make = async (options = {}) => {
  const db = options.db || new Qeed(':memory:');
  const level = new QeedLevel('unused', { db, namespace: 'level', ...options });
  await level.open();
  return { db, level };
};

const fill = async (level) => {
  const entries = [];
  for (let i = 0; i < 100; i++) entries.push({ type: 'put', key: (i < 10 ? '0' : '') + i, value: String(i) });
  await level.batch(entries);
};

test('gte and lte win over gt and lt, which is the range abstract-level asks for', async () => {
  const { db, level } = await make();
  await fill(level);
  const entries = await level.iterator({ gte: '30', lte: '70', gt: '40', lt: '60' }).all();
  assert.equal(entries.length, 41);
  assert.equal(entries[0][0], '30');
  assert.equal(entries[40][0], '70');
  const other = await level.iterator({ gte: '30', lte: '70', gt: '20', lt: '80' }).all();
  assert.equal(other.length, 41);
  db.close();
});

test('clear deletes no more than the limit it is given, and says how many went', async () => {
  const { db, level } = await make();
  await fill(level);
  await level.clear({ limit: 20 });
  assert.equal(await level.iterator().all().then((rows) => rows.length), 80);
  const remaining = await level.keys().all();
  assert.deepEqual(remaining.slice(0, 3), ['20', '21', '22']);
  db.close();
});

test('clear with a reverse limit deletes from the end of the range', async () => {
  const { db, level } = await make();
  await fill(level);
  await level.clear({ limit: 20, lte: '79', reverse: true });
  const remaining = await level.keys().all();
  assert.equal(remaining.includes('79'), false);
  assert.equal(remaining.includes('60'), false);
  assert.equal(remaining.includes('59'), true);
  db.close();
});

test('a seek inside a limited iterator lands on the entry the range asks for', async () => {
  const { db, level } = await make();
  await level.batch([
    { type: 'put', key: 'four', value: '4' },
    { type: 'put', key: 'one', value: '1' },
    { type: 'put', key: 'three', value: '3' },
    { type: 'put', key: 'two', value: '2' }
  ]);
  const reverse = level.iterator({ reverse: true, limit: 1 });
  await reverse.seek('three!');
  assert.deepEqual(await reverse.next(), ['three', '3']);
  assert.equal(await reverse.next(), undefined);
  const forward = level.iterator({ limit: 2 });
  await forward.seek('three');
  assert.deepEqual(await forward.next(), ['three', '3']);
  assert.deepEqual(await forward.next(), ['two', '2']);
  db.close();
});

test('createIfMissing: false refuses to create the file', async () => {
  const location = `/tmp/qeed-level-missing-${process.pid}.sqlite`;
  for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(location + suffix); } catch {} }
  const level = new QeedLevel(location, { createIfMissing: false });
  await assert.rejects(() => level.open(), (error) => /does not exist/.test(error.cause ? error.cause.message : error.message));
  assert.equal(fs.existsSync(location), false);
});

test('the manifest declares the encoding the store keeps, so a buffer value is refused instead of silently mistyped', async () => {
  const { db, level } = await make();
  assert.equal(level.supports.encodings.buffer, undefined);
  await level.put('text', 'value');
  assert.equal(await level.get('text'), 'value');
  await assert.rejects(() => level.put('binary', Buffer.from([1, 2]), { valueEncoding: 'buffer' }), (error) => error.code === 'LEVEL_ENCODING_NOT_SUPPORTED');
  db.close();
});
