'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const KEYS = Number(process.env.QEED_BENCH_KEYS || 100_000);
const RANDOM_READS = 20_000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-bench-'));
const file = path.join(dir, 'bench.sqlite');

function payload(i) {
  return {
    id: i,
    name: `user-${i}`,
    email: `user${i}@example.com`,
    age: 18 + (i % 60),
    active: i % 2 === 0,
    score: (i * 7919) % 1000,
    tags: ['bench', `group-${i % 10}`],
    profile: { city: 'Cairo', country: 'EG', visits: i % 25 }
  };
}

function rate(count, ms) {
  return Math.round(count / (ms / 1000));
}

function report(name, count, ms) {
  const line = `${name.padEnd(28)} ${String(count).padStart(8)} ops  ${String(ms.toFixed(1)).padStart(9)} ms  ${String(rate(count, ms)).padStart(10)} ops/s`;
  console.log(line);
  return { name, count, ms, opsPerSecond: rate(count, ms) };
}

function main() {
  const db = new Qeed(file, { cacheEntries: 10_000, maxValueSize: 4 * 1024 * 1024 });
  console.log(`qeed bench: ${KEYS.toLocaleString('en-US')} keys, node ${process.version}, sqlite ${db.database.db.prepare('select sqlite_version() v').get().v}`);
  console.log('');
  const results = [];

  let started = process.hrtime.bigint();
  for (let i = 0; i < KEYS; i += 1) db.set(`user:${i}`, payload(i));
  results.push(report('set (one by one)', KEYS, Number(process.hrtime.bigint() - started) / 1e6));

  db.clear();
  started = process.hrtime.bigint();
  db.transaction(() => {
    for (let i = 0; i < KEYS; i += 1) db.set(`user:${i}`, payload(i));
  });
  results.push(report('set (single transaction)', KEYS, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  for (let i = 0; i < KEYS; i += 1) db.get(`user:${i}`);
  results.push(report('get (sequential keys)', KEYS, Number(process.hrtime.bigint() - started) / 1e6));

  db.cache.clear();
  started = process.hrtime.bigint();
  for (let i = 0; i < RANDOM_READS; i += 1) db.get(`user:${(i * 2654435761) % KEYS}`);
  results.push(report('get (uncached, scattered)', RANDOM_READS, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  for (let i = 0; i < RANDOM_READS; i += 1) db.has(`user:${(i * 40503) % KEYS}`);
  results.push(report('has', RANDOM_READS, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const adults = db.query().where('age', 'gte', 60).limit(1000).get();
  results.push(report('query where + limit 1000', adults.length, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const counted = db.query().where('active', true).where('score', 'between', [100, 200]).count();
  results.push(report('query count (2 filters)', counted, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const sorted = db.query().sort('score', 'desc').limit(100).select('name', 'score').get();
  results.push(report('query sort + project', sorted.length, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const prefixed = db.query().prefix('user:99').count();
  results.push(report('query prefix count', prefixed, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const keys = db.keys();
  results.push(report('keys (full scan)', keys.length, Number(process.hrtime.bigint() - started) / 1e6));

  started = process.hrtime.bigint();
  const exported = db.export(path.join(dir, 'dump.ndjson'));
  results.push(report('export NDJSON', exported.count, Number(process.hrtime.bigint() - started) / 1e6));

  console.log('');
  console.log(`sample: ${sorted[0] ? JSON.stringify(sorted[0]) : 'none'}`);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return results;
}

main();
