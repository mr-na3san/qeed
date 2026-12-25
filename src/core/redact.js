'use strict';

const { ValidationError } = require('./errors');

const DEFAULT_PATTERNS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'session',
  'credential',
  'private_key',
  'cvv',
  'ssn',
  'pin'
];

const DEFAULT_REPLACEMENT = '[redacted]';
const MAX_CACHE = 10_000;

class Redactor {
  constructor(options) {
    this.enabled = options.redactKeys === true;
    const patterns = options.redactPatterns === undefined ? DEFAULT_PATTERNS : options.redactPatterns;
    if (!Array.isArray(patterns)) throw new ValidationError('redactPatterns must be an array of strings');
    this.patterns = patterns.map((pattern) => {
      if (typeof pattern !== 'string' || pattern.length === 0) {
        throw new ValidationError('redactPatterns must hold non-empty strings');
      }
      return pattern.toLowerCase();
    });
    const replacement = options.redactReplacement === undefined ? DEFAULT_REPLACEMENT : options.redactReplacement;
    if (typeof replacement !== 'string' || replacement.length === 0) {
      throw new ValidationError('redactReplacement must be a non-empty string');
    }
    this.replacement = replacement;
    this.cache = new Map();
  }

  get patterns_() {
    return [...this.patterns];
  }

  key(key) {
    if (!this.enabled || typeof key !== 'string') return key;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const redacted = this.#redact(key);
    if (this.cache.size >= MAX_CACHE) this.cache.clear();
    this.cache.set(key, redacted);
    return redacted;
  }

  #redact(key) {
    const segments = key.split(':');
    let changed = false;
    const out = segments.map((segment) => {
      const lower = segment.toLowerCase();
      if (this.patterns.some((pattern) => lower.includes(pattern))) {
        changed = true;
        return this.replacement;
      }
      return segment;
    });
    if (changed) return out.join(':');
    const lower = key.toLowerCase();
    if (this.patterns.some((pattern) => lower.includes(pattern))) return this.replacement;
    return key;
  }
}

module.exports = { Redactor, DEFAULT_PATTERNS, DEFAULT_REPLACEMENT };
