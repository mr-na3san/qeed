'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-export-'));

function exported(dir, rows = 5) {
  const db = new Qeed(':memory:');
  for (let index = 0; index < rows; index += 1) db.set(`key${index}`, { n: index });
  const file = path.join(dir, 'export.ndjson');
  const report = db.export(file);
  db.close();
  return { file, report };
}

test('an export ends with a footer that carries the row count and a checksum', () => {
  const dir = tmp();
  try {
    const { file, report } = exported(dir, 5);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 6);
    const footer = JSON.parse(lines[5]);
    assert.equal(footer.$qeed, 'footer');
    assert.equal(footer.format, 1);
    assert.equal(footer.rows, 5);
    assert.match(footer.sha256, /^[0-9a-f]{64}$/);
    assert.equal(report.count, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('importing a file with a footer verifies it and reports so', () => {
  const dir = tmp();
  try {
    const { file } = exported(dir, 4);
    const db = new Qeed(':memory:');
    const report = db.import(file);
    assert.equal(report.verified, true);
    assert.equal(report.count, 4);
    assert.equal(db.stats().keys, 4);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a tampered row fails the checksum and imports nothing', () => {
  const dir = tmp();
  try {
    const { file } = exported(dir, 3);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    lines[0] = lines[0].replace('"n":0', '"n":99');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const db = new Qeed(':memory:');
    assert.throws(() => db.import(file), (error) => {
      assert.equal(error.code, 'QEED_INTEGRITY');
      assert.equal(error.details.reason, 'checksum');
      return true;
    });
    assert.equal(db.stats().keys, 0, 'a rejected import left rows behind');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a file with a wrong row count in the footer is refused', () => {
  const dir = tmp();
  try {
    const { file } = exported(dir, 3);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    const footer = JSON.parse(lines[lines.length - 1]);
    footer.rows = 99;
    lines[lines.length - 1] = JSON.stringify(footer);
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const db = new Qeed(':memory:');
    assert.throws(() => db.import(file), (error) => error.code === 'QEED_INTEGRITY');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a file without a footer still imports, and says it was not verified', () => {
  const dir = tmp();
  try {
    const { file } = exported(dir, 2);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').slice(0, -1);
    const plain = path.join(dir, 'plain.ndjson');
    fs.writeFileSync(plain, `${lines.join('\n')}\n`);
    const db = new Qeed(':memory:');
    const report = db.import(plain);
    assert.equal(report.verified, false);
    assert.equal(report.count, 2);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty export carries a footer for zero rows and imports cleanly', () => {
  const dir = tmp();
  try {
    const { file } = exported(dir, 0);
    const footer = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    assert.equal(footer.rows, 0);
    const db = new Qeed(':memory:');
    const report = db.import(file);
    assert.equal(report.verified, true);
    assert.equal(report.count, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
