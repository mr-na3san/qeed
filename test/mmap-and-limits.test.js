'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { containerLimits, deriveDefaults } = require('../src/core/database');

const withFile = (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-mmap-'));
  try {
    return fn(path.join(dir, 'app.sqlite'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('mmap is off by default and reports that plainly', () => {
  const db = new Qeed(':memory:');
  assert.deepEqual(db.mmap(), { requested: 0, actual: 0, active: false });
  db.close();
});

test('a requested mmap size is applied and reported back', () => {
  withFile((file) => {
    const db = new Qeed(file, { mmapSize: 64 * 1024 * 1024 });
    const result = db.mmap();
    assert.equal(result.requested, 64 * 1024 * 1024);
    assert.equal(result.active, true);
    assert.ok(result.actual > 0);
    db.set('a', 1);
    assert.equal(db.get('a'), 1);
    db.close();
  });
});

test('an unknown option is still refused, and mmapSize is a known one', () => {
  assert.throws(() => new Qeed(':memory:', { mmapBytes: 1 }), /Unknown option/);
  const db = new Qeed(':memory:', { mmapSize: 0 });
  assert.equal(db.mmap().active, false);
  db.close();
});

test('mmapSize takes a whole number of bytes and nothing else', () => {
  assert.throws(() => new Qeed(':memory:', { mmapSize: 1.5 }), /mmapSize/);
  assert.throws(() => new Qeed(':memory:', { mmapSize: -1 }), /mmapSize/);
  assert.throws(() => new Qeed(':memory:', { mmapSize: '64' }), /mmapSize/);
  const db = new Qeed(':memory:', { mmapSize: 0 });
  assert.deepEqual(db.mmap(), { requested: 0, actual: 0, active: false });
  db.close();
});

test('container limits are read from cgroup v2 when it is there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cg-'));
  try {
    fs.writeFileSync(path.join(dir, 'memory.max'), '536870912\n');
    fs.writeFileSync(path.join(dir, 'cpu.max'), '150000 100000\n');
    assert.deepEqual(containerLimits({ root: dir }), { source: 'cgroup2', memoryBytes: 536870912, cpus: 1.5 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('container limits fall back to cgroup v1 and then to none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cg1-'));
  try {
    fs.mkdirSync(path.join(dir, 'memory'));
    fs.mkdirSync(path.join(dir, 'cpu'));
    fs.writeFileSync(path.join(dir, 'memory/memory.limit_in_bytes'), '268435456\n');
    fs.writeFileSync(path.join(dir, 'cpu/cpu.cfs_quota_us'), '200000\n');
    fs.writeFileSync(path.join(dir, 'cpu/cpu.cfs_period_us'), '100000\n');
    assert.deepEqual(containerLimits({ root: dir }), { source: 'cgroup1', memoryBytes: 268435456, cpus: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cg0-'));
  try {
    assert.deepEqual(containerLimits({ root: empty }), { source: 'none', memoryBytes: null, cpus: null });
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('an unlimited cgroup is read as no limit rather than a number', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cgmax-'));
  try {
    fs.writeFileSync(path.join(dir, 'memory.max'), 'max\n');
    fs.writeFileSync(path.join(dir, 'cpu.max'), 'max 100000\n');
    assert.deepEqual(containerLimits({ root: dir }), { source: 'cgroup2', memoryBytes: null, cpus: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a memory limit turns into cache entries and a page cache size', () => {
  assert.deepEqual(deriveDefaults({ source: 'cgroup2', memoryBytes: 512 * 1024 * 1024, cpus: 1 }), { cacheEntries: 512, sqliteCacheSize: -500 });
  assert.deepEqual(deriveDefaults({ source: 'none', memoryBytes: null, cpus: null }), {});
  const tiny = deriveDefaults({ source: 'cgroup2', memoryBytes: 8 * 1024 * 1024, cpus: 1 });
  assert.equal(tiny.cacheEntries, 100);
  assert.equal(tiny.sqliteCacheSize, -500);
  const huge = deriveDefaults({ source: 'cgroup2', memoryBytes: 64 * 1024 * 1024 * 1024, cpus: 8 });
  assert.equal(huge.cacheEntries, 10_000);
  assert.equal(huge.sqliteCacheSize, -20_000);
});

test('a handle reports the limits it saw and keeps an explicit cache size', () => {
  const db = new Qeed(':memory:', { cacheEntries: 7 });
  assert.equal(db.options.cacheEntries, 7);
  assert.deepEqual(Object.keys(db.containerLimits()).sort(), ['cpus', 'memoryBytes', 'source']);
  assert.equal(Object.keys(db.options).includes('containerLimits'), false);
  db.close();
});
