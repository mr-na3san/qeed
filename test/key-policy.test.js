const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('../src/index');

const locked = () => new Qeed(':memory:', { allowKeys: ['user:*', 'config:theme'] });
const refused = (error) => error.code === 'QEED_WRITE' && error.details && error.details.reason === 'policy';

test('every write entry point refuses a key outside the allowlist', () => {
  const attempts = {
    set: (db) => db.set('other:1', 1),
    mset: (db) => db.mset({ 'other:1': 1 }),
    bulkLoad: (db) => db.bulkLoad([{ key: 'other:1', value: 1 }]),
    seed: (db) => db.seed({ notes: { 'other:1': 1 } }),
    setIf: (db) => db.setIf('other:1', Qeed.MISSING, 1),
    ensure: (db) => db.ensure('other:1', 1),
    merge: (db) => db.merge('other:1', { a: 1 }),
    inc: (db) => db.inc('other:1'),
    push: (db) => db.push('other:1', 1),
    update: (db) => { db.set('user:1', 1); db.update('user:1', 2); db.set('other:2', 1); db.update('other:2', 3); },
    rename: (db) => { db.set('user:1', 1); db.rename('user:1', 'other:1'); },
    copy: (db) => { db.set('user:1', 1); db.copy('user:1', 'other:1'); }
  };
  for (const [name, run] of Object.entries(attempts)) {
    const db = locked();
    assert.throws(() => run(db), refused, name);
    db.close();
  }
});

test('import refuses a row outside the allowlist and names the line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-policy-'));
  try {
    const file = path.join(dir, 'rows.ndjson');
    fs.writeFileSync(file, `${JSON.stringify({ namespace: 'default', key: 'other:1', type: 'json', value: 1 })}\n`);
    const db = locked();
    assert.throws(() => db.import(file), (error) => error.code === 'QEED_WRITE' && /line 1/.test(error.message));
    assert.equal(db.stats().keys, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an allowed key still writes, and reads and deletes are not policies', () => {
  const db = locked();
  db.set('user:1', { name: 'Ada' });
  db.set('config:theme', 'dark');
  assert.deepEqual(db.get('user:1'), { name: 'Ada' });
  db.set('user:2', 2);
  assert.equal(db.delete('user:2'), true);
  db.close();
});

test('a keyPolicy function decides per key and its message reaches the caller', () => {
  const seen = [];
  const db = new Qeed(':memory:', {
    keyPolicy: (key, context) => {
      seen.push([key, context.namespace]);
      return key.startsWith('tmp:') ? 'temporary keys are not allowed' : true;
    }
  });
  db.set('real', 1);
  assert.throws(() => db.set('tmp:x', 1), (error) => error.code === 'QEED_WRITE' && /temporary keys/.test(error.message));
  assert.deepEqual(seen, [['real', 'default'], ['tmp:x', 'default']]);
  db.close();
});

test('a policy that throws is not swallowed', () => {
  const db = new Qeed(':memory:', { keyPolicy: () => { throw new Error('policy bug'); } });
  assert.throws(() => db.set('a', 1), /policy bug/);
  db.close();
});

test('the allowlist and the policy both apply when both are set', () => {
  const db = new Qeed(':memory:', {
    allowKeys: ['user:*'],
    keyPolicy: (key) => (key === 'user:blocked' ? 'that one is reserved' : true)
  });
  db.set('user:1', 1);
  assert.throws(() => db.set('other:1', 1), refused);
  assert.throws(() => db.set('user:blocked', 1), /reserved/);
  db.close();
});

test('the options are validated', () => {
  assert.throws(() => new Qeed(':memory:', { allowKeys: [] }), /allowKeys/);
  assert.throws(() => new Qeed(':memory:', { allowKeys: [''] }), /allowKeys/);
  assert.throws(() => new Qeed(':memory:', { allowKeys: 'user:*' }), /allowKeys/);
  assert.throws(() => new Qeed(':memory:', { keyPolicy: 'nope' }), /keyPolicy/);
});

test('a refused bulkLoad writes nothing at all', () => {
  const db = locked();
  assert.throws(() => db.bulkLoad([{ key: 'user:1', value: 1 }, { key: 'other:1', value: 2 }]), refused);
  assert.equal(db.stats().keys, 0);
  db.close();
});
