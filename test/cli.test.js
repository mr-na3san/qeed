'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bin = path.resolve(__dirname, '..', 'bin', 'qeed.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cli-'));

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

test('set and get round trip a json value', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'user:1', '{"name":"Ada"}']);
  assert.deepEqual(JSON.parse(qeed(['get', file, 'user:1'])), { name: 'Ada' });
});

test('a plain string stays a string and --raw keeps json as text', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'plain', 'hello']);
  assert.equal(qeed(['get', file, 'plain']).trim(), 'hello');
  qeed(['set', file, 'raw', '{"a":1}', '--raw']);
  assert.equal(qeed(['get', file, 'raw']).trim(), '{"a":1}');
});

test('a value can come from stdin', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'piped', '-'], { input: '{"from":"stdin"}' });
  assert.deepEqual(JSON.parse(qeed(['get', file, 'piped', '--json'])), { from: 'stdin' });
});

test('a missing key exits with 3', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  const result = attempt(['get', file, 'nope']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /No value/);
});

test('keys, entries and stats answer', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'user:1', '1']);
  qeed(['set', file, 'user:2', '2']);
  qeed(['set', file, 'other', '3']);
  assert.deepEqual(JSON.parse(qeed(['keys', file, '--prefix', 'user:'])), ['user:1', 'user:2']);
  assert.equal(JSON.parse(qeed(['entries', file, '--json'])).length, 3);
  assert.equal(JSON.parse(qeed(['stats', file, '--json'])).keys, 3);
});

test('inc, dec and delete work from the command line', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  assert.equal(qeed(['inc', file, 'n']).trim(), '1');
  assert.equal(qeed(['inc', file, 'n', '--by', '4']).trim(), '5');
  assert.equal(qeed(['dec', file, 'n', '--by', '2']).trim(), '3');
  assert.deepEqual(JSON.parse(qeed(['delete', file, 'n', '--json'])), { deleted: true });
});

test('query filters and projects', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '{"age":20}']);
  qeed(['set', file, 'b', '{"age":40}']);
  assert.deepEqual(JSON.parse(qeed(['query', file, '--where', 'age>=30', '--pluck', 'key'])), ['b']);
});

test('search needs the index and finds text', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'note', '{"body":"fresh milk"}', '--fts']);
  assert.equal(JSON.parse(qeed(['search', file, 'milk', '--fts', '--json'])).length, 1);
  assert.equal(attempt(['search', file, 'milk']).status, 1);
});

test('history and revert work when history is on', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'k', '"one"', '--history']);
  qeed(['set', file, 'k', '"two"', '--history']);
  const versions = JSON.parse(qeed(['history', file, 'k', '--history', '--json']));
  assert.equal(versions.length, 1);
  assert.equal(versions[0].value, 'one');
  assert.deepEqual(JSON.parse(qeed(['revert', file, 'k', '--history', '--json'])), { reverted: true });
  assert.equal(qeed(['get', file, 'k']).trim(), 'one');
});

test('changes reads the change log', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1', '--change-log']);
  qeed(['set', file, 'b', '2', '--change-log']);
  assert.equal(JSON.parse(qeed(['changes', file, '--json'])).length, 2);
  assert.deepEqual(JSON.parse(qeed(['changes', file, '--since', '1', '--json'])).map((entry) => entry.key), ['b']);
});

test('backup, restore, export and import move data', () => {
  const dir = tmp();
  const file = path.join(dir, 'cli.sqlite');
  const copy = path.join(dir, 'copy.sqlite');
  const dump = path.join(dir, 'dump.ndjson');
  qeed(['set', file, 'a', '{"x":1}']);
  assert.equal(JSON.parse(qeed(['backup', file, copy, '--json'])).verified, true);
  qeed(['export', file, dump]);
  assert.equal(JSON.parse(qeed(['import', path.join(dir, 'second.sqlite'), dump, '--json'])).count, 1);
  qeed(['delete', file, 'a']);
  qeed(['restore', file, copy]);
  assert.deepEqual(JSON.parse(qeed(['get', file, 'a'])), { x: 1 });
});

test('verify reports a healthy file', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1']);
  const report = JSON.parse(qeed(['verify', file, '--json']));
  assert.equal(report.ok, true);
  assert.equal(report.schemaVersion, 3);
});

test('audit lists and checks the chain', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'a', '1', '--audit']);
  assert.equal(JSON.parse(qeed(['audit', file, '--audit', '--json'])).length, 1);
  assert.equal(JSON.parse(qeed(['audit', file, '--audit', '--check', '--json'])).ok, true);
});

test('errors are reported and exit non zero', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  assert.equal(attempt(['get', file, '']).status, 1);
  assert.equal(attempt(['explode', file]).status, 2);
  assert.equal(attempt(['get']).status, 2);
});

test('help and version print and exit cleanly', () => {
  assert.match(qeed(['--help']), /Usage/);
  assert.match(qeed(['--version']).trim(), /^\d+\.\d+\.\d+$/);
});

test('the namespace flag is respected', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  qeed(['set', file, 'k', '0']);
  qeed(['set', file, 'k', '1', '--namespace', 'one']);
  qeed(['set', file, 'k', '2', '--namespace', 'two']);
  assert.equal(qeed(['get', file, 'k', '--namespace', 'two']).trim(), '2');
  assert.equal(qeed(['get', file, 'k', '--namespace', 'one']).trim(), '1');
  assert.equal(qeed(['get', file, 'k']).trim(), '0');
});

test('an encrypted file needs the same key to be read', () => {
  const file = path.join(tmp(), 'cli.sqlite');
  const key = 'a'.repeat(64);
  qeed(['set', file, 'k', '{"secret":true}', '--key', key]);
  assert.deepEqual(JSON.parse(qeed(['get', file, 'k', '--key', key])), { secret: true });
  assert.equal(attempt(['get', file, 'k', '--key', 'b'.repeat(64)]).status, 1);
});
