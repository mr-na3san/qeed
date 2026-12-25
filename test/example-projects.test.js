'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PROJECTS = path.join(ROOT, 'examples', 'projects');

function projects() {
  if (!fs.existsSync(PROJECTS)) return [];
  return fs.readdirSync(PROJECTS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function copyProject(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qeed-project-${name}-`));
  fs.cpSync(path.join(PROJECTS, name), dir, { recursive: true });
  const scope = path.join(dir, 'node_modules', '@na3san');
  fs.mkdirSync(scope, { recursive: true });
  fs.symlinkSync(ROOT, path.join(scope, 'qeed'), 'dir');
  return dir;
}

test('the example projects are there and each has a manifest', () => {
  const names = projects();
  assert.ok(names.length >= 1, 'no example project');
  for (const name of names) {
    const manifest = JSON.parse(fs.readFileSync(path.join(PROJECTS, name, 'package.json'), 'utf8'));
    assert.equal(typeof manifest.scripts.test, 'string', `${name} has no test script`);
    assert.ok(fs.existsSync(path.join(PROJECTS, name, 'README.md')), `${name} has no README`);
    assert.ok(fs.existsSync(path.join(PROJECTS, name, 'test')), `${name} has no tests`);
  }
});

for (const name of projects()) {
  test(`the ${name} project passes its own tests when copied elsewhere`, () => {
    const dir = copyProject(name);
    try {
      const files = fs.readdirSync(path.join(dir, 'test')).filter((file) => file.endsWith('.test.js'));
      assert.ok(files.length > 0, `${name} has no test files`);
      for (const file of files) {
        const result = spawnSync(process.execPath, ['--test-reporter=spec', path.join('test', file)], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
        assert.equal(result.status, 0, `${name}/${file} failed:\n${result.stdout}\n${result.stderr}`);
        assert.match(`${result.stdout}${result.stderr}`, /pass [1-9]/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the notes-api project starts a server and answers a request', () => {
  const dir = copyProject('notes-api');
  try {
    const script = `
      const { openStore } = require('./src/store');
      const { createServer } = require('./src/server');
      const store = openStore(':memory:');
      const server = createServer(store);
      server.listen(0, '127.0.0.1', async () => {
        const base = 'http://127.0.0.1:' + server.address().port;
        const created = await fetch(base + '/notes', { method: 'POST', body: JSON.stringify({ text: 'from the test' }) });
        const listed = await (await fetch(base + '/notes')).json();
        server.close(() => {
          store.close();
          console.log(JSON.stringify({ status: created.status, texts: listed.map((note) => note.text) }));
        });
      });
    `;
    const result = spawnSync(process.execPath, ['-e', script], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    const printed = JSON.parse(result.stdout.trim());
    assert.equal(printed.status, 201);
    assert.deepEqual(printed.texts, ['from the test']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
