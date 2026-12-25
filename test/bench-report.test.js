'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPORT = path.join(__dirname, '..', 'bench', 'report.mjs');

test('the report script writes a median of several runs with the machine it ran on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-report-'));
  try {
    const out = path.join(dir, 'report.json');
    const result = spawnSync(process.execPath, [REPORT, '--preset', 'smoke', '--repeats', '2', '--out', out], {
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, QEED_BENCH_KEYS: '100', QEED_BENCH_READS: '20' }
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.preset, 'smoke');
    assert.equal(report.repeats, 2);
    assert.equal(typeof report.machine.cpu, 'string');
    assert.ok(report.machine.cores >= 1);
    assert.equal(typeof report.machine.node, 'string');
    assert.ok(report.scenarios.length >= 5);
    for (const scenario of report.scenarios) {
      assert.equal(scenario.runs, 2);
      assert.ok(scenario.medianOpsPerSecond >= scenario.minOpsPerSecond);
      assert.ok(scenario.medianOpsPerSecond <= scenario.maxOpsPerSecond);
    }
    assert.match(result.stdout, /median of 2 runs/);
    assert.match(result.stdout, /Do not compare them with a different CPU/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the report script refuses a repeat count that is not a positive integer', () => {
  const result = spawnSync(process.execPath, [REPORT, '--repeats', '0'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /positive integer/);
});

test('the method document exists and states the rules the script enforces', () => {
  const method = fs.readFileSync(path.join(__dirname, '..', 'bench', 'method.md'), 'utf8');
  assert.match(method, /at least five repeats/i);
  assert.match(method, /median/i);
  assert.match(method, /never compare across machines/i);
  assert.match(method, /Why there are no numbers in this repository/i);
});
