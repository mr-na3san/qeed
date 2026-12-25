'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const withDir = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit24-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('F14 allowPaths resolves symlinks before it decides', () => {
  withDir((dir) => {
    const allowed = path.join(dir, 'allowed');
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(allowed);
    fs.mkdirSync(outside);
    const db = new Qeed(path.join(allowed, 'db.sqlite'), { allowPaths: [allowed] });
    try {
      const link = path.join(allowed, 'escape');
      fs.symlinkSync(outside, link);
      assert.throws(() => db.supportBundle(path.join(link, 'leak.json')), /outside the directories/);
      assert.deepEqual(fs.readdirSync(outside), []);
      db.set('inside', 1);
      const ok = db.supportBundle(path.join(allowed, 'ok.json'));
      assert.ok(fs.existsSync(ok.file));
    } finally {
      db.close();
    }
  });
});

test('F17 queue.list refuses an unknown state', () => {
  const db = new Qeed(':memory:');
  try {
    const queue = db.queue('jobs');
    queue.add({ id: 1 });
    assert.throws(() => queue.list({ state: 'waitng' }), (error) => error.code === 'QEED_VALIDATION');
    assert.equal(queue.list({ state: 'pending' }).length, 1);
  } finally {
    db.close();
  }
});

test('F18 crdt exportTo wraps a file-system failure in QEED_WRITE', () => {
  withDir((dir) => {
    const db = new Qeed(path.join(dir, 'db.sqlite'));
    try {
      const doc = db.crdt({ replicaId: 'a' }).doc('notes');
      doc.set('a', 'b');
      const crdt = db.crdt({ replicaId: 'a' });
      assert.throws(() => crdt.exportTo(path.join(dir, 'missing', 'out.json')), (error) => error.code === 'QEED_WRITE');
      crdt.exportTo(path.join(dir, 'out.json'));
      assert.ok(fs.existsSync(path.join(dir, 'out.json')));
    } finally {
      db.close();
    }
  });
});

test('F19 purgeLocks refuses a negative window', () => {
  const db = new Qeed(':memory:');
  try {
    assert.throws(() => db.purgeLocks({ windowMs: -1 }), (error) => error.code === 'QEED_VALIDATION');
    assert.equal(db.purgeLocks({ windowMs: 0 }), 0);
  } finally {
    db.close();
  }
});

test('F20 the server refuses a limit outside 1 to 10000', async (t) => {
  const token = 'audit-024-token-value';
  const db = new Qeed(':memory:', { changeLog: true });
  const app = db.listen({ token });
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.ready();
  db.set('seed', 1);
  const auth = { authorization: `Bearer ${token}` };

  for (const value of ['0', '-5', '10001', '2.5', 'abc']) {
    const keys = await fetch(`${app.url}/v1/keys?limit=${value}`, { headers: auth });
    assert.equal(keys.status, 400, `keys limit ${value}`);
    const changes = await fetch(`${app.url}/v1/changes?since=0&limit=${value}`, { headers: auth });
    assert.equal(changes.status, 400, `changes limit ${value}`);
  }
  const ok = await fetch(`${app.url}/v1/keys?limit=1`, { headers: auth });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).keys.length, 1);
});

test('F22 the sharded store counts every shard', () => {
  withDir((dir) => {
    const store = Qeed.sharded([path.join(dir, 'a.sqlite'), path.join(dir, 'b.sqlite')]);
    try {
      assert.equal(store.count(), 0);
      for (let index = 0; index < 12; index += 1) store.set(`key-${index}`, index);
      assert.equal(store.count(), 12);
      assert.equal(store.count(), store.query().count());
      store.set('ns:one', 1);
      assert.equal(store.count({ prefix: 'ns:' }), 1);
    } finally {
      store.close();
    }
  });
});

test('F23 where refuses a value path and names the field to use', () => {
  const db = new Qeed(':memory:');
  try {
    db.set('a', { n: 1 });
    db.set('b', { n: 2 });
    assert.throws(
      () => db.query().where('value', 1),
      (error) => error.code === 'QEED_QUERY' && error.message.includes('value')
    );
    assert.throws(
      () => db.query().where('value.n', 1),
      (error) => error.code === 'QEED_QUERY' && error.message.includes("'n'")
    );
    assert.equal(db.query().where('n', 1).get().length, 1);
  } finally {
    db.close();
  }
});

test('F2 restore is refused while another process holds the file, and both survive', async () => {
  const { spawn } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit24-x-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const backup = path.join(dir, 'app.backup');
    const db = new Qeed(file);
    db.set('parent-before', 1);
    db.backup(backup);
    const script = `
      const Qeed = require(${JSON.stringify(path.resolve(__dirname, '..'))});
      const db = new Qeed(${JSON.stringify(file)});
      db.set('child-before', 1);
      process.stdout.write('ready');
      process.on('SIGTERM', () => { db.set('child-after', 1); db.close(); process.exit(0); });
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise((resolve, reject) => {
        child.stdout.on('data', (chunk) => {
          if (String(chunk).includes('ready')) resolve();
        });
        child.on('error', reject);
        setTimeout(() => reject(new Error('the second process never started')), 10_000);
      });
      assert.throws(() => db.restore(backup), (error) => error.code === 'QEED_RESTORE_IN_USE');
      assert.equal(db.get('parent-before'), 1);
      const survivor = new Qeed(file, { readonly: true });
      try {
        assert.equal(survivor.get('child-before'), 1);
      } finally {
        survivor.close();
      }
      child.kill('SIGTERM');
      await new Promise((resolve) => child.on('exit', resolve));
      const after = new Qeed(file, { readonly: true });
      try {
        assert.equal(after.get('child-before'), 1);
        assert.equal(after.get('child-after'), 1);
      } finally {
        after.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F2 restore alone succeeds, and succeeds after the holder was killed', async () => {
  const { spawn } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-audit24-y-'));
  try {
    const file = path.join(dir, 'app.sqlite');
    const backup = path.join(dir, 'app.backup');
    const db = new Qeed(file);
    db.set('a', 1);
    db.backup(backup);
    db.set('after-backup', 2);
    db.restore(backup);
    assert.equal(db.get('after-backup'), undefined);
    assert.equal(db.get('a'), 1);
    db.close();

    const script = `
      const Qeed = require(${JSON.stringify(path.resolve(__dirname, '..'))});
      const db = new Qeed(${JSON.stringify(file)});
      process.stdout.write('ready');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('ready')) resolve();
      });
      child.on('error', reject);
      setTimeout(() => reject(new Error('the second process never started')), 10_000);
    });
    child.kill('SIGKILL');
    await new Promise((resolve) => child.on('exit', resolve));
    const reopened = new Qeed(file);
    try {
      reopened.restore(backup);
      assert.equal(reopened.get('a'), 1);
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F2 a handle whose file was replaced refuses to write', () => {
  withDir((dir) => {
    const file = path.join(dir, 'app.sqlite');
    const db = new Qeed(file);
    try {
      db.set('a', 1);
      const other = path.join(dir, 'other.sqlite');
      const scratch = new Qeed(other);
      scratch.set('b', 2);
      scratch.close();
      const swap = path.join(dir, 'swap.sqlite');
      fs.copyFileSync(other, swap);
      fs.renameSync(swap, file);
      assert.throws(() => db.set('c', 3), (error) => error.code === 'QEED_FILE_REPLACED');
      assert.equal(db.get('a'), 1);
    } finally {
      db.close();
    }
  });
});

test('F6 every options argument accepts null', () => {
  withDir((dir) => {
    const db = new Qeed(path.join(dir, 'app.sqlite'), { history: true });
    try {
      db.set('k', 1);
      const csv = path.join(dir, 'out.csv');
      const calls = [
        ['ensure', () => db.ensure('k', 1, null)],
        ['statsHistory', () => db.statsHistory(null)],
        ['flushMetrics', () => db.flushMetrics(null)],
        ['derivedKeys', () => db.derivedKeys(null)],
        ['changes', () => db.changes(null)],
        ['revert', () => db.revert('k', null)],
        ['at', () => db.at(Date.now(), null)],
        ['exportCSV', () => db.exportCSV(csv, null)],
        ['prometheus', () => db.prometheus(null)],
        ['sampleStats', () => db.sampleStats(null)],
        ['growthProjection', () => db.growthProjection(null)],
        ['tombstones', () => db.tombstones(null)],
        ['sizeHistogram', () => db.sizeHistogram(null)],
        ['storedMetrics', () => db.storedMetrics(null)],
        ['maintenanceDue', () => db.maintenanceDue({ everyMs: 1000 })],
        ['bulkLoad', () => db.bulkLoad([['bulk', 1]], null)],
        ['branch', () => db.branch('side', null)],
        ['mergeBranch', () => db.mergeBranch('side', null)]
      ];
      for (const [name, call] of calls) {
        assert.doesNotThrow(call, `${name} rejects null options`);
      }
    } finally {
      db.close();
    }
  });
});
