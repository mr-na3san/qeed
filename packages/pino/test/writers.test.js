'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('@na3san/qeed');
const { createStream } = require('..');

test('two writers on one file keep every record written in the same millisecond', () => {
  const file = `/tmp/qeed-pino-writers-${process.pid}.sqlite`;
  const first = createStream({ file });
  const second = createStream({ file });
  const time = Date.now();
  first.write(JSON.stringify({ level: 30, time, msg: 'from the first' }) + '\n');
  second.write(JSON.stringify({ level: 30, time, msg: 'from the second' }) + '\n');
  const keys = first.qeed.keys({ namespace: 'logs' });
  assert.equal(keys.length, 2);
  const messages = keys.map((key) => first.qeed.get(key, { namespace: 'logs' }).msg).sort();
  assert.deepEqual(messages, ['from the first', 'from the second']);
  first.end();
  second.end();
});

test('records keep the order of the times they carry', () => {
  const file = `/tmp/qeed-pino-order-${process.pid}.sqlite`;
  const stream = createStream({ file });
  stream.write(JSON.stringify({ level: 30, time: 2000, msg: 'later' }) + '\n');
  stream.write(JSON.stringify({ level: 30, time: 1000, msg: 'earlier' }) + '\n');
  const keys = stream.qeed.keys({ namespace: 'logs' }).sort();
  assert.deepEqual(keys.map((key) => stream.qeed.get(key, { namespace: 'logs' }).msg), ['earlier', 'later']);
  stream.end();
});
