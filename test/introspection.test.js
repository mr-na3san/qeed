const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

test('listeners() counts what was registered and nothing internal', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.listeners().events, {});
  assert.equal(db.listeners().taps, 1);
  db.on('set', () => {});
  db.on('set', () => {});
  db.on('delete', () => {});
  const summary = db.listeners();
  assert.deepEqual(summary.events, { set: 2, delete: 1 });
  assert.equal(summary.total, 3);
  assert.equal(summary.watchers, 0);
  db.close();
});

test('listeners() counts watchers and once listeners that have not fired', () => {
  const db = new Qeed(':memory:');
  db.watch('user:*', () => {});
  db.once('set', () => {});
  assert.equal(db.listeners().watchers, 1);
  assert.deepEqual(db.listeners().events, { set: 1 });
  db.set('a', 1);
  assert.deepEqual(db.listeners().events, {});
  db.close();
});

test('eventCounts() counts every emission, whether or not anyone listened', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1);
  db.set('a', 2);
  db.delete('a');
  db.get('missing');
  assert.deepEqual(db.eventCounts(), { set: 2, delete: 1 });
  db.on('set', () => {});
  db.set('b', 1);
  assert.equal(db.eventCounts().set, 3);
  db.close();
});

test('watchers see only their pattern, and the count follows them', () => {
  const db = new Qeed(':memory:');
  const seen = [];
  const off = db.watch('user:*', (event) => seen.push(event.key));
  db.set('user:1', 1);
  db.set('other', 2);
  db.delete('user:1');
  assert.deepEqual(seen, ['user:1', 'user:1']);
  assert.equal(db.listeners().watchers, 1);
  off();
  assert.equal(db.listeners().watchers, 0);
  db.close();
});

test('closeOnExit closes the handle when the process gets SIGTERM', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-exit-'));
  const file = path.join(dir, 'app.sqlite');
  const script = path.join(dir, 'app.js');
  fs.writeFileSync(script, `
const Qeed = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'index.js'))});
const db = new Qeed(${JSON.stringify(file)});
db.set('user:1', { name: 'Ada' });
db.closeOnExit();
process.stdout.write('ready\\n');
setInterval(() => {}, 1000);
`);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  child.kill('SIGTERM');
  const code = await new Promise((resolve) => child.once('exit', (signal, status) => resolve(signal === null ? status : signal)));
  assert.equal(code, 'SIGTERM');
  const reopened = new Qeed(file);
  assert.deepEqual(reopened.get('user:1'), { name: 'Ada' });
  assert.equal(reopened.verify().ok, true);
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the returned function stops the handlers', () => {
  const db = new Qeed(':memory:');
  const before = process.listenerCount('SIGTERM');
  const off = db.closeOnExit();
  assert.equal(process.listenerCount('SIGTERM'), before + 1);
  off();
  assert.equal(process.listenerCount('SIGTERM'), before);
  db.close();
});
