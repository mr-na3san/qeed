'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bin = path.resolve(__dirname, '..', 'bin', 'qeed.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-maintain-'));

function qeed(args, options = {}) {
  return execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...options });
}

function attempt(args, options = {}) {
  try {
    return { status: 0, stdout: qeed(args, options), stderr: '' };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') };
  }
}

test('maintain runs the work and reports what it did', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  const report = JSON.parse(qeed(['maintain', file, '--json']));
  assert.equal(report.ran, true);
  assert.equal(report.task, 'optimize');
  assert.equal(report.count, 1);
  assert.equal(typeof report.at, 'number');
  assert.ok(Array.isArray(report.advice.recommendations));
  assert.ok(Array.isArray(report.after.recommendations));
});

test('--every holds the work back until the interval has passed', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  const first = JSON.parse(qeed(['maintain', file, '--every', '600000', '--json']));
  assert.equal(first.ran, true);
  const second = JSON.parse(qeed(['maintain', file, '--every', '600000', '--json']));
  assert.equal(second.ran, false);
  assert.equal(second.due, false);
  assert.equal(second.lastAt, first.at);
  assert.equal(second.count, 1);
});

test('a due interval runs it again and counts up', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  qeed(['maintain', file, '--json']);
  const again = JSON.parse(qeed(['maintain', file, '--every', '1', '--json']));
  assert.equal(again.ran, true);
  assert.equal(again.count, 2);
});

test('--vacuum runs the vacuum task instead of optimize', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  qeed(['delete', file, 'a']);
  const report = JSON.parse(qeed(['maintain', file, '--vacuum', '--json']));
  assert.equal(report.ran, true);
  assert.equal(report.task, 'vacuum');
});

test('a bad --every is a usage error and writes nothing', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  const bad = attempt(['maintain', file, '--every', 'soon', '--json']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /every must be a number/);
  const after = JSON.parse(qeed(['maintain', file, '--every', '600000', '--json']));
  assert.equal(after.count, 1);
});

test('a readonly file refuses the work and keeps the record', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  const refused = attempt(['maintain', file, '--readonly', '--json']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /readonly|read-only/i);
  const report = JSON.parse(qeed(['maintain', file, '--every', '600000', '--json']));
  assert.equal(report.count, 1);
});

test('maintain is listed in the usage text', () => {
  const usage = qeed(['--help']);
  assert.match(usage, /maintain <file> \[--every MS\]/);
});
