'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('@na3san/qeed');
const createTransport = require('..');
const { createStream, createWriter } = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-pino-'));

test('a pino logger writes its lines into the file through the stream', () => {
  const pino = require('pino');
  const file = path.join(tmp(), 'logs.qeed');
  const stream = createStream({ file });
  const logger = pino({ level: 'info' }, stream);
  logger.info({ user: 7 }, 'signed in');
  logger.warn('careful');
  const db = new Qeed(file, { namespace: 'logs' });
  const rows = db.entries({ namespace: 'logs' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0][1].msg, 'signed in');
  assert.equal(rows[0][1].user, 7);
  assert.equal(rows[0][1].level, 30);
  assert.equal(rows[1][1].msg, 'careful');
  assert.equal(rows[1][1].level, 40);
  db.close();
  stream.end();
});

test('the transport writes the same rows when pino drives it directly', () => {
  const file = path.join(tmp(), 'logs.qeed');
  const transport = createTransport({ file });
  transport.write(`${JSON.stringify({ level: 30, time: 1, msg: 'one' })}\n`);
  transport.write(`${JSON.stringify({ level: 50, time: 2, msg: 'two', err: { message: 'boom' } })}\n`);
  transport.flush();
  const db = new Qeed(file, { namespace: 'logs' });
  const rows = db.entries({ namespace: 'logs' });
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1].msg, 'two');
  assert.equal(rows[1][1].err.message, 'boom');
  db.close();
  transport.end();
});

test('keys sort in the order the lines arrived', () => {
  const db = new Qeed(':memory:');
  const writer = createWriter({ db });
  writer.writeLine(JSON.stringify({ time: 1000, msg: 'first' }));
  writer.writeLine(JSON.stringify({ time: 1000, msg: 'second' }));
  writer.writeLine(JSON.stringify({ time: 900, msg: 'earlier' }));
  const keys = db.keys({ namespace: 'logs' });
  assert.equal(keys.length, 3);
  assert.deepEqual(db.entries({ namespace: 'logs' }).map((row) => row[1].msg), ['earlier', 'first', 'second']);
  db.close();
});

test('a line that is not json is kept as a message', () => {
  const db = new Qeed(':memory:');
  createWriter({ db }).writeLine('plain text line');
  const rows = db.entries({ namespace: 'logs' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1].msg, 'plain text line');
  db.close();
});

test('a retention ttl is applied to every row', () => {
  const db = new Qeed(':memory:');
  const writer = createWriter({ db, ttlMs: 60_000 });
  writer.writeLine(JSON.stringify({ msg: 'kept for a minute' }));
  const info = db.inspect(db.keys({ namespace: 'logs' })[0], { namespace: 'logs' });
  assert.ok(info.expiresAt > Date.now());
  db.close();
});

test('a handle you pass in is never closed for you', () => {
  const db = new Qeed(':memory:');
  const transport = createTransport({ db });
  transport.write(`${JSON.stringify({ msg: 'one' })}\n`);
  transport.end();
  assert.equal(db.has(db.keys({ namespace: 'logs' })[0], { namespace: 'logs' }), true);
  db.close();
});

test('a writer without a handle or a file path uses the default file', () => {
  const dir = tmp();
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const writer = createWriter({});
    writer.writeLine(JSON.stringify({ msg: 'default' }));
    writer.close();
    assert.equal(fs.existsSync(path.join(dir, 'logs.qeed')), true);
  } finally {
    process.chdir(cwd);
  }
});

test('a namespace keeps the logs away from the rest of the file', () => {
  const db = new Qeed(':memory:');
  db.set('app:key', 1);
  const writer = createWriter({ db, namespace: 'audit', keyPrefix: 'a:' });
  writer.writeLine(JSON.stringify({ msg: 'line' }));
  assert.equal(db.count({ namespace: 'audit' }), 1);
  assert.equal(db.count({ namespace: 'default' }), 1);
  assert.match(db.keys({ namespace: 'audit' })[0], /^a:/);
  db.close();
});
