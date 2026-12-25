'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const Qeed = require('..');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-atomic-'));

function run(script, args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script, ...args], { cwd: root }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stderr}`));
      else resolve(stdout.trim());
    });
  });
}

const incScript = `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000 });
const rounds = Number(process.argv[3]);
for (let i = 0; i < rounds; i += 1) db.inc('counter');
db.close();
`;

const pushScript = `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000 });
const rounds = Number(process.argv[3]);
const tag = process.argv[4];
for (let i = 0; i < rounds; i += 1) db.push('list', tag + i);
db.close();
`;

const casScript = `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000 });
let won = 0;
for (let i = 0; i < Number(process.argv[3]); i += 1) {
  if (db.setIf('claim', Qeed.MISSING, process.argv[4])) won += 1;
}
process.stdout.write(String(won));
db.close();
`;

test('four processes incrementing one counter lose no updates', async () => {
  const dir = tmp();
  const file = path.join(dir, 'counter.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('counter', 0);
  await Promise.all([0, 1, 2, 3].map(() => run(incScript, [root, file, '50'])));
  db.cache.clear();
  assert.equal(db.get('counter'), 200);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('four processes pushing to one array lose no items', async () => {
  const dir = tmp();
  const file = path.join(dir, 'list.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('list', []);
  await Promise.all([0, 1, 2, 3].map((id) => run(pushScript, [root, file, '25', `p${id}-`])));
  db.cache.clear();
  const list = db.get('list');
  assert.equal(list.length, 100);
  assert.equal(new Set(list).size, 100);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setIf on a missing key is won by exactly one process', async () => {
  const dir = tmp();
  const file = path.join(dir, 'cas.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  const outputs = await Promise.all([0, 1, 2].map((id) => run(casScript, [root, file, '20', `owner${id}`])));
  const total = outputs.reduce((sum, value) => sum + Number(value), 0);
  assert.equal(total, 1);
  db.cache.clear();
  assert.match(String(db.get('claim')), /^owner[0-2]$/);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('two handles in one process still add up', () => {
  const dir = tmp();
  const file = path.join(dir, 'handles.sqlite');
  const first = new Qeed(file, { autoSweep: false });
  const second = new Qeed(file, { autoSweep: false });
  first.set('n', 0);
  for (let i = 0; i < 100; i += 1) {
    first.inc('n');
    second.inc('n');
  }
  assert.equal(first.get('n'), 200);
  assert.equal(second.get('n'), 200);
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('inc reads the file, not a stale cache entry, before it writes', () => {
  const dir = tmp();
  const file = path.join(dir, 'stale.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('n', 1);
  assert.equal(db.get('n'), 1);
  db.database.db.prepare('UPDATE qeed SET value = ? WHERE key = ?').run(Buffer.from('41'), 'n');
  assert.equal(db.inc('n'), 42);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed increment inside a batch leaves nothing behind', () => {
  const db = new Qeed(':memory:');
  db.set('text', 'not a number');
  assert.throws(() => db.batch([
    { type: 'set', key: 'a', value: 1 },
    { type: 'inc', key: 'text' }
  ]), /number/);
  assert.equal(db.has('a'), false);
  db.close();
});

test('pull and dec keep the array and the number consistent across handles', () => {
  const dir = tmp();
  const file = path.join(dir, 'mixed.sqlite');
  const first = new Qeed(file, { autoSweep: false });
  const second = new Qeed(file, { autoSweep: false });
  first.set('list', [1, 2, 3, 4]);
  first.pull('list', 2);
  assert.deepEqual(second.get('list'), [1, 3, 4]);
  second.set('n', 10);
  assert.equal(first.dec('n', 4), 6);
  assert.equal(second.get('n'), 6);
  first.close();
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ensure creates a key exactly once under contention', async () => {
  const dir = tmp();
  const file = path.join(dir, 'ensure.sqlite');
  const script = `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000 });
db.ensure('config', { created: true, stamp: process.argv[3] });
db.close();
`;
  await Promise.all([0, 1, 2, 3].map((id) => run(script, [root, file, `p${id}`])));
  const db = new Qeed(file, { autoSweep: false });
  assert.equal(db.stats().keys, 1);
  db.cache.clear();
  assert.equal(db.get('config').created, true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cacheConsistency file sees a write made by another process', async () => {
  const dir = tmp();
  const file = path.join(dir, 'fresh.sqlite');
  const db = new Qeed(file, { autoSweep: false, cacheConsistency: 'file' });
  db.set('k', 'before');
  assert.equal(db.get('k'), 'before');
  await run(incScript.replace(/inc\('counter'\)/, "set('k', 'after')"), [root, file, '1']);
  assert.equal(db.get('k'), 'after');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the default cache stays per process', async () => {
  const dir = tmp();
  const file = path.join(dir, 'stale.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', 'before');
  assert.equal(db.get('k'), 'before');
  await run(incScript.replace(/inc\('counter'\)/, "set('k', 'after')"), [root, file, '1']);
  assert.equal(db.get('k'), 'before');
  db.cache.clear();
  assert.equal(db.get('k'), 'after');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
