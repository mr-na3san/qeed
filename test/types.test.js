const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

const runtimeOptions = () => {
  const source = fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8');
  const start = source.indexOf('const OPTION_KEYS = new Set([');
  const end = source.indexOf(']);', start);
  return [...source.slice(start, end).matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]);
};

const declaredOptions = () => {
  const types = fs.readFileSync(path.join(root, 'types', 'index.d.ts'), 'utf8');
  const start = types.indexOf('interface QeedOptions {');
  const end = types.indexOf('\n  }', start);
  return [...types.slice(start, end).matchAll(/^\s{4}([A-Za-z0-9_]+)\??:/gm)].map((match) => match[1]);
};

test('every option the constructor accepts is declared in QeedOptions', () => {
  const declared = declaredOptions();
  const missing = runtimeOptions().filter((key) => !declared.includes(key));
  assert.deepEqual(missing, []);
});

test('QeedOptions declares no option the constructor rejects', () => {
  const runtime = runtimeOptions();
  const extra = declaredOptions().filter((key) => !runtime.includes(key));
  assert.deepEqual(extra, []);
});
