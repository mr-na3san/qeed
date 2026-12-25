'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const PRESETS = {
  smoke: { keys: 1_000, reads: 500, scenarios: ['set', 'setTransaction', 'getSequential', 'getScattered', 'query', 'count', 'export'], label: 'a quick run for CI' },
  'read-heavy': { keys: 50_000, reads: 100_000, scenarios: ['set', 'getSequential', 'getScattered', 'has', 'query', 'count', 'sort', 'prefix'], label: 'reads and queries over a warm database' },
  'write-heavy': { keys: 50_000, reads: 2_000, scenarios: ['set', 'setTransaction', 'bulkLoad', 'export'], label: 'sets, a transaction, a bulk load and an export' },
  mixed: { keys: 100_000, reads: 20_000, scenarios: ['set', 'setTransaction', 'getSequential', 'getScattered', 'has', 'query', 'count', 'sort', 'prefix', 'keys', 'export'], label: 'the default: every scenario once' },
  scan: { keys: 200_000, reads: 5_000, scenarios: ['set', 'keys', 'sort', 'prefix', 'count', 'getScattered'], label: 'full scans and sorts on a large namespace' }
};

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

if (args.includes('--list')) {
  for (const [name, preset] of Object.entries(PRESETS)) {
    console.log(`${name.padEnd(12)} ${String(preset.keys).padStart(7)} keys  ${String(preset.reads).padStart(7)} reads  ${preset.label}`);
  }
  process.exit(0);
}

const presetName = flag('preset') ?? process.env.QEED_BENCH_PRESET ?? 'mixed';
if (!Object.prototype.hasOwnProperty.call(PRESETS, presetName)) {
  console.error(`unknown preset "${presetName}"; use --list to see them`);
  process.exit(2);
}

const preset = PRESETS[presetName];
const asJson = args.includes('--json');
const KEYS = Number(process.env.QEED_BENCH_KEYS ?? flag('keys') ?? preset.keys);
const RANDOM_READS = Number(process.env.QEED_BENCH_READS ?? flag('reads') ?? preset.reads);
const enabled = (name) => preset.scenarios.includes(name);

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
  const seconds = Math.max(ms, 0.001) / 1000;
  return Math.round(count / seconds);
}

const results = [];
const time = (name, run) => {
  const started = process.hrtime.bigint();
  const measured = run();
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const entry = { name, count: measured, ms: Number(ms.toFixed(3)), opsPerSecond: rate(measured, ms) };
  results.push(entry);
  if (!asJson) {
    console.log(`${name.padEnd(28)} ${String(entry.count).padStart(8)} ops  ${String(entry.ms).padStart(10)} ms  ${String(entry.opsPerSecond).padStart(12)} ops/s`);
  }
  return entry;
};

function main() {
  const db = new Qeed(file, { cacheEntries: 10_000, maxValueSize: 4 * 1024 * 1024 });
  if (!asJson) {
    console.log(`qeed bench: ${presetName}, ${KEYS.toLocaleString('en-US')} keys, node ${process.version}, sqlite ${db.database.db.prepare('select sqlite_version() v').get().v}`);
    console.log('');
  }
  if (enabled('set')) {
    time('set (one by one)', () => {
      for (let i = 0; i < KEYS; i += 1) db.set(`user:${i}`, payload(i));
      return KEYS;
    });
  }
  if (enabled('setTransaction')) {
    db.clear();
    time('set (single transaction)', () => {
      db.transaction(() => {
        for (let i = 0; i < KEYS; i += 1) db.set(`user:${i}`, payload(i));
      });
      return KEYS;
    });
  }
  if (enabled('bulkLoad')) {
    db.clear();
    const rows = [];
    for (let i = 0; i < KEYS; i += 1) rows.push([`user:${i}`, payload(i)]);
    time('bulkLoad', () => {
      db.bulkLoad(rows);
      return KEYS;
    });
  }
  if (enabled('getSequential')) {
    time('get (sequential keys)', () => {
      for (let i = 0; i < KEYS; i += 1) db.get(`user:${i}`);
      return KEYS;
    });
  }
  if (enabled('getScattered')) {
    db.cache.clear();
    time('get (uncached, scattered)', () => {
      for (let i = 0; i < RANDOM_READS; i += 1) db.get(`user:${(i * 2654435761) % KEYS}`);
      return RANDOM_READS;
    });
  }
  if (enabled('has')) {
    time('has', () => {
      for (let i = 0; i < RANDOM_READS; i += 1) db.has(`user:${(i * 40503) % KEYS}`);
      return RANDOM_READS;
    });
  }
  if (enabled('query')) {
    time('query where + limit 1000', () => db.query().where('age', 'gte', 60).limit(1000).get().length);
  }
  if (enabled('count')) {
    time('query count (2 filters)', () => db.query().where('active', true).where('score', 'between', [100, 200]).count());
  }
  if (enabled('sort')) {
    time('query sort + project', () => db.query().sort('score', 'desc').limit(100).select('name', 'score').get());
  }
  if (enabled('prefix')) {
    time('query prefix count', () => db.query().prefix('user:99').count());
  }
  if (enabled('keys')) {
    time('keys (full scan)', () => db.keys().length);
  }
  if (enabled('export')) {
    time('export NDJSON', () => db.export(path.join(dir, 'dump.ndjson')).count);
  }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  if (asJson) {
    console.log(JSON.stringify({ preset: presetName, keys: KEYS, reads: RANDOM_READS, node: process.version, results }, null, 2));
  }
  return results;
}

main();
