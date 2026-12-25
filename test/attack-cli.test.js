'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bin = path.resolve(__dirname, '..', 'bin', 'qeed.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-attack-cli-'));
let counter = 0;

function fresh() {
  counter += 1;
  return path.join(root, `db-${counter}.sqlite`);
}

function cli(args, options = {}) {
  return execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...options });
}

function attempt(args, options = {}) {
  try {
    return { status: 0, stdout: cli(args, options), stderr: '' };
  } catch (error) {
    return {
      status: error.status === undefined ? -1 : error.status,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || '')
    };
  }
}

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

function assertClean(label, result, options = {}) {
  assert.ok(!/^\s+at\s/m.test(result.stderr), `${label}: stderr carries a stack trace: ${result.stderr.slice(0, 200)}`);
  assert.ok(!/\bSQLITE_|SqliteError|better-sqlite3/.test(result.stderr), `${label}: stderr leaks the engine: ${result.stderr.slice(0, 200)}`);
  if (options.path !== false) assert.ok(!result.stderr.includes(root), `${label}: stderr leaks the temp path`);
}

const commands = ['get', 'set', 'delete', 'inc', 'dec', 'push', 'pull', 'keys', 'entries', 'stats', 'search', 'query', 'history', 'revert', 'changes', 'export', 'import', 'backup', 'restore', 'verify', 'repair', 'audit'];

const unknownCommands = ['', ' ', 'SET', 'Get', 'deleteall', 'dump', 'sql', 'exec', 'eval', 'require', 'node', 'sh', 'bash', ';', '|', '&&', '../bin/qeed.js', '--', '---', '-x', 'k'.repeat(200), '😀', 'ключ', 'get ', ' get', 'get\t', 'get\n', 'null', 'undefined', '0', '1', '__proto__', 'constructor'];

for (const [index, name] of unknownCommands.entries()) {
  attack(`the cli refuses the unknown command #${index} "${name.replace(/\s/g, '\\s').slice(0, 20)}"`, () => {
    const result = attempt([name, fresh()]);
    assert.equal(result.status, 2, `expected a usage exit, received ${result.status}`);
    assert.match(result.stderr, /Unknown command|Usage|option|argument/i);
    assertClean('unknown command', result, { path: false });
  });
}

for (const command of commands) {
  attack(`the cli refuses "${command}" without a database file`, () => {
    const result = attempt([command]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /needs a database file/);
    assertClean('missing file', result);
  });
}

const missingArguments = [
  ['set', /needs a value/],
  ['search', /needs a query/],
  ['export', /needs a destination/],
  ['import', /needs a source/],
  ['backup', /needs a destination/],
  ['restore', /needs a source/]
];

for (const [command, expectation] of missingArguments) {
  attack(`the cli refuses "${command}" without its argument`, () => {
    const file = fresh();
    const args = command === 'set' ? [command, file, 'k'] : [command, file];
    const result = attempt(args);
    assert.equal(result.status, 1, `expected an error exit, received ${result.status}`);
    assert.match(result.stderr, expectation);
    assertClean('missing argument', result);
  });
}

const nonNumbers = ['abc', 'NaN', 'Infinity', '1e999', '1,5', 'one', '0.0.0'];
const numberFlagCommands = {
  ttl: (file, value) => ['set', file, 'k', '2', '--ttl', value],
  by: (file, value) => ['inc', file, 'k', '--by', value],
  limit: (file, value) => ['keys', file, '--limit', value],
  since: (file, value) => ['changes', file, '--since', value],
  seq: (file, value) => ['revert', file, 'k', '--seq', value]
};

for (const [flag, build] of Object.entries(numberFlagCommands)) {
  for (const value of nonNumbers) {
    attack(`the cli refuses --${flag} ${JSON.stringify(value)}`, () => {
      const file = fresh();
      attempt(['set', file, 'k', '1', '--raw']);
      const result = attempt(build(file, value));
      assert.equal(result.status, 1, `--${flag} ${JSON.stringify(value)} was accepted or mis-exited: ${result.status}`);
      assert.match(result.stderr, /must be a number/);
      assertClean('bad number', result);
    });
  }
}

for (const flag of ['ttl', 'limit']) {
  attack(`the cli refuses a fractional --${flag}`, () => {
    const file = fresh();
    attempt(['set', file, 'k', '1', '--raw']);
    const result = attempt(numberFlagCommands[flag](file, '1.5'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /integer/);
    assertClean('fractional number', result);
  });
}

const refusedKeys = ['', 'a'.repeat(1025), 'a'.repeat(5000)];

for (const [index, key] of refusedKeys.entries()) {
  attack(`the cli refuses the key #${index} of length ${key.length}`, () => {
    const file = fresh();
    const result = attempt(['set', file, key, 'v', '--raw', '--json']);
    assert.equal(result.status, 1, `expected a refusal, received ${result.status}`);
    assert.equal(JSON.parse(result.stderr).error.code, 'QEED_INVALID_KEY');
    assertClean('refused key', result);
  });
}

attack('a key that looks like a flag is refused by the parser', () => {
  const result = attempt(['set', fresh(), '-1', 'v', '--raw']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown option|option/i);
  assertClean('flag-shaped key', result);
});

const hostileKeys = [' ', '😀', 'ключ', 'k\nline', 'k\ttab', 'k\r', '../etc/passwd', '/etc/passwd', '..', '.', '~', '$HOME', '%PATH%', 'key with spaces', "'; DROP TABLE qeed; --", '" OR 1=1 --', '`id`', '$(id)', '${x}', '{{7*7}}', '[]', '{}', 'null', 'undefined', 'true', '0', '1e3', 'k:with:colons', 'k/with/slash', 'k\\with\\backslash', 'k%percent', 'k*star', 'k?q', 'k[br]', 'k#hash', 'k@at', 'k+plus', 'k=eq', 'k&amp', 'k<lt>', 'k"quote', "k'apos", 'KEEP\u2028SEP', 'k\u00a0nbsp'];

for (const key of hostileKeys) {
  attack(`a hostile key survives set and get: ${JSON.stringify(key).slice(0, 24)}`, () => {
    const file = fresh();
    const stored = attempt(['set', file, key, 'v', '--raw', '--json']);
    assert.equal(stored.status, 0, `set refused a key it should accept: ${stored.stderr.slice(0, 160)}`);
    const record = JSON.parse(stored.stdout);
    assert.equal(record.key, key);
    assert.equal(record.created, true);
    const read = attempt(['get', file, key, '--raw', '--json']);
    assert.equal(read.status, 0, `get lost the key: ${read.stderr.slice(0, 160)}`);
    assert.equal(JSON.parse(read.stdout), 'v');
  });
}

const hostileValues = ['__proto__', 'constructor', '{"__proto__":{"polluted":true}}', '{"a":{"b":{"c":{"d":1}}}}', '['.repeat(200) + ']'.repeat(200), 'x'.repeat(100_000), 'NaN', 'Infinity', '1e400', '0x1f', '{"a":1} trailing', 'true false', 'line\nbreak', 'tab\there'];

for (const value of hostileValues) {
  attack(`a hostile value is stored as text or refused: ${JSON.stringify(value).slice(0, 20)}`, () => {
    const file = fresh();
    const result = attempt(['set', file, 'k', value, '--raw', '--json']);
    if (result.status === 0) {
      assert.equal(JSON.parse(result.stdout).key, 'k');
      const read = attempt(['get', file, 'k', '--raw', '--json']);
      assert.equal(read.status, 0);
      assert.equal(JSON.parse(read.stdout), value);
    } else {
      assert.equal(result.status, 1);
      assertClean('hostile value', result);
    }
  });
}

const badPaths = ['', '.', '..', '/', '/etc', '/dev/null', '/proc/self/mem', path.join(root, 'missing-dir', 'db.sqlite'), `${path.join(root, 'new\nline.sqlite')}`, `${path.join(root, 'quote".sqlite')}`, `${path.join(root, 'semi;colon.sqlite')}`];

for (const target of badPaths) {
  attack(`the cli survives the path ${JSON.stringify(target).slice(0, 30)}`, () => {
    const result = attempt(['keys', target, '--json']);
    if (result.status !== 0) {
      assert.equal(result.status, 1, `unexpected exit ${result.status} for ${JSON.stringify(target)}`);
      assertClean('bad path', result);
    }
  });
}

const jsonErrorCases = [
  ['get', (file) => ['get', file, 'missing', '--json']],
  ['set', (file) => ['set', file, 'k', '1', '--ttl', 'abc', '--json']],
  ['search', (file) => ['search', file, '--json']],
  ['query', (file) => ['query', file, '--where', 'broken', '--json']],
  ['export', (file) => ['export', file, '--json']],
  ['restore', (file) => ['restore', file, '--json']],
  ['inc', (file) => ['inc', file, 'k', '--by', 'nope', '--json']],
  ['revert', (file) => ['revert', file, 'k', '--seq', 'x', '--json']]
];

for (const [label, build] of jsonErrorCases) {
  attack(`--json reports "${label}" failures as a coded object`, () => {
    const file = fresh();
    const result = attempt(build(file));
    if (result.status === 3) return;
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stderr);
    assert.equal(typeof payload.error.code, 'string');
    assert.ok(payload.error.code.startsWith('QEED_'));
    assert.equal(typeof payload.error.message, 'string');
  });
}

for (const key of ['missing', 'missing with space', '😀', 'missing\nnewline']) {
  attack(`a missing key exits 3: ${JSON.stringify(key).slice(0, 20)}`, () => {
    const file = fresh();
    const result = attempt(['get', file, key]);
    assert.equal(result.status, 3, `expected the missing-key exit, received ${result.status}`);
    assert.match(result.stderr, /No value for key/);
  });
}

const aliases = [['del', 'delete'], ['rm', 'delete'], ['ls', 'keys'], ['cat', 'get']];

for (const [alias, original] of aliases) {
  attack(`the alias ${alias} behaves like ${original}`, () => {
    const aliasedFile = fresh();
    const directFile = fresh();
    attempt(['set', aliasedFile, 'k', 'v', '--raw']);
    attempt(['set', directFile, 'k', 'v', '--raw']);
    const aliased = attempt([alias, aliasedFile, 'k']);
    const direct = attempt([original, directFile, 'k']);
    assert.equal(aliased.status, direct.status, `alias exited ${aliased.status}, ${original} exited ${direct.status}`);
    assert.equal(aliased.stdout, direct.stdout);
    assert.equal(aliased.stderr, direct.stderr);
  });
}

attack('check reports the same health as verify', () => {
  const healthy = fresh();
  attempt(['set', healthy, 'k', 'v', '--raw']);
  const corrupt = fresh();
  fs.writeFileSync(corrupt, 'not a database'.repeat(50));
  assert.equal(attempt(['check', healthy]).status, attempt(['verify', healthy]).status);
  assert.equal(attempt(['check', corrupt]).status, attempt(['verify', corrupt]).status);
  assert.equal(attempt(['check', corrupt]).status, 1);
});

test('the cli attack cases behave as expected', async (t) => {
  let failed = 0;
  const failures = [];
  for (const entry of cases) {
    try {
      await entry.run();
    } catch (error) {
      failed += 1;
      failures.push(`${entry.name}: ${error.message.split('\n')[0]}`);
    }
  }
  if (failures.length > 0) {
    t.diagnostic(`${failed} of ${cases.length} cli attack cases failed`);
    for (const failure of failures.slice(0, 20)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} cli attack cases failed`);
  assert.ok(cases.length >= 150, `only ${cases.length} cli attack cases ran`);
  t.diagnostic(`cli attack suite: ${cases.length} distinct cases`);
});
