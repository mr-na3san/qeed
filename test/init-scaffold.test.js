'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'bin', 'qeed.js');
const ROOT = path.join(__dirname, '..');

function init(dir, extra = []) {
  return spawnSync(process.execPath, [CLI, 'init', dir, ...extra], { encoding: 'utf8', timeout: 30_000 });
}

function link(dir) {
  const scope = path.join(dir, 'node_modules', '@na3san');
  fs.mkdirSync(scope, { recursive: true });
  fs.symlinkSync(ROOT, path.join(scope, 'qeed'), 'dir');
}

test('init writes a project that runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  const target = path.join(dir, 'my-app');
  try {
    const result = init(target);
    assert.equal(result.status, 0, result.stderr);
    for (const file of ['package.json', 'src/store.js', 'src/main.js', 'test/store.test.js', 'README.md', '.gitignore']) {
      assert.ok(fs.existsSync(path.join(target, file)), `${file} was not written`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
    assert.equal(manifest.name, 'my-app');
    assert.ok(manifest.dependencies['@na3san/qeed']);
    assert.equal(manifest.scripts.test, 'node --test test/*.test.js');
    link(target);
    const stored = spawnSync(process.execPath, ['src/main.js', 'set', 'greeting', 'hello'], { cwd: target, encoding: 'utf8' });
    assert.equal(stored.status, 0, stored.stderr);
    const read = spawnSync(process.execPath, ['src/main.js', 'get', 'greeting'], { cwd: target, encoding: 'utf8' });
    assert.equal(read.stdout.trim(), 'hello');
    const tests = spawnSync(process.execPath, ['--test-reporter=spec', 'test/store.test.js'], { cwd: target, encoding: 'utf8' });
    assert.equal(tests.status, 0, tests.stdout + tests.stderr);
    assert.match(`${tests.stdout}${tests.stderr}`, /pass 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init refuses a directory that is not empty unless it is forced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  try {
    const target = path.join(dir, 'busy');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), 'mine');
    const refused = init(target);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /not empty/);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'mine');
    const forced = init(target, ['--force']);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(fs.existsSync(path.join(target, 'package.json')));
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'mine');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init reports what it wrote as json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  try {
    const target = path.join(dir, 'reported');
    const result = init(target, ['--json']);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.name, 'reported');
    assert.ok(report.files.includes('package.json'));
    assert.equal(report.dir, target);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init names a directory it was not given', () => {
  const result = spawnSync(process.execPath, [CLI, 'init'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a directory name/);
});

test('the cli help lists init', () => {
  const result = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /init <directory>/);
});

test('init never overwrites a file that is already there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  try {
    const target = path.join(dir, 'existing');
    fs.mkdirSync(target);
    const manifest = JSON.stringify({ name: 'real-project', version: '3.1.4', dependencies: { express: '^4' } });
    fs.writeFileSync(path.join(target, 'package.json'), manifest);
    fs.writeFileSync(path.join(target, 'README.md'), '# mine\n');
    const result = init(target, ['--force']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(target, 'package.json'), 'utf8'), manifest);
    assert.equal(fs.readFileSync(path.join(target, 'README.md'), 'utf8'), '# mine\n');
    assert.ok(fs.existsSync(path.join(target, 'src', 'store.js')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init refuses a path that is a file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  try {
    const target = path.join(dir, 'a-file');
    fs.writeFileSync(target, 'not a directory');
    const result = init(target);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is a file, not a directory/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'not a directory');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init refuses to write through a symlinked subdirectory that points outside', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-init-'));
  try {
    const target = path.join(dir, 'linked');
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(target);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(target, 'src'), 'dir');
    const result = init(target, ['--force']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /points outside the project directory/);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
