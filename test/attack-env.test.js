'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

function openWith(env, prefix) {
  const options = Qeed.optionsFromEnv(env, prefix);
  let db = null;
  try {
    db = new Qeed(':memory:', options);
    return { options, db };
  } catch (error) {
    return { options, error };
  }
}

function assertOutcome(label, env, prefix) {
  const result = openWith(env, prefix);
  if (result.error) {
    assert.ok(result.error instanceof Qeed.QeedError, `${label}: a plain error escaped: ${result.error.name}: ${result.error.message}`);
    assert.equal(typeof result.error.code, 'string');
    assert.ok(result.error.code.startsWith('QEED_'));
  } else {
    result.db.close();
  }
  return result;
}

const hostileStrings = ['', ' ', ' 1 ', 'null', 'undefined', 'NaN', 'Infinity', '-1', '0', '1', '1.5', '1e999', '0x10', 'true', 'false', 'yes', 'no', 'off', 'on', '__proto__', '../../etc/passwd', 'n'.repeat(5000), '😀', 'a\nb', '\u0000', '"; DROP TABLE qeed; --'];

const numericOptions = {
  BUSY_TIMEOUT: 'busyTimeout',
  CACHE_ENTRIES: 'cacheEntries'
};

for (const [name, field] of Object.entries(numericOptions)) {
  for (const value of hostileStrings) {
    attack(`optionsFromEnv maps QEED_${name}=${JSON.stringify(value).slice(0, 16)} to a number or a refusal`, () => {
      const result = assertOutcome(`QEED_${name}`, { [`QEED_${name}`]: value });
      assert.equal(result.options[field], Number(value));
      if (!Number.isFinite(Number(value)) || Number(value) < 0) {
        assert.ok(result.error, `QEED_${name}=${JSON.stringify(value)} was accepted as ${result.options[field]}`);
      }
    });
  }
}

const flagFields = { HISTORY: 'history', FTS: 'fts', AUDIT: 'audit', CHANGE_LOG: 'changeLog', READONLY: 'readonly' };
const flagNames = Object.keys(flagFields);
const flagValues = ['1', '0', 'true', 'false', 'TRUE', 'False', 'yes', 'no', 'off', 'on', '', ' ', '2', 'null', 'nope'];

for (const name of flagNames) {
  for (const value of flagValues) {
    attack(`optionsFromEnv reads QEED_${name}=${JSON.stringify(value)} as a flag`, () => {
      const result = assertOutcome(`QEED_${name}`, { [`QEED_${name}`]: value });
      const expected = !['0', 'false', 'no', 'off', ''].includes(String(value).toLowerCase());
      assert.equal(result.options[flagFields[name]], expected, `QEED_${name}=${JSON.stringify(value)} mapped to ${result.options[flagFields[name]]}`);
    });
  }
}

const textOptions = ['NAMESPACE', 'PRESET', 'JOURNAL_MODE', 'SYNCHRONOUS', 'COMPRESSION', 'ENCRYPTION_KEY'];

for (const name of textOptions) {
  for (const value of hostileStrings) {
    attack(`optionsFromEnv carries QEED_${name}=${JSON.stringify(value).slice(0, 16)} into the options`, () => {
      const result = assertOutcome(`QEED_${name}`, { [`QEED_${name}`]: value });
      const field = name.toLowerCase().replace(/_([a-z])/g, (unused, letter) => letter.toUpperCase());
      assert.equal(result.options[field], value);
    });
  }
}

const unknownKeys = ['QEED_UNKNOWN', 'QEED_', 'QEED', 'QEED_NAMESPACES', 'QEED_FTS_X', 'QEED_TTL', 'QEED_MAX_VALUE_SIZE', 'QEED_CACHE', 'QEED_READONLY_', 'QEED_ENCRYPTION'];

for (const name of unknownKeys) {
  attack(`optionsFromEnv ignores ${name}`, () => {
    const options = Qeed.optionsFromEnv({ [name]: 'x' });
    assert.deepEqual(options, {});
  });
}

attack('optionsFromEnv reads only the requested prefix', () => {
  const options = Qeed.optionsFromEnv({ APP_FTS: '1', QEED_FTS: '0', OTHER_NAMESPACE: 'nope' }, 'APP_');
  assert.equal(options.fts, true);
  assert.equal(options.namespace, undefined);
});

attack('optionsFromEnv on an empty environment returns nothing', () => {
  assert.deepEqual(Qeed.optionsFromEnv({}), {});
});

attack('optionsFromEnv does not mutate the environment it reads', () => {
  const env = { QEED_FTS: '1', QEED_NAMESPACE: 'n' };
  const before = JSON.stringify(env);
  Qeed.optionsFromEnv(env);
  assert.equal(JSON.stringify(env), before);
});

attack('optionsFromEnv refuses a prototype-polluting key name', () => {
  const env = JSON.parse('{"QEED___PROTO__":"x"}');
  const options = Qeed.optionsFromEnv(env);
  assert.equal(Object.prototype.hasOwnProperty.call(options, 'polluted'), false);
  assert.equal({}.polluted, undefined);
});

const hostileEnvironments = [
  { QEED_PRESET: 'fast', QEED_FTS: '1', QEED_HISTORY: '1' },
  { QEED_PRESET: 'nope' },
  { QEED_PRESET: '' },
  { QEED_JOURNAL_MODE: 'wal' },
  { QEED_JOURNAL_MODE: 'not-a-mode' },
  { QEED_JOURNAL_MODE: 'delete; DROP TABLE qeed' },
  { QEED_SYNCHRONOUS: 'full' },
  { QEED_SYNCHRONOUS: 'sometimes' },
  { QEED_COMPRESSION: 'auto' },
  { QEED_COMPRESSION: 'on' },
  { QEED_COMPRESSION: 'evil' },
  { QEED_ENCRYPTION_KEY: 'short' },
  { QEED_ENCRYPTION_KEY: 'x'.repeat(64) },
  { QEED_ENCRYPTION_KEY: '' },
  { QEED_NAMESPACE: '' },
  { QEED_NAMESPACE: 'n'.repeat(300) },
  { QEED_BUSY_TIMEOUT: '0' },
  { QEED_BUSY_TIMEOUT: '999999999' },
  { QEED_CACHE_ENTRIES: '0' },
  { QEED_CACHE_ENTRIES: '1' },
  { QEED_READONLY: '1' },
  { QEED_READONLY: '1', QEED_FTS: '1' },
  { QEED_FTS: '1', QEED_HISTORY: '1', QEED_AUDIT: '1', QEED_CHANGE_LOG: '1' },
  { QEED_PRESET: 'durable', QEED_COMPRESSION: 'auto', QEED_ENCRYPTION_KEY: 'k'.repeat(32) }
];

for (const env of hostileEnvironments) {
  attack(`an environment of ${JSON.stringify(env).slice(0, 60)} opens or refuses cleanly`, () => {
    assertOutcome(JSON.stringify(env), env);
  });
}

test('the environment attack cases behave as expected', async (t) => {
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
    t.diagnostic(`${failed} of ${cases.length} environment attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} environment attack cases failed`);
  assert.ok(cases.length >= 100, `only ${cases.length} environment attack cases ran`);
  t.diagnostic(`environment attack suite: ${cases.length} distinct cases`);
});
