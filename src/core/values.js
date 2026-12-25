'use strict';

const { InvalidValueError } = require('./errors');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isBuffer(value) {
  return typeof Buffer !== 'undefined' && Buffer.isBuffer(value);
}

function assertSafe(value, depth = 0) {
  if (depth > 64) {
    throw new InvalidValueError('Value nesting exceeds the maximum depth of 64');
  }
  if (value === null) return value;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) {
      throw new InvalidValueError(`Unsupported number "${String(value)}" at depth ${depth}; JSON cannot store it`);
    }
    return value;
  }
  if (kind === 'undefined') {
    throw new InvalidValueError(`Cannot store undefined at depth ${depth}; use delete instead`);
  }
  if (kind === 'bigint' || kind === 'function' || kind === 'symbol') {
    throw new InvalidValueError(`Unsupported value type "${kind}" at depth ${depth}`);
  }
  if (isBuffer(value)) return value;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new InvalidValueError('Cannot store an invalid Date');
    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) assertSafe(value[i], depth + 1);
    return value;
  }
  if (!isPlainObject(value)) {
    throw new InvalidValueError(`Unsupported value type at depth ${depth}`);
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new InvalidValueError(`Forbidden key "${key}" at depth ${depth}`);
    }
    assertSafe(value[key], depth + 1);
  }
  return value;
}

function sanitize(value, depth = 0) {
  if (depth > 64) {
    throw new InvalidValueError('Value nesting exceeds the maximum depth of 64');
  }
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) {
      throw new InvalidValueError(`Unsupported number "${String(value)}"; JSON cannot store it`);
    }
    return value;
  }
  if (kind === 'undefined') {
    throw new InvalidValueError('Cannot store undefined; use delete instead');
  }
  if (kind === 'bigint' || kind === 'function' || kind === 'symbol') {
    throw new InvalidValueError(`Unsupported value type "${kind}"`);
  }
  if (isBuffer(value)) return Buffer.from(value);
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new InvalidValueError('Cannot store an invalid Date');
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i += 1) out.push(sanitize(value[i], depth + 1));
    return out;
  }
  if (!isPlainObject(value)) {
    throw new InvalidValueError(`Unsupported value type at depth ${depth}`);
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new InvalidValueError(`Forbidden key "${key}" at depth ${depth}`);
    }
    out[key] = sanitize(value[key], depth + 1);
  }
  return out;
}

function deepMerge(target, source, depth = 0) {
  if (depth > 64) {
    throw new InvalidValueError('Merge nesting exceeds the maximum depth of 64');
  }
  if (target !== undefined && target !== null && !isPlainObject(target)) {
    throw new InvalidValueError('merge requires the existing value to be an object');
  }
  const base = isPlainObject(target) ? target : {};
  if (!isPlainObject(source)) {
    return sanitize(source);
  }
  const out = {};
  for (const key of Object.keys(base)) out[key] = sanitize(base[key]);
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new InvalidValueError(`Forbidden key "${key}" at depth ${depth}`);
    }
    const incoming = source[key];
    out[key] = isPlainObject(incoming) && isPlainObject(out[key])
      ? deepMerge(out[key], incoming, depth + 1)
      : sanitize(incoming);
  }
  return out;
}

function deepEqual(a, b, depth = 0) {
  if (depth > 64) return false;
  if (a === b) return true;
  if (isBuffer(a) && isBuffer(b)) return a.equals(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i], depth + 1)) return false;
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key], depth + 1)) return false;
    }
    return true;
  }
  return false;
}

function getPath(source, path) {
  let current = source;
  for (const part of path) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

module.exports = {
  FORBIDDEN_KEYS,
  isPlainObject,
  isBuffer,
  assertSafe,
  sanitize,
  deepMerge,
  deepEqual,
  getPath
};
