'use strict';

const { ValidationError } = require('./errors');

const seen = new Map();

function deprecate(name, message) {
  if (typeof name !== 'string' || name.length === 0) throw new ValidationError('deprecate needs a name');
  if (typeof message !== 'string' || message.length === 0) throw new ValidationError('deprecate needs a message');
  const entry = seen.get(name);
  if (entry) {
    entry.count += 1;
    return entry.warn;
  }
  const record = { name, message, count: 0, warned: false };
  const warn = () => {
    record.count += 1;
    if (record.warned) return;
    record.warned = true;
    if (process.env.QEED_SUPPRESS_DEPRECATIONS === '1') return;
    process.stderr.write(`qeed deprecation: ${name} is deprecated; ${message}\n`);
  };
  record.warn = warn;
  seen.set(name, record);
  return warn;
}

function deprecations() {
  return [...seen.values()].map((record) => ({ name: record.name, message: record.message, count: record.count, warned: record.warned }));
}

function clearDeprecations() {
  seen.clear();
}

module.exports = { deprecate, deprecations, clearDeprecations };
