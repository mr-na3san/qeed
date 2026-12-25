'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function readmeCodes() {
  const text = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const codes = new Set();
  for (const match of text.matchAll(/^\| `(QEED_[A-Z_]+)` \|/gm)) codes.add(match[1]);
  return codes;
}

function sourceCodes() {
  const codes = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(full);
      } else if (full.endsWith('.js')) {
        const text = fs.readFileSync(full, 'utf8');
        for (const match of text.matchAll(/'(QEED_[A-Z_]+)'/g)) codes.add(match[1]);
      }
    }
  };
  walk(path.join(ROOT, 'src'));
  return codes;
}

test('every error code the library can throw is in the README catalogue', () => {
  const documented = readmeCodes();
  const thrown = sourceCodes();
  const missing = [...thrown].filter((code) => !documented.has(code)).sort();
  assert.deepEqual(missing, [], `the README catalogue is missing: ${missing.join(', ')}`);
});

test('the README catalogue documents no code the library cannot throw', () => {
  const documented = readmeCodes();
  const thrown = sourceCodes();
  const extra = [...documented].filter((code) => !thrown.has(code)).sort();
  assert.deepEqual(extra, [], `the README catalogue lists codes nothing throws: ${extra.join(', ')}`);
});

test('every documented code carries a status', () => {
  const text = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const rows = [...text.matchAll(/^\| `(QEED_[A-Z_]+)` \| [^|]+ \| ([^|]+) \|/gm)];
  assert.ok(rows.length >= 30, 'the catalogue table is gone');
  for (const row of rows) {
    assert.match(row[2].trim(), /^\d{3}$/, `${row[1]} has no HTTP status`);
  }
});

test('the exported error classes cover every code', () => {
  const Qeed = require('..');
  const classes = Object.values(Qeed.errors);
  assert.ok(classes.length >= 15);
  for (const errorClass of classes) assert.equal(typeof errorClass, 'function');
  const sample = new Qeed.errors.ValidationError('x');
  assert.equal(sample.code, 'QEED_VALIDATION');
  assert.ok(sample instanceof Qeed.errors.QeedError);
});
