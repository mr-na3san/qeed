'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('@na3san/qeed');
const { createWriter, createStream } = require('..');

const lines = (db, namespace = 'logs') => db.entries({ namespace }).map(([key, value]) => value);

test('a line split across two chunks is stored once, whole', () => {
  const db = new Qeed(':memory:');
  const writer = createWriter({ db });
  const text = '{"level":30,"msg":"one"}\n{"level":30,"msg":"two"}\n{"level":30,"msg":"three"}\n';
  const cut = text.indexOf('two') + 2;
  writer.writeChunk(Buffer.from(text.slice(0, cut)));
  writer.writeChunk(Buffer.from(text.slice(cut)));
  const stored = lines(db);
  assert.deepEqual(stored.map((record) => record.msg), ['one', 'two', 'three']);
  db.close();
});

test('a multi-byte character split across chunks survives', () => {
  const db = new Qeed(':memory:');
  const writer = createWriter({ db });
  const record = Buffer.from('{"msg":"café ✓"}\n');
  const cut = record.indexOf(Buffer.from('é')) + 1;
  writer.writeChunk(record.subarray(0, cut));
  writer.writeChunk(record.subarray(cut));
  const stored = lines(db);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].msg, 'café ✓');
  db.close();
});

test('a stream keeps a partial line until its newline arrives', () => {
  const db = new Qeed(':memory:');
  const stream = createStream({ db });
  stream.write('{"msg":"first"}\n{"msg":"sec');
  assert.equal(lines(db).length, 1);
  stream.write('ond"}\n');
  assert.deepEqual(lines(db).map((record) => record.msg), ['first', 'second']);
  db.close();
});

test('closing flushes a trailing line that never got a newline', () => {
  const db = new Qeed(':memory:');
  const writer = createWriter({ db });
  writer.writeChunk(Buffer.from('{"msg":"tail"}'));
  writer.close();
  assert.deepEqual(lines(db).map((record) => record.msg), ['tail']);
});
