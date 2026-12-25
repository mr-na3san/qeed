const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

test('the README prints the version package.json declares', () => {
  const printed = [...readme.matchAll(/\/\/ \{ ok: true, version: '([\d.]+)'/g)].map((match) => match[1]);
  assert.ok(printed.length > 0, 'the README must show a Qeed.version output');
  for (const value of printed) assert.equal(value, version);
});

test('the README prints the version package.json declares in the openRecord example', () => {
  const printed = [...readme.matchAll(/lastOpenedBy: \{ pid: \d+, version: '([\d.]+)'/g)].map((match) => match[1]);
  for (const value of printed) assert.equal(value, version);
});

test('the README says which version is not deprecated', () => {
  const stated = [...readme.matchAll(/Nothing in Qeed itself is deprecated in ([\d.]+)/g)].map((match) => match[1]);
  assert.equal(stated.length, 1);
  assert.equal(stated[0], version);
});

test('no README sentence describes a release other than the current one as current', () => {
  const stale = [...readme.matchAll(/(?:for this release|this release is|current release is) ([\d.]+)/g)].map((match) => match[1]);
  for (const value of stale) assert.equal(value, version);
});

test('the lock file agrees with package.json', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
});

test('the top changelog section is the version package.json declares', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  const first = changelog.match(/^## (\S+)$/m);
  assert.ok(first, 'CHANGELOG.md has no version heading');
  assert.equal(first[1], pkg.version);
});
