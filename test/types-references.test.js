const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const typesPath = path.join(__dirname, '..', 'types', 'index.d.ts');

const source = () => fs.readFileSync(typesPath, 'utf8');

const declaredMembers = () => {
  const text = source();
  const names = new Set();
  for (const match of text.matchAll(/^\s{0,4}(?:interface|class|type|function|const|enum)\s+([A-Za-z0-9_]+)/gm)) {
    names.add(match[1]);
  }
  for (const match of text.matchAll(/^\s{2,6}static\s+(?:readonly\s+)?([A-Za-z0-9_]+)/gm)) {
    names.add(match[1]);
  }
  return names;
};

const referencedMembers = () => {
  const names = new Set();
  for (const match of source().matchAll(/\bQeed\.([A-Za-z0-9_]+)/g)) {
    names.add(match[1]);
  }
  return names;
};

test('every Qeed member the declarations refer to is declared', () => {
  const declared = declaredMembers();
  const missing = [...referencedMembers()].filter((name) => !declared.has(name));
  assert.deepEqual(missing, []);
});

test('the declarations parse and define the namespace', () => {
  const text = source();
  assert.ok(text.includes('declare namespace Qeed'));
  assert.ok(text.trimEnd().endsWith('export = Qeed;'));
  assert.ok(declaredMembers().size > 100);
});

test('every public QueryBuilder method in the source is declared in the types', () => {
  const file = fs.readFileSync(path.join(__dirname, '..', 'src', 'query', 'builder.js'), 'utf8');
  const classStart = file.indexOf('class QueryBuilder {');
  const classEnd = file.indexOf('\n}', classStart);
  const body = file.slice(classStart, classEnd);
  const methods = new Set();
  for (const match of body.matchAll(/^  ([a-zA-Z][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\(/gm)) {
    methods.add(match[1]);
  }
  methods.delete('constructor');
  methods.delete('assertReadable');
  const declared = new Set();
  const start = source.length && sourceTypes().indexOf('class QueryBuilder');
  const text = sourceTypes();
  const from = text.indexOf('class QueryBuilder');
  const to = text.indexOf('\n  }', from);
  for (const match of text.slice(from, to).matchAll(/^    ([a-zA-Z][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\(/gm)) {
    declared.add(match[1]);
  }
  const missing = [...methods].filter((name) => !declared.has(name));
  assert.deepEqual(missing, []);
});

function sourceTypes() {
  return fs.readFileSync(typesPath, 'utf8');
}

test('chunkSize is declared where it works and not where it is silently ignored', () => {
  const text = source();
  const setOptions = text.slice(text.indexOf('interface SetOptions extends ReadOptions {'), text.indexOf('}', text.indexOf('interface SetOptions extends ReadOptions {')));
  assert.ok(!setOptions.includes('chunkSize'), 'SetOptions must not carry chunkSize, because set() ignores it');
  const msetOptions = text.slice(text.indexOf('interface MsetOptions extends SetOptions {'), text.indexOf('}', text.indexOf('interface MsetOptions extends SetOptions {')));
  assert.ok(msetOptions.includes('chunkSize'), 'MsetOptions must carry chunkSize');
  for (const match of text.matchAll(/^\s+mset\([^\n]*options\?: ([A-Za-z.]*MsetOptions)/gm)) {
    assert.ok(match[1].endsWith('MsetOptions'));
  }
  const msetLines = [...text.matchAll(/^\s+mset\([^\n]*$/gm)].map((match) => match[0]);
  assert.ok(msetLines.length >= 2, 'the mset declarations should be found');
  for (const line of msetLines) assert.match(line, /MsetOptions/, `mset must take MsetOptions: ${line.trim()}`);
});
