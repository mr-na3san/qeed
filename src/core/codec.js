'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DecryptionError, ValidationError, QeedError } = require('./errors');

const GZIP = 'gzip';
const GCM = 'aes-256-gcm';
const GZIP_GCM = 'gzip+aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SALT_NAME = 'encryption_salt';
const MIN_PASSPHRASE = 8;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

const KNOWN_CODECS = new Set([GZIP, GCM, GZIP_GCM]);

function isCompressed(codec) {
  return codec === GZIP || codec === GZIP_GCM;
}

function isEncrypted(codec) {
  return codec === GCM || codec === GZIP_GCM;
}

function isKnown(codec) {
  return codec === null || codec === undefined || KNOWN_CODECS.has(codec);
}

function classifyKey(input) {
  if (input === null || input === undefined) return null;
  if (Buffer.isBuffer(input)) {
    if (input.length !== 32) throw new ValidationError('encryptionKey Buffer must be exactly 32 bytes');
    return { raw: Buffer.from(input) };
  }
  if (typeof input !== 'string') throw new ValidationError('encryptionKey must be a 32 byte Buffer, a 64 character hex string or a passphrase');
  if (/^[0-9a-fA-F]{64}$/.test(input)) return { raw: Buffer.from(input, 'hex') };
  if (input.length < MIN_PASSPHRASE) {
    throw new ValidationError(`encryptionKey passphrase must be at least ${MIN_PASSPHRASE} characters`);
  }
  return { passphrase: input };
}

class Codec {
  constructor(database, options) {
    this.database = database;
    this.compression = options.compression === 'auto' ? 'auto' : 'off';
    this.compressAbove = options.compressAbove;
    this.key = classifyKey(options.encryptionKey);
    this.derived = null;
  }

  get encrypts() {
    return this.key !== null;
  }

  get compresses() {
    return this.compression === 'auto';
  }

  get opaque() {
    return this.encrypts || this.compresses;
  }

  salt(create) {
    const row = this.database.statements.metaGet.get(SALT_NAME);
    if (row) return Buffer.from(row.value, 'base64');
    if (!create) throw new QeedError('Database file has no encryption salt; it was not written with encryption enabled', 'QEED_DECRYPT');
    const salt = crypto.randomBytes(16);
    this.database.statements.metaSet.run(SALT_NAME, salt.toString('base64'));
    return salt;
  }

  encryptionKey() {
    if (this.derived) return this.derived;
    if (this.key.raw) {
      this.derived = this.key.raw;
      return this.derived;
    }
    const salt = this.salt(true);
    this.derived = crypto.scryptSync(this.key.passphrase, salt, 32, SCRYPT);
    return this.derived;
  }

  decodingKey() {
    if (this.derived) return this.derived;
    if (this.key.raw) {
      this.derived = this.key.raw;
      return this.derived;
    }
    const salt = this.salt(false);
    this.derived = crypto.scryptSync(this.key.passphrase, salt, 32, SCRYPT);
    return this.derived;
  }

  encode(payload, force = false) {
    let codec = null;
    let bytes = payload;
    const shouldCompress = force || (this.compression === 'auto' && payload.length > this.compressAbove);
    if (shouldCompress) {
      const packed = zlib.gzipSync(payload, { level: 6 });
      if (packed.length < payload.length) {
        bytes = packed;
        codec = GZIP;
      }
    }
    if (this.encrypts) {
      const iv = crypto.randomBytes(IV_BYTES);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey(), iv);
      const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
      bytes = Buffer.concat([iv, cipher.getAuthTag(), body]);
      codec = codec === GZIP ? GZIP_GCM : GCM;
    }
    return { codec, payload: bytes };
  }

  jsonbText(payload) {
    const row = this.database.statements.jsonbText.get(payload);
    return row === undefined || row === null ? null : row.text;
  }

  jsonbFromText(text) {
    const row = this.database.statements.jsonbFromText.get(text);
    if (row === undefined || row === null || !Buffer.isBuffer(row.blob)) {
      throw new QeedError('SQLite could not turn the value into JSONB', 'QEED_INVALID_VALUE');
    }
    return row.blob;
  }

  decode(codec, payload) {
    if (codec === null || codec === undefined) return payload;
    if (!KNOWN_CODECS.has(codec)) {
      throw new QeedError(`Stored value uses an unknown codec "${String(codec)}"`, 'QEED_SCHEMA');
    }
    let bytes = payload;
    if (isEncrypted(codec)) {
      if (bytes.length < IV_BYTES + TAG_BYTES) {
        throw new DecryptionError('Stored value is too short to be a sealed payload');
      }
      const iv = bytes.subarray(0, IV_BYTES);
      const tag = bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
      const body = bytes.subarray(IV_BYTES + TAG_BYTES);
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.decodingKey(), iv);
        decipher.setAuthTag(tag);
        bytes = Buffer.concat([decipher.update(body), decipher.final()]);
      } catch (error) {
        if (error instanceof QeedError) throw error;
        throw new DecryptionError('Stored value could not be decrypted; the key is wrong or the bytes were changed');
      }
    }
    if (isCompressed(codec)) {
      try {
        bytes = zlib.gunzipSync(bytes);
      } catch {
        throw new QeedError('Stored value could not be decompressed', 'QEED_SCHEMA');
      }
    }
    return bytes;
  }
}

module.exports = { Codec, GZIP, GCM, GZIP_GCM, isCompressed, isEncrypted, isKnown, SALT_NAME };
