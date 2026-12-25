'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const Qeed = require('..');

const README = path.join(__dirname, '..', 'README.md');
const RUN = '```js';
const SKIP = '```js no-run';

function blocks() {
  const lines = fs.readFileSync(README, 'utf8').split('\n');
  const found = [];
  let open = null;
  lines.forEach((line, index) => {
    const fence = line.trim();
    if (open === null) {
      if (fence === RUN || fence === SKIP) open = { line: index + 1, run: fence === RUN, code: [] };
      return;
    }
    if (fence === '```') {
      found.push(open);
      open = null;
      return;
    }
    open.code.push(line);
  });
  return found;
}

test('every runnable snippet in the README runs, in the order it is written', async () => {
  const all = blocks();
  const runnable = all.filter((block) => block.run && !block.code.join('\n').trim().startsWith('import '));
  assert.ok(runnable.length >= 30, `only ${runnable.length} snippets are runnable`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-readme-'));
  const previous = process.cwd();
  const created = [];
  class TrackedQeed extends Qeed {
    constructor(...args) {
      super(...args);
      created.push(this);
    }
  }
  const failures = [];
  let current = null;
  const mark = (line) => {
    current = line;
  };
  const fail = (line, error) => {
    failures.push(`README.md:${line}: ${error && error.message ? error.message : error}`);
  };
  const body = runnable
    .map((block) => {
      const code = block.code.join('\n').replace(/^(const|let) /gm, 'var ');
      return [
        `__mark(${block.line});`,
        'try {',
        "if (typeof db === 'undefined' || db === null || !db.database || (db.database.db && db.database.db.open === false)) db = new __Qeed(':memory:');",
        code,
        `} catch (error) { __fail(${block.line}, error); }`
      ].join('\n');
    })
    .join('\n');
  try {
    process.chdir(dir);
    const realRequire = createRequire(README);
    const requireShim = (id) => (id === '@na3san/qeed' ? TrackedQeed : realRequire(id));
    const quiet = { log() {}, error() {}, warn() {}, info() {}, debug() {} };
    const run = new Function(
      '__Qeed',
      'require',
      'crypto',
      'process',
      'Buffer',
      'console',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'queueMicrotask',
      '__mark',
      '__fail',
      `return (async () => {\n${body}\n})();`
    );
    await run(
      TrackedQeed,
      requireShim,
      realRequire('node:crypto'),
      process,
      Buffer,
      quiet,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      queueMicrotask,
      mark,
      fail
    );
  } catch (error) {
    failures.push(`README.md:${current}: ${error && error.message ? error.message : error}`);
  } finally {
    process.chdir(previous);
    for (const handle of created) {
      try {
        handle.close();
      } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(failures, [], `README snippets failed:\n${failures.join('\n')}`);
});

test('the README explains the no-run marker and keeps most snippets runnable', () => {
  const all = blocks();
  const skipped = all.filter((block) => !block.run);
  assert.ok(all.length > 30, 'the README lost its snippets');
  assert.ok(skipped.length < all.length / 2, 'most snippets are marked not run');
  const text = fs.readFileSync(README, 'utf8');
  assert.ok(text.includes('no-run'), 'the README does not explain the no-run marker');
});
