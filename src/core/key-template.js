'use strict';

const { ValidationError } = require('./errors');

const TYPES = {
  int: {
    check: (segment) => (/^-?\d+$/.test(segment) ? null : 'must be an integer'),
    format: (value) => {
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new ValidationError('a :int segment needs an integer');
      return String(value);
    },
    parse: (segment) => Number(segment)
  },
  uuid: {
    check: (segment) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) ? null : 'must be a UUID'),
    format: (value) => {
      if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new ValidationError('a :uuid segment needs a UUID string');
      return value;
    },
    parse: (segment) => segment
  },
  date: {
    check: (segment) => (/^\d{4}-\d{2}-\d{2}$/.test(segment) && !Number.isNaN(Date.parse(segment)) ? null : 'must be a date as YYYY-MM-DD'),
    format: (value) => {
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value;
      if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
      throw new ValidationError('a :date segment needs a Date or a YYYY-MM-DD string');
    },
    parse: (segment) => segment
  },
  string: {
    check: (segment) => (segment.length > 0 ? null : 'must not be empty'),
    format: (value) => {
      if (typeof value === 'string' && value.length > 0) return value;
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      throw new ValidationError('a :string segment needs a non-empty string');
    },
    parse: (segment) => segment
  }
};

function createKeyTemplate(pattern, types) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new ValidationError('A key template needs a pattern such as "user/:id/:field"');
  }
  if (types === null || typeof types !== 'object' || Array.isArray(types)) {
    throw new ValidationError('A key template needs a types object such as { id: "int" }');
  }
  const segments = pattern.split('/');
  const names = segments.filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1));
  for (const name of names) {
    if (!Object.prototype.hasOwnProperty.call(types, name)) {
      throw new ValidationError(`Template "${pattern}" names :${name} but gives it no type`);
    }
  }
  for (const name of Object.keys(types)) {
    if (!names.includes(name)) {
      throw new ValidationError(`Template "${pattern}" gives a type to :${name}, which the pattern does not contain`);
    }
    const type = types[name];
    if (typeof type === 'string') {
      if (!Object.prototype.hasOwnProperty.call(TYPES, type)) {
        throw new ValidationError(`Unknown template type "${type}"; use ${Object.keys(TYPES).join(', ')} or a RegExp`);
      }
    } else if (!(type instanceof RegExp)) {
      throw new ValidationError(`Template type for :${name} must be a type name or a RegExp`);
    }
  }

  const formatters = {};
  for (const name of names) {
    const type = types[name];
    if (typeof type === 'string') formatters[name] = TYPES[type].format;
    else {
      formatters[name] = (value) => {
        const text = typeof value === 'string' ? value : String(value);
        if (!type.test(text)) throw new ValidationError(`:${name} must match its pattern`);
        return text;
      };
    }
  }

  const checkers = {};
  for (const name of names) {
    const type = types[name];
    if (typeof type === 'string') checkers[name] = TYPES[type].check;
    else checkers[name] = (segment) => (type.test(segment) ? null : 'must match its pattern');
  }

  return {
    pattern,
    types: { ...types },
    segments: [...segments],
    build(values = {}) {
      if (values === null || typeof values !== 'object') throw new ValidationError('build needs an object of segment values');
      const parts = [];
      for (const segment of segments) {
        if (!segment.startsWith(':')) {
          parts.push(segment);
          continue;
        }
        const name = segment.slice(1);
        if (values[name] === undefined) throw new ValidationError(`build needs a value for :${name}`);
        parts.push(formatters[name](values[name]));
      }
      return parts.join('/');
    },
    parse(key) {
      if (typeof key !== 'string' || key === '') throw new ValidationError('parse needs a key');
      const parts = key.split('/');
      if (parts.length !== segments.length) return null;
      const values = {};
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        if (!segment.startsWith(':')) {
          if (segment !== parts[index]) return null;
          continue;
        }
        const name = segment.slice(1);
        const problem = checkers[name](parts[index]);
        if (problem !== null) return null;
        const type = types[name];
        values[name] = typeof type === 'string' && TYPES[type].parse ? TYPES[type].parse(parts[index]) : parts[index];
      }
      return values;
    },
    matches(key) {
      return this.parse(key) !== null;
    }
  };
}

module.exports = { createKeyTemplate, TYPES };
