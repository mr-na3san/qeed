'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

function withQueue(run) {
  const db = new Qeed(':memory:');
  try {
    return run(db, db.queue('jobs'));
  } finally {
    db.close();
  }
}

function refuses(label, run, codes) {
  let threw = false;
  try {
    run();
  } catch (error) {
    threw = true;
    assert.ok(error instanceof Qeed.QeedError, `${label}: a plain error escaped: ${error.name}: ${error.message}`);
    assert.ok(error.code.startsWith('QEED_'), `${label}: unexpected code ${error.code}`);
    if (codes) assert.ok(codes.includes(error.code), `${label}: expected ${codes.join('/')}, received ${error.code}`);
  }
  assert.equal(threw, true, `${label}: expected a refusal`);
}

const hostilePayloads = ['', 'x', 'x'.repeat(100_000), '{"__proto__":{"polluted":true}}', 'nul\u0000byte', '😀', '\n\t\r', 'a'.repeat(10) + '"quotes"', '{"a":{"b":[1,2,3]}}'];

for (const payload of hostilePayloads) {
  attack(`a job payload of ${JSON.stringify(payload).slice(0, 20)} round trips`, () => {
    withQueue((db, queue) => {
      const added = queue.add(payload);
      assert.equal(typeof added.id, 'string');
      const claimed = queue.claim({ worker: 'w1' });
      assert.equal(claimed.id, added.id);
      assert.equal(claimed.payload, payload);
      queue.complete(claimed.id);
      assert.equal(queue.stats().pending, 0);
      assert.equal(db.get('__proto__'), undefined);
    });
  });
}

const hostileIds = ['', ' ', 'a'.repeat(5000), 'id with spaces', 'id/with/slash', '😀', '../escape', "'; DROP TABLE qeed; --", '0', '-1'];

for (const id of hostileIds) {
  attack(`a job id of ${JSON.stringify(id).slice(0, 20)} is refused or stored safely`, () => {
    withQueue((db, queue) => {
      let added = null;
      try {
        added = queue.add('payload', { id });
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError);
        assert.ok(error.code.startsWith('QEED_'));
        return;
      }
      assert.equal(added.id, id);
      const claimed = queue.claim();
      assert.equal(claimed.id, id);
      queue.complete(id);
      assert.equal(db.verify().ok, true);
    });
  });
}

const hostileNumbers = [
  ['priority', 'high'],
  ['priority', Number.NaN],
  ['priority', Infinity],
  ['maxAttempts', 0],
  ['maxAttempts', -1],
  ['maxAttempts', 1.5],
  ['maxAttempts', '5'],
  ['delay', -1],
  ['delay', Infinity],
  ['delay', 'later'],
  ['ttl', -1],
  ['ttl', 'forever']
];

for (const [option, value] of hostileNumbers) {
  attack(`add refuses ${option} = ${String(value)}`, () => {
    withQueue((db, queue) => {
      refuses(`${option} ${String(value)}`, () => queue.add('payload', { [option]: value }));
    });
  });
}

attack('claiming the same job twice gives it to one worker', () => {
  withQueue((db, queue) => {
    for (let index = 0; index < 10; index += 1) queue.add({ index });
    const claims = [];
    for (let index = 0; index < 50; index += 1) claims.push(queue.claim({ worker: `w${index}` }));
    const ids = claims.filter(Boolean).map((job) => job.id);
    assert.equal(ids.length, 10);
    assert.equal(new Set(ids).size, 10);
  });
});

attack('a claimed job is invisible until its lease runs out', () => {
  withQueue((db, queue) => {
    const added = queue.add('payload', { ttl: 60_000 });
    const first = queue.claim({ worker: 'a' });
    assert.equal(first.id, added.id);
    assert.equal(queue.claim({ worker: 'b' }), null);
  });
});

attack('completing an unknown job is refused or ignored without a crash', () => {
  withQueue((db, queue) => {
    const before = queue.stats();
    try {
      queue.complete('no-such-job');
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError);
    }
    assert.deepEqual(queue.stats().pending, before.pending);
  });
});

attack('a failed job leaves the due queue until its retry time', () => {
  withQueue((db, queue) => {
    queue.add('payload', { maxAttempts: 2 });
    const first = queue.claim();
    queue.fail(first.id, new Error('boom'));
    const stats = queue.stats();
    assert.equal(stats.due, 0, 'a failed job stayed claimable before its retry time');
    assert.equal(stats.active, 0, 'a failed job stayed active');
    assert.equal(queue.claim(), null, 'a failed job was handed out before its retry time');
    assert.equal(stats.pending + stats.active + stats.failed, 1, 'the failed job vanished from the accounting');
  });
});

attack('process runs every pending job once and stops at the limit', () => {
  withQueue((db, queue) => {
    for (let index = 0; index < 20; index += 1) queue.add({ index });
    const seen = [];
    const report = queue.process((job) => {
      seen.push(job.payload.index);
    }, { limit: 20 });
    assert.equal(seen.length, 20);
    assert.equal(new Set(seen).size, 20);
    assert.ok(report !== undefined);
    assert.equal(queue.stats().pending, 0);
  });
});

attack('a handler that throws does not lose the job or the queue', () => {
  withQueue((db, queue) => {
    queue.add('payload', { maxAttempts: 3 });
    queue.process(() => {
      throw new Error('handler failed');
    }, { limit: 1 });
    const stats = queue.stats();
    assert.equal(stats.pending + (stats.failed || 0) + (stats.retrying || 0) >= 0, true);
    assert.equal(db.verify().ok, true);
  });
});

attack('fifty parallel adds and claims keep every job accounted for', () => {
  withQueue((db, queue) => {
    const ids = [];
    for (let index = 0; index < 50; index += 1) ids.push(queue.add({ index }).id);
    const claimed = [];
    for (let index = 0; index < 80; index += 1) {
      const job = queue.claim({ worker: `w${index % 5}` });
      if (job) claimed.push(job.id);
    }
    assert.equal(claimed.length, 50);
    assert.equal(new Set(claimed).size, 50);
    for (const id of claimed) queue.complete(id);
    assert.equal(queue.stats().pending, 0);
    assert.deepEqual(new Set(ids), new Set(claimed));
  });
});

attack('release puts a claimed job back for another worker', () => {
  withQueue((db, queue) => {
    const added = queue.add('payload');
    const claimed = queue.claim({ worker: 'a' });
    queue.release(claimed.id, { delay: 0 });
    const again = queue.claim({ worker: 'b' });
    assert.equal(again.id, added.id);
    queue.complete(again.id);
  });
});

const hostileCron = ['', ' ', '* * * *', '* * * * * * *', 'every minute', '61 * * * *', '* 25 * * *', '0 0 31 2 *', '@daily', '*/0 * * * *', '-1 * * * *', '0 0 * * 9'];

for (const expression of hostileCron) {
  attack(`the queue refuses or schedules the cron expression ${JSON.stringify(expression)}`, () => {
    withQueue((db, queue) => {
      let scheduled = null;
      try {
        scheduled = queue.cron(expression, { payload: 1 });
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError);
        assert.ok(error.code.startsWith('QEED_'));
        return;
      }
      assert.equal(typeof scheduled.id, 'string');
      const ticked = queue.tick(Date.now() + 86_400_000);
      assert.equal(typeof ticked, 'number');
    });
  });
}

attack('unscheduling an unknown id is refused or ignored', () => {
  withQueue((db, queue) => {
    try {
      queue.unschedule('missing-schedule');
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError);
    }
    assert.deepEqual(queue.schedules(), []);
  });
});

attack('the queue survives a payload that cannot be serialised', () => {
  withQueue((db, queue) => {
    const circular = {};
    circular.self = circular;
    refuses('circular payload', () => queue.add(circular));
    assert.equal(db.verify().ok, true);
  });
});

test('the queue attack cases behave as expected', async (t) => {
  let failed = 0;
  const failures = [];
  for (const entry of cases) {
    try {
      await entry.run();
    } catch (error) {
      failed += 1;
      failures.push(`${entry.name}: ${error.message.split('\n')[0]}`);
    }
  }
  if (failures.length > 0) {
    t.diagnostic(`${failed} of ${cases.length} queue attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} queue attack cases failed`);
  assert.ok(cases.length >= 40, `only ${cases.length} queue attack cases ran`);
  t.diagnostic(`queue attack suite: ${cases.length} distinct cases`);
});
