'use strict';

const { InvalidValueError } = require('./errors');
const { FORBIDDEN_KEYS, isBuffer, isPlainObject } = require('./values');

function stripUnsafe(value, depth = 0) {
  if (depth > 64) throw new InvalidValueError('Stored value exceeds the maximum depth of 64');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => stripUnsafe(item, depth + 1));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = stripUnsafe(value[key], depth + 1);
  }
  return out;
}

/**
 * Encodes a value for storage.
 *
 * @param {*} value Any JSON compatible value or a Buffer.
 * @returns {{type: 'json'|'buffer', payload: Buffer}} Encoded record.
 */
function serialize(value) {
  if (value === undefined) throw new InvalidValueError('Cannot store undefined; use delete instead');
  if (isBuffer(value)) return { type: 'buffer', payload: Buffer.from(value) };
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new InvalidValueError('Value is not serialisable to JSON');
  }
  if (typeof text !== 'string') {
    throw new InvalidValueError('Value is not serialisable to JSON');
  }
  return { type: 'json', payload: Buffer.from(text, 'utf8') };
}

/**
 * Decodes a stored record back into a plain JavaScript value.
 *
 * @param {string} type Stored type column.
 * @param {Buffer|Uint8Array} payload Stored bytes.
 * @returns {*} Decoded value.
 */
function deserialize(type, payload) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (type === 'buffer') return bytes;
  if (type !== 'json') throw new InvalidValueError(`Unknown stored type "${String(type)}"`);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InvalidValueError('Stored value is not valid JSON');
  }
  return stripUnsafe(parsed);
}

module.exports = { serialize, deserialize };
