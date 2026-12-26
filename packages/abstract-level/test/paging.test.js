'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { QeedLevel } = require('..');

const fill = async (level, count) => {
  const batch = [];
  for (let index = 0; index < count; index += 1) batch.push({ type: 'put', key: `k${String(index).padStart(5, '0')}`, value: index });
  await level.batch(batch);
};

test('iteration reads every key across pages, not just the first', async () => {
  const level = new QeedLevel(':memory:', { pageSize: 7 });
  await level.open();
  await fill(level, 100);
  const seen = [];
  for await (const [key] of level.iterator()) seen.push(key);
  assert.equal(seen.length, 100);
  assert.equal(new Set(seen).size, 100);
  await level.close();
});

test('clear deletes every key across pages and leaves nothing behind', async () => {
  const level = new QeedLevel(':memory:', { pageSize: 9 });
  await level.open();
  await fill(level, 100);
  await level.clear();
  assert.equal(await level.iterator().next(), undefined);
  const remaining = [];
  for await (const [key] of level.iterator()) remaining.push(key);
  assert.deepEqual(remaining, []);
  await level.close();
});

test('clear with a limit still respects it across a page boundary', async () => {
  const level = new QeedLevel(':memory:', { pageSize: 4 });
  await level.open();
  await fill(level, 30);
  await level.clear({ limit: 10 });
  const left = [];
  for await (const [key] of level.iterator()) left.push(key);
  assert.equal(left.length, 20);
  await level.close();
});
