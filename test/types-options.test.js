'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { METHOD_OPTIONS } = require('../src/core/options-table');

const TYPES = fs.readFileSync(path.join(__dirname, '..', 'types', 'index.d.ts'), 'utf8');

// Reads the option keys a declared type promises: an inline object literal, or an interface
// and whatever it extends. This is the types half of the same contract the source walker
// enforces, so a type cannot advertise a key the table refuses.
function interfaceKeys(source = TYPES) {
  const map = new Map();
  const pattern = /interface ([A-Za-z_$][\w$]*)(?: extends ([A-Za-z_$.]+))? \{([\s\S]*?)\n  \}/g;
  for (const match of source.matchAll(pattern)) {
    const keys = new Set();
    for (const line of match[3].split('\n')) {
      const prop = /^\s{4}([A-Za-z_$][\w$]*)\??\s*:/.exec(line);
      if (prop) keys.add(prop[1]);
    }
    map.set(match[1], { keys, extends: match[2] ? match[2].split('.').pop() : null });
  }
  return map;
}

const INTERFACES = interfaceKeys();

// Two named option types describe a different surface that shares a method name with the
// instance one: the sharded query accepts limit and offset, and the audit log's verify
// accepts a row range. They are checked against their own implementation, not this table.
const OTHER_SURFACES = new Set(['ShardedQueryOptions', 'AuditVerifyOptions']);

function expand(typeName, seen = new Set()) {
  const name = typeName.split('.').pop();
  const entry = INTERFACES.get(name);
  if (entry === undefined || seen.has(name)) return [];
  seen.add(name);
  const keys = new Set(entry.keys);
  if (entry.extends) for (const key of expand(entry.extends, seen)) keys.add(key);
  return [...keys];
}

function literalKeys(text) {
  const keys = [];
  for (const match of text.matchAll(/([A-Za-z_$][\w$]*)\??\s*:/g)) keys.push(match[1]);
  return keys;
}

function declarations(source) {
  const found = [];
  const start = /\n(\s{2,4})(?:static )?([A-Za-z_$][\w$]*)(?:<[^(\n]*>)?\(/g;
  for (const match of source.matchAll(start)) {
    const name = match[2];
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let index = open; index < source.length; index += 1) {
      const char = source[index];
      if (char === '(') depth += 1;
      else if (char === ')') {
        depth -= 1;
        if (depth === 0) {
          close = index;
          break;
        }
      }
    }
    if (close < 0) continue;
    const after = source.slice(close + 1, close + 4);
    if (!after.startsWith(':')) continue;
    found.push({ name, params: source.slice(open + 1, close) });
  }
  return found;
}

function declaredOptions(source = TYPES) {
  const found = [];
  for (const { name, params } of declarations(source)) {
    const optionsParam = /\boptions\??\s*:\s*(.+)$/.exec(params);
    if (!optionsParam) continue;
    let type = optionsParam[1].trim();
    let keys;
    if (type.startsWith('{')) {
      const close = type.lastIndexOf('}');
      keys = literalKeys(type.slice(1, close));
    } else if (/^[A-Za-z_$][\w$.]*$/.test(type)) {
      keys = expand(type);
    } else {
      const inner = /\{([\s\S]*)\}/.exec(type);
      keys = inner ? [...literalKeys(inner[1]), ...expand(type.split('&')[0].trim())] : [];
    }
    found.push({ name, keys: [...new Set(keys)], typeName: type.split('&')[0].trim().split('.').pop() });
  }
  return found;
}


test('no type advertises an option key the table refuses', () => {
  const problems = [];
  for (const { name, keys, typeName } of declaredOptions()) {
    const table = METHOD_OPTIONS[name];
    if (table === undefined || OTHER_SURFACES.has(typeName)) continue;
    for (const key of keys) {
      if (!table.has(key)) problems.push(`${name}: the type advertises "${key}" and the table refuses it`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the nine methods the audit named now agree with the table', () => {
  const expected = {
    count: ['match', 'namespace', 'prefix'],
    acquireLock: ['owner', 'ttl'],
    copy: ['namespace', 'overwrite', 'to'],
    move: ['namespace', 'overwrite', 'to'],
    rename: ['namespace', 'overwrite', 'to'],
    inc: ['compress', 'max', 'maxValueSize', 'min', 'namespace', 'ttl'],
    setIf: ['compress', 'maxValueSize', 'meta', 'namespace', 'ttl'],
    iterate: ['batchSize', 'limit', 'namespace', 'prefix', 'reverse']
  };
  for (const [name, keys] of Object.entries(expected)) {
    assert.deepEqual([...METHOD_OPTIONS[name]].sort(), keys.sort(), `${name} in the table`);
  }
});

test('the parser sees a signature whose parameter list holds a function type', () => {
  const parsed = declaredOptions();
  for (const name of ['derive', 'liveQuery', 'pull', 'setIf', 'updateAll', 'watch', 'watchShared', 'withLock']) {
    assert.ok(parsed.some((entry) => entry.name === name), `the parser missed ${name}, whose parameters include a function type before options`);
  }
});

test('a type that advertises a refused key fails this check', () => {
  const before = declaredOptions().length;
  assert.ok(before > 20, `expected the types to declare many methods, found ${before}`);
  const target = '    get(key: string, options?: Qeed.ReadOptions): unknown;';
  assert.ok(TYPES.includes(target), 'the get declaration moved, so this proof needs updating');
  const mutation = TYPES.replace(target, '    get(key: string, options?: Qeed.ReadOptions & { notARealOption?: boolean }): unknown;');
  assert.notEqual(mutation, TYPES, 'the mutation did not apply, so this proof is empty');
  const mutated = declaredOptions(mutation);
  const advertised = mutated.find((entry) => entry.name === 'get' && entry.keys.includes('notARealOption'));
  assert.ok(advertised, 'the mutated type must advertise the key');
  const problems = [];
  for (const { name, keys, typeName } of mutated) {
    const table = METHOD_OPTIONS[name];
    if (table === undefined || OTHER_SURFACES.has(typeName)) continue;
    for (const key of keys) if (!table.has(key)) problems.push(`${name}:${key}`);
  }
  assert.ok(problems.includes('get:notARealOption'), 'the check must report the advertised key');

  const setIfLine = /\n(\s{2})setIf\(key: string, expected: unknown[^\n]*\): boolean;/;
  const found = setIfLine.exec(TYPES);
  assert.ok(found, 'the setIf declaration moved, so this proof needs updating');
  const mutatedSetIf = TYPES.replace(found[0], found[0].replace('options?: {', 'options?: { notARealOption?: boolean; '));
  assert.notEqual(mutatedSetIf, TYPES);
  const problemsAfter = [];
  for (const { name, keys, typeName } of declaredOptions(mutatedSetIf)) {
    const table = METHOD_OPTIONS[name];
    if (table === undefined || OTHER_SURFACES.has(typeName)) continue;
    for (const key of keys) if (!table.has(key)) problemsAfter.push(`${name}:${key}`);
  }
  assert.ok(
    problemsAfter.includes('setIf:notARealOption'),
    'a mutation on a function-typed signature must be reported; before the parser balanced parentheses it was invisible'
  );
});
