'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-report-'));

test('a support bundle is one JSON file with the sections a support request needs', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    db.set('a', 1);
    const written = db.supportBundle(path.join(dir, 'bundle.json'));
    const parsed = JSON.parse(fs.readFileSync(written.file, 'utf8'));
    assert.equal(parsed.qeed, Qeed.version);
    assert.equal(parsed.file.schemaVersion, 3);
    assert.equal(parsed.stats.keys, 1);
    assert.ok(parsed.runtime.node.startsWith('v'));
    assert.ok(Array.isArray(parsed.slowOps));
    assert.equal(typeof parsed.health.ok, 'boolean');
    assert.equal(written.bytes, fs.statSync(written.file).size);
    assert.deepEqual(written.sections, Object.keys(parsed));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the bundle carries no key names, no values and no absolute path by default', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    db.set('secret-name', 'secret-value');
    const written = db.supportBundle(path.join(dir, 'bundle.json'));
    const text = fs.readFileSync(written.file, 'utf8');
    assert.ok(!text.includes('secret-name'));
    assert.ok(!text.includes('secret-value'));
    assert.ok(!text.includes(dir));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('paths: true keeps the full path when a support request needs it', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    const written = db.supportBundle(path.join(dir, 'bundle.json'), { paths: true });
    assert.ok(fs.readFileSync(written.file, 'utf8').includes(dir));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an encryption key and a hook are recorded as set or function, never as themselves', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'), {
      encryptionKey: Buffer.alloc(32, 7),
      onQuery: () => {},
      keyPolicy: () => true
    });
    const written = db.supportBundle(path.join(dir, 'bundle.json'));
    const parsed = JSON.parse(fs.readFileSync(written.file, 'utf8'));
    assert.equal(parsed.options.encryptionKey, '<set>');
    assert.equal(parsed.options.onQuery, '<function>');
    assert.equal(parsed.options.keyPolicy, '<function>');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an html report is one file with no external references and no script', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    db.set('a', 1, { namespace: 'one' });
    const written = db.htmlReport(path.join(dir, 'report.html'));
    const text = fs.readFileSync(written.file, 'utf8');
    assert.match(text, /^<!doctype html>/);
    assert.match(text, new RegExp(`Qeed ${Qeed.version.replace(/\./g, '\\.')}`));
    assert.ok(!/https?:\/\//.test(text));
    assert.ok(!/<script/i.test(text));
    assert.ok(!/<link/i.test(text));
    assert.match(text, /<td>one<\/td>/);
    assert.equal(written.bytes, fs.statSync(written.file).size);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the report escapes what it prints', () => {
  const dir = tmp();
  try {
    const db = new Qeed(path.join(dir, 'app.sqlite'));
    db.set('a', 1);
    const written = db.htmlReport(path.join(dir, 'report.html'));
    const text = fs.readFileSync(written.file, 'utf8');
    assert.ok(!/<[^>]*>[^<]*<script/i.test(text));
    assert.match(text, /<h1>Qeed report<\/h1>/);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('both writers honour allowPaths', () => {
  const dir = tmp();
  try {
    const allowed = path.join(dir, 'allowed');
    fs.mkdirSync(allowed);
    const db = new Qeed(path.join(dir, 'app.sqlite'), { allowPaths: [allowed] });
    assert.throws(() => db.supportBundle(path.join(dir, 'outside.json')), /outside the directories/);
    assert.throws(() => db.htmlReport(path.join(dir, 'outside.html')), /outside the directories/);
    const ok = db.supportBundle(path.join(allowed, 'bundle.json'));
    assert.ok(fs.existsSync(ok.file));
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a read-only handle refuses to write a report, like every other writer', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'app.sqlite');
    const writer = new Qeed(file);
    writer.set('a', 1);
    writer.close();
    const reader = new Qeed(file, { readonly: true });
    assert.throws(() => reader.supportBundle(path.join(dir, 'bundle.json')), /read-only/i);
    assert.ok(!fs.existsSync(path.join(dir, 'bundle.json')));
    reader.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing destination is refused', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.supportBundle(''), /file path/);
  assert.throws(() => db.htmlReport(''), /file path/);
  db.close();
});

test('a read-only handle refuses the HTML report too', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-ro-report-'));
  const file = path.join(dir, 'ro.sqlite');
  const writer = new Qeed(file);
  writer.set('a', 1);
  writer.close();
  const reader = new Qeed(file, { readonly: true });
  assert.throws(() => reader.htmlReport(path.join(dir, 'out.html')), /QEED_READONLY|read-only/i);
  assert.equal(fs.existsSync(path.join(dir, 'out.html')), false);
  reader.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
