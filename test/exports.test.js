'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the package exposes the main entry, the worker client and package.json', () => {
  assert.ok(pkg.exports['.']);
  assert.ok(pkg.exports['./worker'], 'a deep import path needs an exports entry');
  assert.equal(pkg.exports['./worker'].require, './src/worker/client.js');
  assert.ok(fs.existsSync(path.join(root, pkg.exports['./worker'].require)));
  assert.ok(pkg.exports['./package.json']);
});

test('the worker entry point loads and exports QeedWorker', () => {
  const { QeedWorker } = require(path.join(root, pkg.exports['./worker'].require));
  assert.equal(typeof QeedWorker, 'function');
});

test('the worker subpath resolves from a consumer that installed the package', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-consumer-'));
  fs.mkdirSync(path.join(dir, 'node_modules', '@na3san'), { recursive: true });
  fs.symlinkSync(root, path.join(dir, 'node_modules', '@na3san', 'qeed'), 'dir');
  const script = `
const { QeedWorker } = require('@na3san/qeed/worker');
const Qeed = require('@na3san/qeed');
process.stdout.write(typeof QeedWorker + ' ' + typeof Qeed);
`;
  const output = execFileSync(process.execPath, ['-e', script], { cwd: dir }).toString();
  assert.equal(output, 'function function');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the package exposes a bin entry that exists', () => {
  assert.equal(pkg.bin.qeed, 'bin/qeed.js');
  assert.ok(fs.existsSync(path.join(root, pkg.bin.qeed)));
  assert.ok(fs.readFileSync(path.join(root, pkg.bin.qeed), 'utf8').startsWith('#!/usr/bin/env node'));
});
