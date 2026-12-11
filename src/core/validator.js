'use strict';

const { InvalidKeyError, ValidationError } = require('./errors');

const NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}(\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,7}$/;
const MAX_KEY_LENGTH = 1024;

function validateKey(key) {
  if (typeof key !== 'string') {
    throw new InvalidKeyError(`Key must be a string, received ${key === null ? 'null' : typeof key}`);
  }
  if (key.length === 0) throw new InvalidKeyError('Key must not be empty');
  if (key.length > MAX_KEY_LENGTH) {
    throw new InvalidKeyError(`Key exceeds the maximum length of ${MAX_KEY_LENGTH} characters`);
  }
  if (key.includes('\u0000')) throw new InvalidKeyError('Key must not contain NUL characters');
  return key;
}

function validateNamespace(namespace) {
  if (typeof namespace !== 'string' || !NAMESPACE_PATTERN.test(namespace)) {
    throw new ValidationError(
      'Namespace must be 1-64 characters of letters, digits, dot, colon, underscore or hyphen, starting with a letter or digit'
    );
  }
  return namespace;
}

function validateField(field) {
  if (typeof field !== 'string' || !FIELD_PATTERN.test(field)) {
    throw new ValidationError('Field must be a dot separated identifier such as "user.name"');
  }
  if (field.split('.').some((part) => ['__proto__', 'constructor', 'prototype'].includes(part))) {
    throw new ValidationError('Field contains a forbidden identifier');
  }
  return field;
}

function validateTtl(ttl) {
  if (ttl === undefined || ttl === null) return null;
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || !Number.isInteger(ttl) || ttl <= 0) {
    throw new ValidationError('ttl must be a positive integer number of milliseconds');
  }
  if (!Number.isSafeInteger(ttl) || ttl > Number.MAX_SAFE_INTEGER - Date.now()) {
    throw new ValidationError('ttl is too large to represent as an exact timestamp');
  }
  return ttl;
}

function validateInteger(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validatePattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new ValidationError('Pattern must be a non-empty string');
  }
  return pattern;
}

function isAsyncFunction(fn) {
  if (typeof fn !== 'function') return false;
  const tag = Object.prototype.toString.call(fn);
  return tag === '[object AsyncFunction]' || tag === '[object AsyncGeneratorFunction]';
}

module.exports = {
  validateKey,
  validateNamespace,
  validateField,
  validateTtl,
  validateInteger,
  validatePattern,
  isAsyncFunction
};
