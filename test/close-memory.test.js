'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CYCLES = `
const Qeed = require(process.argv[2]);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cycles-'));
const file = path.join(dir, 'cycle.sqlite');
const yieldToLoop = process.argv[3] === 'yield';
const rss = () => Math.round(process.memoryUsage().rss / 1024 / 1024);
async function cycle() {
  const db = new Qeed(file, { autoSweep: false });
  db.set('k', { n: 1 });
  db.get('k');
  db.close();
  if (yieldToLoop) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    global.gc();
    await new Promise((resolve) => setTimeout(resolve, 0));
    global.gc();
  }
}
(async () => {
  for (let i = 0; i < 20; i += 1) await cycle();
  const base = rss();
  const marks = [];
  for (let i = 0; i < 300; i += 1) {
    await cycle();
    if ((i + 1) % 100 === 0) marks.push(rss());
  }
  console.log(JSON.stringify({ base, marks, after: rss(), delta: rss() - base }));
  fs.rmSync(dir, { recursive: true, force: true });
})();
`;

function measure(yielding) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-measure-'));
  const runner = path.join(dir, 'cycles.js');
  fs.writeFileSync(runner, CYCLES);
  const result = spawnSync(process.execPath, ['--expose-gc', runner, path.join(__dirname, '..'), yielding ? 'yield' : 'busy'], {
    encoding: 'utf8',
    timeout: 120_000
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(result.status, 0, `the measuring process failed: ${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

test('open and close in a loop that yields does not grow the process', () => {
  const measured = measure(true);
  assert.ok(
    measured.delta <= 12,
    `RSS grew ${measured.delta}MB over 300 cycles (${measured.base}MB to ${measured.after}MB, marks ${measured.marks.join(', ')}): statements are freed only once the loop turns, so a yielding loop should stay flat`
  );
});

test('the same loop without yielding grows until the loop turns, which the README states', () => {
  const measured = measure(false);
  assert.ok(measured.delta >= 0, 'RSS cannot shrink by much in this loop');
  if (measured.delta > 12) {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    assert.ok(
      /freed by the garbage collector/.test(readme) && /grows until/.test(readme),
      'a loop that does not yield grows, so the README has to say so'
    );
  }
});
