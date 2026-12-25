'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { METHOD_OPTIONS, FORWARD_TARGETS, TARGET_SOURCES } = require('../src/core/options-table');
const { walkOptions } = require('./helpers/options-walk');

// One real call per method, taken from the README, the docs site or types/index.d.ts. Each
// entry takes the options object it is given and puts it in the method's options position,
// so the same entry proves the method accepts its declared keys and refuses a key it does
// not declare.
const CALLS = {
  acquireLock: (db, dir, o) => db.acquireLock('lock-a', o),
  adaptCache: (db, dir, o) => db.adaptCache(o),
  analyze: (db, dir, o) => db.analyze(o),
  at: (db, dir, o) => db.at(Date.now(), o),
  backup: (db, dir, o) => db.backup(path.join(dir, 'b.backup'), o),
  backupRotating: (db, dir, o) => db.backupRotating(path.join(dir, 'rotating'), o),
  branch: (db, dir, o) => db.branch('side', o),
  bulkLoad: (db, dir, o) => db.bulkLoad([['bulk', 1]], o),
  changes: (db, dir, o) => db.changes(o),
  clear: (db, dir, o) => db.clear(o),
  cluster: (db, dir, o) => db.cluster('node-a', o),
  collection: (db, dir, o) => db.collection('users', o),
  containerLimits: (db, dir, o) => Qeed.containerLimits(o),
  copy: (db, dir, o) => db.copy('k', `k-copy-${Date.now()}${Math.random()}`.replace('.', ''), o),
  count: (db, dir, o) => db.count(o),
  crdt: (db, dir, o) => db.crdt(o),
  dec: (db, dir, o) => db.dec('counter', 1, o),
  delete: (db, dir, o) => db.delete('k', o),
  deleteMany: (db, dir, o) => db.deleteMany(['k'], o),
  deletePrefix: (db, dir, o) => db.deletePrefix('gone', o),
  derive: (db, dir, o) => db.derive('doubled', ['k'], (values) => values[0] * 2, o),
  derived: (db, dir, o) => {
    if (!db.derivedKeys().includes('doubled')) db.derive('doubled', ['k'], (values) => values[0] * 2);
    return db.derived('doubled', o);
  },
  derivedKeys: (db, dir, o) => db.derivedKeys(o),
  dump: (db, dir, o) => db.dump(path.join(dir, 'dump.sql'), o),
  ensure: (db, dir, o) => db.ensure('ensured', 1, o),
  entries: (db, dir, o) => db.entries(o),
  expire: (db, dir, o) => db.expire('k', 60_000, o),
  expiring: (db, dir, o) => db.expiring(o),
  export: (db, dir, o) => db.export(path.join(dir, 'export.json'), o),
  exportCSV: (db, dir, o) => db.exportCSV(path.join(dir, 'rows.csv'), o),
  find: (db, dir, o) => db.find({ age: 1 }, o),
  flushMetrics: (db, dir, o) => db.flushMetrics(o),
  forEach: (db, dir, o) => db.forEach(() => {}, o),
  get: (db, dir, o) => db.get('k', o),
  getMeta: (db, dir, o) => db.getMeta('k', o),
  getRaw: (db, dir, o) => db.getRaw('k', o),
  growthProjection: (db, dir, o) => db.growthProjection(o),
  has: (db, dir, o) => db.has('k', o),
  history: (db, dir, o) => db.history('k', o),
  hotKeys: (db, dir, o) => db.hotKeys(o),
  htmlReport: (db, dir, o) => db.htmlReport(path.join(dir, 'report.html'), o),
  import: (db, dir, o) => {
    const file = path.join(dir, 'export-for-import.json');
    if (!fs.existsSync(file)) db.export(file);
    return db.import(file, o);
  },
  inc: (db, dir, o) => db.inc('counter', 1, o),
  inspect: (db, dir, o) => db.inspect('k', o),
  iterate: (db, dir, o) => db.iterate(o),
  keys: (db, dir, o) => db.keys(o),
  listen: (db, dir, o) => db.listen({ ...o, port: 0 }),
  liveQuery: (db, dir, o) => db.liveQuery(() => db.get('seeded'), () => {}, o),
  maintenanceDue: (db, dir, o) => db.maintenanceDue({ everyMs: 60_000, ...o }),
  memory: (db, dir, o) => db.memory('notes', o),
  merge: (db, dir, o) => db.merge('object', { b: 2 }, o),
  mergeBranch: (db, dir, o) => {
    if (!db.branches().some((branch) => (branch.name || branch) === 'side')) db.branch('side');
    return db.mergeBranch('side', o);
  },
  mget: (db, dir, o) => db.mget(['k'], o),
  move: (db, dir, o) => db.move('k', 'other', o),
  mset: (db, dir, o) => db.mset([['m1', 1]], o),
  page: (db, dir, o) => db.page(o),
  persist: (db, dir, o) => db.persist('k', o),
  prometheus: (db, dir, o) => db.prometheus(o),
  pull: (db, dir, o) => db.pull('list', 1, o),
  purgeLocks: (db, dir, o) => db.purgeLocks(o),
  push: (db, dir, o) => db.push('list', 1, o),
  query: (db, dir, o) => db.query(o),
  queue: (db, dir, o) => db.queue('jobs', o),
  random: (db, dir, o) => db.random(o),
  record: (db, dir, o) => db.record(o),
  referencedBy: (db, dir, o) => db.referencedBy('k', o),
  references: (db, dir, o) => db.references('k', o),
  refreshDerived: (db, dir, o) => {
    if (!db.derivedKeys().includes('doubled')) db.derive('doubled', ['k'], (values) => values[0] * 2);
    return db.refreshDerived('doubled', { compute: (values) => values[0] * 2, ...o });
  },
  related: (db, dir, o) => db.related('k', o),
  removeDerived: (db, dir, o) => db.removeDerived('doubled', o),
  rename: (db, dir, o) => db.rename('k', 'k-renamed', o),
  reopen: (db, dir, o) => {
    const copy = new Qeed(path.join(dir, 'reopen.sqlite'));
    try {
      return Qeed.reopen(copy, o);
    } finally {
      copy.close();
    }
  },
  repair: (db, dir, o) => db.repair(o),
  restoreTo: (db, dir, o) => Qeed.restoreTo(path.join(dir, 'restore-source.sqlite'), path.join(dir, 'restore-target.sqlite'), { dryRun: true, ...o }),
  revert: (db, dir, o) => db.revert('k', o),
  runMaintenance: (db, dir, o) => db.runMaintenance(o),
  sampleStats: (db, dir, o) => db.sampleStats(o),
  scope: (db, dir, o) => {
    const scoped = db.scope({ namespace: 'default', ...o });
    return { scoped: true };
  },
  search: (db, dir, o) => db.search('text', o),
  seed: (db, dir, o) => db.seed({ seeded: { a: 1 } }, o),
  set: (db, dir, o) => db.set('k', 1, o),
  setIf: (db, dir, o) => db.setIf('k', 1, 2, o),
  setMeta: (db, dir, o) => db.setMeta('k', { a: 1 }, o),
  setPath: (db, dir, o) => db.setPath('object', 'a.b', 1, o),
  setReferences: (db, dir, o) => db.setReferences('k', ['k-copy'], o),
  shape: (db, dir, o) => Qeed.shape({ id: 'number' }, o),
  sizeHistogram: (db, dir, o) => db.sizeHistogram(o),
  stat: (db, dir, o) => db.stat('k', o),
  stats: (db, dir, o) => db.stats(o),
  statsHistory: (db, dir, o) => db.statsHistory(o),
  storedMetrics: (db, dir, o) => db.storedMetrics(o),
  supportBundle: (db, dir, o) => db.supportBundle(path.join(dir, 'bundle.json'), o),
  swap: (db, dir, o) => db.swap('k', 'k-copy', o),
  tombstones: (db, dir, o) => db.tombstones(o),
  topPrefixes: (db, dir, o) => db.topPrefixes(o),
  touch: (db, dir, o) => db.touch('k', 60_000, o),
  unresolvedReferences: (db, dir, o) => db.unresolvedReferences(o),
  update: (db, dir, o) => db.update('object', { c: 3 }, o),
  vacuum: (db, dir, o) => db.vacuum(o),
  validate: (db, dir, o) => db.validate('k', 1, o),
  values: (db, dir, o) => db.values(o),
  vectors: (db, dir, o) => db.vectors(o),
  view: (db, dir, o) => db.view(`v-${Date.now()}${Math.random()}`.replace('.', ''), () => true, o),
  verify: (db, dir, o) => db.verify(o),
  warmCache: (db, dir, o) => db.warmCache(o),
  watch: (db, dir, o) => db.watch('k*', () => {}, o),
  watchShared: (db, dir, o) => db.watchShared('k*', () => {}, o),
  withLock: (db, dir, o) => db.withLock('lock-b', () => true, o)
};

const withDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-declared-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

function makeDb(dir) {
  return new Qeed(path.join(dir, 'app.sqlite'), { history: true, changeLog: true, fts: true });
}

function seedDb(db, dir) {
  db.set('k', 1);
  db.set('object', { a: 1 });
  db.set('list', [1]);
  db.set('counter', 1);
  db.set('k-copy', 1);
  const source = path.join(dir, 'restore-source.sqlite');
  const from = new Qeed(source);
  from.set('k', 'from-source');
  from.close();
  const target = path.join(dir, 'restore-target.sqlite');
  const to = new Qeed(target);
  to.set('k', 'from-target');
  to.close();
}

async function invoke(thunk) {
  const result = thunk();
  if (result && typeof result.then === 'function') return result;
  if (result && typeof result.next === 'function') return result.next();
  return result;
}

test('the table covers every method the walker finds, and the calls cover the table', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const walked = [...walkOptions(source).keys()].filter((name) => name !== 'constructor' && !name.startsWith('_'));
  assert.deepEqual(Object.keys(METHOD_OPTIONS).sort(), walked.sort());
  assert.deepEqual(Object.keys(CALLS).sort(), Object.keys(METHOD_OPTIONS).sort());
});

for (const name of Object.keys(METHOD_OPTIONS).sort()) {
  test(`${name} accepts its own call and refuses a key it does not declare`, async () => {
    await withDir(async (dir) => {
      const db = makeDb(dir);
      try {
        seedDb(db, dir);
        const call = CALLS[name];
        assert.ok(call, `${name} has no call in this test`);
        const accepted = call(db, dir, {});
        if (accepted && typeof accepted.next === 'function') await accepted.next();
        else if (accepted && typeof accepted.then === 'function') await accepted;
        else if (accepted && typeof accepted.close === 'function') await accepted.close();

        let thrown = null;
        try {
          await invoke(() => call(db, dir, { notARealOption: true }));
        } catch (error) {
          thrown = error;
        }
        assert.ok(thrown !== null, `${name} accepted a key it does not declare`);
        assert.equal(thrown.code, 'QEED_INVALID_VALUE', `${name} refused with the wrong code`);
        assert.ok(thrown.message.includes(name), `${name} did not name itself`);
        assert.ok(thrown.message.includes('notARealOption'), `${name} did not name the key`);
      } finally {
        db.close();
      }
    });
  });
}

test('every declared key is read by the method or by what it forwards to', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const walked = walkOptions(source);
  const drift = [];
  for (const [name, entry] of Object.entries(METHOD_OPTIONS)) {
    const declared = [...entry];
    const read = new Set(walked.get(name) || []);
    for (const target of FORWARD_TARGETS[name] || []) {
      if (target.startsWith('this.')) {
        const method = target.slice(5);
        if (METHOD_OPTIONS[method]) {
          for (const key of METHOD_OPTIONS[method]) read.add(key);
          continue;
        }
        if (walked.has(method)) {
          for (const key of walked.get(method)) read.add(key);
          continue;
        }
      }
      const source2 = TARGET_SOURCES[target];
      if (source2 === undefined) {
        drift.push(`${name}: forwards to ${target}, which has no declared source`);
        continue;
      }
      for (const key of keysReadInSource(source2)) read.add(key);
    }
    const extra = declared.filter((key) => !read.has(key));
    if (extra.length > 0) drift.push(`${name}: declares ${extra.join(', ')} which nothing reads`);
  }
  assert.deepEqual(drift, []);
});

function keysReadInSource(spec) {
  const text = fs.readFileSync(path.join(__dirname, '..', spec.file), 'utf8');
  const keys = new Set();
  if (spec.fn === 'OPTION_KEYS') {
    const match = /const OPTION_KEYS = new Set\(\[([\s\S]*?)\]/.exec(text);
    if (match) for (const key of match[1].matchAll(/'([^']+)'/g)) keys.add(key[1]);
    return [...keys];
  }
  let start;
  let end;
  if (spec.klass) {
    start = text.indexOf(`class ${spec.klass}`);
    end = text.length;
  } else if (spec.fn.startsWith('#')) {
    start = text.indexOf(`  ${spec.fn}(`);
    end = text.indexOf('\n  }', start);
  } else {
    start = text.search(new RegExp(`(?:function\\s+${spec.fn}\\(|\\n\\s+${spec.fn}\\([^)]*options)`));
    end = text.indexOf('\n}', start);
  }
  if (start < 0) return [];
  const body = text.slice(start, end < 0 ? text.length : end);
  for (const match of body.matchAll(/options\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) keys.add(match[1]);
  if (body.includes('#ns(options)')) keys.add('namespace');
  const destructured = /const \{([^}]*)\} = options/.exec(body);
  if (destructured) {
    for (const part of destructured[1].split(',')) {
      const key = part.split(':')[0].split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(key)) keys.add(key);
    }
  }
  return [...keys];
}


test('mset and mget are forwarding methods, and say why', () => {
  assert.deepEqual(FORWARD_TARGETS.mset, ['this.set']);
  assert.deepEqual(FORWARD_TARGETS.mget, ['this.#ns']);
  assert.ok(METHOD_OPTIONS.mset.has('chunkSize'));
  assert.ok(METHOD_OPTIONS.mset.has('ttl'), 'mset inherits the write options it passes to set');
});
