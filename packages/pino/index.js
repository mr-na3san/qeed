'use strict';

const { Writable } = require('node:stream');
const { randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const Qeed = require('@na3san/qeed');

const DEFAULT_FILE = 'logs.qeed';
const DEFAULT_NAMESPACE = 'logs';

function openHandle(options) {
  if (options.db !== undefined && options.db !== null) {
    if (typeof options.db.get !== 'function' || typeof options.db.set !== 'function') {
      throw new TypeError('options.db must be a Qeed handle');
    }
    return { db: options.db, owned: false };
  }
  const file = options.file === undefined ? DEFAULT_FILE : String(options.file);
  const handleOptions = { namespace: options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace) };
  if (options.preset !== undefined) handleOptions.preset = String(options.preset);
  if (options.compression !== undefined) handleOptions.compression = String(options.compression);
  if (options.encryptionKey !== undefined) handleOptions.encryptionKey = options.encryptionKey;
  if (options.cacheEnabled !== undefined) handleOptions.cacheEnabled = options.cacheEnabled === true;
  return { db: new Qeed(file, handleOptions), owned: true };
}

function createWriter(options = {}) {
  const { db, owned } = openHandle(options);
  const namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : String(options.namespace);
  const ttlMs = options.ttlMs === undefined ? undefined : Number(options.ttlMs);
  const keyPrefix = options.keyPrefix === undefined ? 'log:' : String(options.keyPrefix);
  const store = options.store === undefined ? true : options.store !== false;
  let sequence = 0;
  const writerId = randomBytes(4).toString('hex');
  const decoder = new StringDecoder('utf8');
  let pending = '';

  const writeLine = (line) => {
    const text = typeof line === 'string' ? line.replace(/\n$/, '') : String(line);
    if (text.length === 0) return;
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      record = { msg: text };
    }
    if (record === null || typeof record !== 'object') record = { msg: record };
    if (store !== true) return;
    const time = typeof record.time === 'number' ? record.time : Date.now();
    sequence += 1;
    const key = `${keyPrefix}${String(time).padStart(14, '0')}:${String(sequence).padStart(8, '0')}:${writerId}`;
    const write = { namespace };
    if (ttlMs !== undefined && Number.isFinite(ttlMs) && ttlMs > 0) write.ttl = ttlMs;
    db.set(key, record, write);
  };

  const writeChunk = (chunk) => {
    pending += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let newline = pending.indexOf('\n');
    while (newline !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (line.trim().length > 0) writeLine(line);
      newline = pending.indexOf('\n');
    }
  };

  const flush = () => {
    const rest = pending + decoder.end();
    pending = '';
    if (rest.trim().length > 0) writeLine(rest);
  };

  return {
    db,
    namespace,
    writeLine,
    writeChunk,
    flush,
    close() {
      flush();
      if (owned) db.close();
    }
  };
}

const writeChunk = (writer, chunk) => {
  writer.writeChunk(chunk);
};

function createStream(options = {}) {
  const writer = createWriter(options);
  const stream = new Writable({
    write(chunk, encoding, callback) {
      try {
        writeChunk(writer, chunk);
        callback();
      } catch (error) {
        callback(error);
      }
    },
    final(callback) {
      writer.close();
      callback();
    }
  });
  stream.qeed = writer.db;
  stream.namespace = writer.namespace;
  return stream;
}

function createTransport(options = {}) {
  const writer = createWriter(options);
  const stream = new Writable({
    write(chunk, encoding, callback) {
      try {
        writeChunk(writer, chunk);
        callback();
      } catch (error) {
        callback(error);
      }
    }
  });
  stream.flushSync = () => undefined;
  stream.flush = (callback) => {
    if (typeof callback === 'function') callback();
  };
  stream.qeed = writer.db;
  stream.namespace = writer.namespace;
  stream.on('finish', () => writer.close());
  stream.on('close', () => writer.close());
  return stream;
}

module.exports = createTransport;
module.exports.createTransport = createTransport;
module.exports.createStream = createStream;
module.exports.createWriter = createWriter;
