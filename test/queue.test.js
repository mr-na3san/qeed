'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Qeed = require('..');
const { parseCron, nextCronTime, backoffDelay } = require('../src/managers/queue');

const root = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-queue-'));
const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {  } };

test('a job is added and claimed once', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail');
  const job = queue.add({ to: 'ada' });
  assert.ok(job.id);
  const claimed = queue.claim();
  assert.equal(claimed.id, job.id);
  assert.equal(claimed.state, 'active');
  assert.equal(claimed.attempts, 1);
  assert.equal(queue.claim(), null);
  db.close();
});

test('higher priority runs first and a delayed job waits', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail');
  queue.add('low', { priority: 1 });
  queue.add('late', { priority: 99, delay: 60_000 });
  queue.add('high', { priority: 10 });
  assert.equal(queue.claim().payload, 'high');
  assert.equal(queue.claim().payload, 'low');
  assert.equal(queue.claim(), null);
  db.close();
});

test('a job with the same priority runs in the order it was added', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail');
  queue.add('one');
  queue.add('two');
  queue.add('three');
  assert.deepEqual([queue.claim().payload, queue.claim().payload, queue.claim().payload], ['one', 'two', 'three']);
  db.close();
});

test('complete removes the job', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail');
  const job = queue.add('work');
  queue.claim();
  assert.equal(queue.complete(job.id), true);
  assert.equal(queue.stats().active, 0);
  assert.equal(queue.complete(job.id), false);
  db.close();
});

test('a failure schedules a retry and counts the attempt', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail', { delay: 1000, jitter: 0 });
  const job = queue.add('work', { maxAttempts: 3 });
  queue.claim();
  const before = Date.now();
  const result = queue.fail(job.id, new Error('smtp down'));
  assert.equal(result.state, 'pending');
  assert.equal(result.attempts, 1);
  assert.ok(result.runAt >= before + 500);
  const stored = queue.list()[0];
  assert.equal(stored.lastError, 'smtp down');
  db.close();
});

test('a job gives up after maxAttempts', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail', { delay: 1, jitter: 0 });
  const job = queue.add('work', { maxAttempts: 2 });
  queue.claim();
  assert.equal(queue.fail(job.id, 'first').state, 'pending');
  sleep(5);
  queue.claim();
  assert.equal(queue.fail(job.id, 'second').state, 'failed');
  assert.equal(queue.stats().failed, 1);
  db.close();
});

test('backoff grows exponentially and is capped', () => {
  const policy = { type: 'exponential', delay: 100, factor: 2, maxDelay: 500, jitter: 0 };
  assert.deepEqual([1, 2, 3, 4, 5].map((attempt) => backoffDelay(attempt, policy)), [100, 200, 400, 500, 500]);
  const fixed = { type: 'fixed', delay: 100, factor: 2, maxDelay: 500, jitter: 0 };
  assert.deepEqual([1, 2, 3].map((attempt) => backoffDelay(attempt, fixed)), [100, 100, 100]);
});

test('a job whose worker died is claimed again after its lease', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail', { lease: 100 });
  const job = queue.add('work');
  assert.equal(queue.claim({ worker: 'first' }).worker, 'first');
  assert.equal(queue.claim({ worker: 'second' }), null);
  sleep(150);
  const reclaimed = queue.claim({ worker: 'second' });
  assert.equal(reclaimed.id, job.id);
  assert.equal(reclaimed.worker, 'second');
  assert.equal(reclaimed.attempts, 1);
  db.close();
});

test('process runs jobs and counts what happened', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail', { delay: 1, jitter: 0 });
  queue.add('ok-1');
  queue.add('boom');
  queue.add('ok-2');
  const seen = [];
  const counts = queue.process((job) => {
    seen.push(job.payload);
    if (job.payload === 'boom') throw new Error('nope');
  });
  assert.deepEqual(seen, ['ok-1', 'boom', 'ok-2']);
  assert.deepEqual(counts, { done: 2, failed: 0, retried: 1 });
  db.close();
});

test('process stops at max', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail');
  for (let i = 0; i < 5; i += 1) queue.add(i);
  const counts = queue.process(() => {}, { max: 2 });
  assert.equal(counts.done, 2);
  assert.equal(queue.stats().pending, 3);
  db.close();
});

test('retryFailed puts failed jobs back', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('mail', { delay: 1, jitter: 0 });
  const job = queue.add('work', { maxAttempts: 1 });
  queue.claim();
  queue.fail(job.id, 'gave up');
  assert.equal(queue.stats().failed, 1);
  assert.equal(queue.retryFailed(), 1);
  assert.equal(queue.stats().pending, 1);
  assert.equal(queue.stats().failed, 0);
  db.close();
});

test('two processes never claim the same job', () => {
  const dir = tmp();
  const file = path.join(dir, 'queue.sqlite');
  const db = new Qeed(file, { autoSweep: false });
  const queue = db.queue('work');
  for (let i = 0; i < 40; i += 1) queue.add(`job-${i}`);
  const script = `
const Qeed = require(process.argv[1]);
const db = new Qeed(process.argv[2], { busyTimeout: 20000, autoSweep: false });
const queue = db.queue('work');
const taken = [];
for (;;) {
  const job = queue.claim({ worker: process.argv[3] });
  if (job === null) break;
  taken.push(job.id);
  queue.complete(job.id);
}
process.stdout.write(JSON.stringify(taken));
db.close();
`;
  const outputs = [0, 1, 2].map((id) => execFileSync(process.execPath, ['-e', script, root, file, `w${id}`], { cwd: root }).toString());
  const ids = outputs.flatMap((output) => JSON.parse(output));
  assert.equal(ids.length, 40);
  assert.equal(new Set(ids).size, 40);
  assert.equal(queue.stats().pending, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cron expressions parse and find the next minute', () => {
  const parsed = parseCron('*/15 9-17 * * 1-5');
  const from = new Date('2026-12-21T08:00:00').getTime();
  const next = nextCronTime(parsed, from);
  const date = new Date(next);
  assert.equal(date.getMinutes(), 0);
  assert.equal(date.getHours(), 9);
  assert.equal(date.getDay(), 1);
});

test('cron handles lists, ranges and single values', () => {
  const parsed = parseCron('5,35 0 1 1,6 *');
  assert.deepEqual([...parsed.minutes].sort((a, b) => a - b), [5, 35]);
  assert.deepEqual([...parsed.months].sort((a, b) => a - b), [1, 6]);
  assert.equal(nextCronTime(parsed, new Date('2026-01-01T00:00:00').getTime()), new Date('2026-01-01T00:05:00').getTime());
});

test('a bad cron expression is refused', () => {
  assert.throws(() => parseCron('* * *'), /five fields/);
  assert.throws(() => parseCron('61 * * * *'), /outside 0-59/);
  assert.throws(() => parseCron('* * * * nope'), /not understood/);
  assert.throws(() => parseCron('5-1 * * * *'), /backwards/);
});

test('a cron schedule creates a job when it comes due', () => {
  const db = new Qeed(':memory:');
  const queue = db.queue('reports');
  const schedule = queue.cron('*/5 * * * *', { kind: 'digest' });
  assert.equal(queue.schedules().length, 1);
  assert.equal(queue.tick(Date.now()), 0);
  assert.equal(queue.tick(schedule.nextRunAt), 1);
  assert.equal(queue.stats().pending, 1);
  const after = queue.schedules()[0];
  assert.ok(after.nextRunAt > schedule.nextRunAt);
  assert.equal(queue.unschedule(schedule.id), true);
  assert.equal(queue.schedules().length, 0);
  db.close();
});

test('queue arguments are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.queue(''), /Queue name/);
  const queue = db.queue('mail');
  assert.throws(() => queue.add('x', { maxAttempts: 0 }), /maxAttempts/);
  assert.throws(() => queue.add('x', { priority: 'high' }), /priority/);
  assert.throws(() => queue.add('x', { delay: -1 }), /delay/);
  assert.throws(() => queue.process('nope'), /handler/);
  assert.throws(() => queue.fail('missing', 'x'), /No job/);
  assert.throws(() => db.queue('mail', { lease: 10 }), /lease/);
  db.close();
});
