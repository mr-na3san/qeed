'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-io-'));

const WRITER = `
const Qeed = require(process.argv[2]);
const file = process.argv[3];
const db = new Qeed(file, { autoSweep: false });
const payload = 'x'.repeat(32 * 1024);
let failed = null;
let writes = 0;
try {
  for (let i = 0; i < 200; i += 1) { db.set('k' + i, payload); writes += 1; }
} catch (error) {
  failed = error;
}
const phantom = db.has('k' + writes);
let deleteFailure = null;
try { db.delete('k0'); } catch (error) { deleteFailure = error; }
let incFailure = null;
try { db.inc('counter', 1); } catch (error) { incFailure = error; }
console.log(JSON.stringify({
  writes,
  code: failed && failed.code,
  name: failed && failed.constructor && failed.constructor.name,
  isQeedError: failed ? failed instanceof Qeed.QeedError : null,
  phantom,
  deleteCode: deleteFailure && deleteFailure.code,
  deleteIsQeed: deleteFailure ? deleteFailure instanceof Qeed.QeedError : null,
  incCode: incFailure && incFailure.code,
  incIsQeed: incFailure ? incFailure instanceof Qeed.QeedError : null
}));
try { db.close(); } catch (error) { console.log(JSON.stringify({ closeCode: error.code })); }
`;

function runUnderCeiling(script, args, ceilingBlocks) {
  const runner = path.join(tmp(), 'runner.js');
  fs.writeFileSync(runner, script);
  const result = spawnSync('bash', ['-c', `ulimit -f ${ceilingBlocks}; exec "${process.execPath}" "${runner}" "${args[0]}" "${args[1]}"`], {
    encoding: 'utf8',
    timeout: 60_000
  });
  return result;
}

test('a write that hits the file ceiling raises QEED_IO, not a driver error', (t) => {
  const probe = spawnSync('bash', ['-c', 'ulimit -f 240; exit 0'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('this shell cannot set a file-size ceiling');
    return;
  }
  const dir = tmp();
  const file = path.join(dir, 'ceiling.sqlite');
  const result = runUnderCeiling(WRITER, [path.join(__dirname, '..'), file], 240);
  assert.equal(result.status, 0, `the writer crashed: ${result.stderr}`);
  const lines = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const report = lines[0];
  assert.ok(report.writes > 0, 'the writer stored something before the ceiling');
  assert.equal(report.code, 'QEED_IO', `expected QEED_IO, got ${report.code}`);
  assert.equal(report.isQeedError, true, 'the failure is a QeedError');
  assert.equal(report.phantom, false, 'the failed write left no key behind');
  assert.equal(report.deleteCode, 'QEED_IO', 'delete reports the same code');
  assert.equal(report.deleteIsQeed, true, 'delete raises a QeedError');
  if (report.incCode !== null) {
    assert.equal(report.incCode, 'QEED_IO', 'a refused inc reports the same code');
    assert.equal(report.incIsQeed, true, 'a refused inc raises a QeedError');
  }

  const db = new Qeed(file, { autoSweep: false });
  assert.equal(db.has('k0'), true, 'the file still opens and holds the writes that landed');
  db.set('after', 1);
  assert.equal(db.get('after'), 1, 'the handle works once the ceiling is gone');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
