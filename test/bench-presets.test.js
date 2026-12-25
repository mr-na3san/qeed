'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BENCH = path.join(__dirname, '..', 'bench', 'bench.js');

function run(args, env = {}) {
  return spawnSync(process.execPath, [BENCH, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env }
  });
}

test('the bench lists its presets', () => {
  const result = run(['--list']);
  assert.equal(result.status, 0, result.stderr);
  for (const name of ['smoke', 'read-heavy', 'write-heavy', 'mixed', 'scan']) {
    assert.match(result.stdout, new RegExp(`^${name}\\s`, 'm'));
  }
});

test('the smoke preset runs and reports each scenario as json', () => {
  const result = run(['--preset', 'smoke', '--json'], { QEED_BENCH_KEYS: '200', QEED_BENCH_READS: '50' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.preset, 'smoke');
  assert.equal(report.keys, 200);
  const names = report.results.map((entry) => entry.name);
  assert.ok(names.includes('set (one by one)'));
  assert.ok(names.includes('export NDJSON'));
  assert.ok(!names.includes('bulkLoad'), 'smoke ran a scenario it does not list');
  for (const entry of report.results) {
    assert.equal(typeof entry.opsPerSecond, 'number');
    assert.ok(entry.count >= 0);
  }
});

test('a preset only runs the scenarios it names', () => {
  const result = run(['--preset', 'write-heavy', '--json'], { QEED_BENCH_KEYS: '100', QEED_BENCH_READS: '10' });
  assert.equal(result.status, 0, result.stderr);
  const names = JSON.parse(result.stdout).results.map((entry) => entry.name);
  assert.deepEqual(names, ['set (one by one)', 'set (single transaction)', 'bulkLoad', 'export NDJSON']);
});

test('an unknown preset is refused with a usage exit code', () => {
  const result = run(['--preset', 'nonsense']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown preset/);
});
