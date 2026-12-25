'use strict';

const { ValidationError, InvalidKeyError } = require('../core/errors');
const { isPlainObject, isBuffer } = require('../core/values');
const { matchGlob } = require('./events');

const MAX_DEPTH = 32;

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (isBuffer(value)) return 'buffer';
  return typeof value;
}

function label(path) {
  return path.length === 0 ? 'value' : path;
}

const v = {
  any() {
    return () => null;
  },

  string(options = {}) {
    const { min = 0, max = Infinity, pattern = null, enum: allowed = null } = options;
    return (value, path = '') => {
      if (typeof value !== 'string') return `${label(path)} must be a string, received ${describe(value)}`;
      if (value.length < min) return `${label(path)} must be at least ${min} characters`;
      if (value.length > max) return `${label(path)} must be at most ${max} characters`;
      if (pattern !== null && !pattern.test(value)) return `${label(path)} does not match the required pattern`;
      if (allowed !== null && !allowed.includes(value)) return `${label(path)} must be one of ${allowed.join(', ')}`;
      return null;
    };
  },

  number(options = {}) {
    const { min = -Infinity, max = Infinity } = options;
    return (value, path = '') => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${label(path)} must be a finite number, received ${describe(value)}`;
      if (value < min) return `${label(path)} must be at least ${min}`;
      if (value > max) return `${label(path)} must be at most ${max}`;
      return null;
    };
  },

  integer(options = {}) {
    const base = v.number(options);
    return (value, path = '') => {
      const problem = base(value, path);
      if (problem !== null) return problem;
      if (!Number.isInteger(value)) return `${label(path)} must be an integer`;
      return null;
    };
  },

  boolean() {
    return (value, path = '') => (typeof value === 'boolean' ? null : `${label(path)} must be a boolean, received ${describe(value)}`);
  },

  buffer(options = {}) {
    const { min = 0, max = Infinity } = options;
    return (value, path = '') => {
      if (!isBuffer(value)) return `${label(path)} must be a Buffer, received ${describe(value)}`;
      if (value.length < min) return `${label(path)} must be at least ${min} bytes`;
      if (value.length > max) return `${label(path)} must be at most ${max} bytes`;
      return null;
    };
  },

  date() {
    return (value, path = '') => (value instanceof Date && !Number.isNaN(value.getTime())
      ? null
      : `${label(path)} must be a valid Date, received ${describe(value)}`);
  },

  array(item, options = {}) {
    const { min = 0, max = Infinity, unique = false } = options;
    const check = typeof item === 'function' ? item : v.any();
    return (value, path = '') => {
      if (!Array.isArray(value)) return `${label(path)} must be an array, received ${describe(value)}`;
      if (value.length < min) return `${label(path)} must hold at least ${min} items`;
      if (value.length > max) return `${label(path)} must hold at most ${max} items`;
      for (let index = 0; index < value.length; index += 1) {
        const problem = check(value[index], `${path}[${index}]`);
        if (problem !== null) return problem;
      }
      if (unique) {
        const seen = new Set(value.map((entry) => JSON.stringify(entry)));
        if (seen.size !== value.length) return `${label(path)} must not repeat items`;
      }
      return null;
    };
  },

  object(shape, options = {}) {
    const { strict = false, allowNull = false } = options;
    const fields = shape && typeof shape === 'object' ? shape : {};
    return (value, path = '') => {
      if (allowNull && value === null) return null;
      if (!isPlainObject(value)) return `${label(path)} must be a plain object, received ${describe(value)}`;
      for (const [name, check] of Object.entries(fields)) {
        const childPath = path.length === 0 ? name : `${path}.${name}`;
        const problem = check(value[name], childPath);
        if (problem !== null) return problem;
      }
      if (strict) {
        for (const name of Object.keys(value)) {
          if (!Object.prototype.hasOwnProperty.call(fields, name)) return `${label(path)} has an unknown field "${name}"`;
        }
      }
      return null;
    };
  },

  shape(spec, options = {}) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new ValidationError('shape needs an object of field names to types');
    }
    const fields = {};
    for (const [name, field] of Object.entries(spec)) {
      fields[name] = resolveShapeField(field, name);
    }
    return v.object(fields, { strict: options.strict === true, allowNull: options.allowNull === true });
  },

  record(check, options = {}) {
    const { max = Infinity } = options;
    const inner = typeof check === 'function' ? check : v.any();
    return (value, path = '') => {
      if (!isPlainObject(value)) return `${label(path)} must be a plain object, received ${describe(value)}`;
      const keys = Object.keys(value);
      if (keys.length > max) return `${label(path)} must hold at most ${max} entries`;
      for (const key of keys) {
        const problem = inner(value[key], path.length === 0 ? key : `${path}.${key}`);
        if (problem !== null) return problem;
      }
      return null;
    };
  },

  union(list) {
    const checks = Array.isArray(list) ? list : [];
    if (checks.length === 0) throw new ValidationError('union needs at least one validator');
    return (value, path = '') => {
      for (const check of checks) {
        if (check(value, path) === null) return null;
      }
      return `${label(path)} does not match any allowed shape`;
    };
  },

  literal(expected) {
    return (value, path = '') => (value === expected ? null : `${label(path)} must be ${JSON.stringify(expected)}`);
  },

  optional(inner) {
    const check = typeof inner === 'function' ? inner : v.any();
    return (value, path = '') => (value === undefined ? null : check(value, path));
  },

  nullable(inner) {
    const check = typeof inner === 'function' ? inner : v.any();
    return (value, path = '') => (value === null ? null : check(value, path));
  },

  predicate(fn) {
    if (typeof fn !== 'function') throw new ValidationError('predicate needs a function');
    return (value, path = '') => {
      const result = fn(value);
      if (result === true || result === null || result === undefined) return null;
      if (typeof result === 'string') return `${label(path)} ${result}`;
      return `${label(path)} was rejected by its validator`;
    };
  }
};

const KEY_TYPES = {
  int: (segment) => (/^-?\d+$/.test(segment) ? null : 'must be an integer'),
  uuid: (segment) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) ? null : 'must be a UUID'),
  date: (segment) => (/^\d{4}-\d{2}-\d{2}$/.test(segment) && !Number.isNaN(Date.parse(segment)) ? null : 'must be a date as YYYY-MM-DD'),
  string: (segment) => (segment.length > 0 ? null : 'must not be empty')
};


const SHAPE_TYPES = {
  string: () => v.string(),
  number: () => v.number(),
  int: () => v.integer(),
  integer: () => v.integer(),
  boolean: () => v.boolean(),
  date: () => v.date(),
  buffer: () => v.buffer(),
  array: () => v.array(v.any()),
  object: () => v.object({}),
  any: () => v.any()
};

function resolveShapeField(field, name) {
  if (typeof field === 'function') return field;
  if (field !== null && typeof field === 'object' && !Array.isArray(field)) return v.shape(field);
  if (typeof field !== 'string') {
    throw new ValidationError(`shape field "${name}" must be a type name, a validator or a nested shape`);
  }
  let text = field.trim();
  let optional = false;
  let nullable = false;
  if (text.endsWith('?')) {
    optional = true;
    text = text.slice(0, -1);
  }
  if (text.endsWith('|null')) {
    nullable = true;
    text = text.slice(0, -5);
  }
  const base = Object.prototype.hasOwnProperty.call(SHAPE_TYPES, text) ? SHAPE_TYPES[text]() : null;
  if (base === null) {
    throw new ValidationError(`shape field "${name}" names an unknown type "${text}"; use ${Object.keys(SHAPE_TYPES).join(', ')}`);
  }
  let check = nullable ? v.nullable(base) : base;
  if (optional) {
    const inner = check;
    check = (value, path = '') => (value === undefined ? null : inner(value, path));
  }
  return check;
}

class Schema {
  constructor() {
    this.rules = [];
    this.keyRules = [];
  }

  defineKey(pattern, types) {
    if (typeof pattern !== 'string' || pattern.length === 0) {
      throw new ValidationError('Key schema pattern must be a non-empty string such as "user/:id"');
    }
    if (types === null || typeof types !== 'object' || Array.isArray(types)) {
      throw new ValidationError('Key schema types must be an object such as { id: "int" }');
    }
    const segments = pattern.split('/');
    const named = new Set(segments.filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1)));
    for (const name of named) {
      if (!Object.prototype.hasOwnProperty.call(types, name)) {
        throw new ValidationError(`Key schema "${pattern}" names :${name} but gives it no type`);
      }
    }
    for (const name of Object.keys(types)) {
      if (!named.has(name)) {
        throw new ValidationError(`Key schema "${pattern}" gives a type to :${name}, which the pattern does not contain`);
      }
      const type = types[name];
      if (typeof type === 'string') {
        if (!Object.prototype.hasOwnProperty.call(KEY_TYPES, type)) {
          throw new ValidationError(`Unknown key type "${type}"; use ${Object.keys(KEY_TYPES).join(', ')} or a RegExp`);
        }
      } else if (!(type instanceof RegExp)) {
        throw new ValidationError(`Key schema type for :${name} must be a type name or a RegExp`);
      }
    }
    const existing = this.keyRules.findIndex((rule) => rule.pattern === pattern);
    const rule = { pattern, segments, types };
    if (existing === -1) this.keyRules.push(rule);
    else this.keyRules[existing] = rule;
    return this;
  }

  removeKey(pattern) {
    const before = this.keyRules.length;
    this.keyRules = this.keyRules.filter((rule) => rule.pattern !== pattern);
    return this.keyRules.length !== before;
  }

  keySchemas() {
    return this.keyRules.map((rule) => rule.pattern);
  }

  checkKey(key, namespace = null) {
    if (this.keyRules.length === 0) return key;
    const parts = key.split('/');
    for (const rule of this.keyRules) {
      if (rule.segments.length !== parts.length) continue;
      const bound = {};
      let matches = true;
      for (let index = 0; index < rule.segments.length; index += 1) {
        const segment = rule.segments[index];
        if (segment.startsWith(':')) bound[segment.slice(1)] = parts[index];
        else if (segment !== parts[index]) {
          matches = false;
          break;
        }
      }
      if (!matches) continue;
      for (const [name, segment] of Object.entries(bound)) {
        const type = rule.types[name];
        const problem = type instanceof RegExp ? (type.test(segment) ? null : 'must match its pattern') : KEY_TYPES[type](segment);
        if (problem !== null) {
          const where = namespace === null ? `"${key}"` : `"${namespace}/${key}"`;
          throw new InvalidKeyError(`Key ${where} does not match "${rule.pattern}": :${name} ${problem}`, {
            key,
            namespace,
            pattern: rule.pattern,
            segment: name,
            problem
          });
        }
      }
    }
    return key;
  }

  define(pattern, validator) {
    if (typeof pattern !== 'string' || pattern.length === 0) {
      throw new ValidationError('Schema pattern must be a non-empty string such as "user:*"');
    }
    if (typeof validator !== 'function') {
      throw new ValidationError('Schema validator must be a function created with Qeed.validators');
    }
    this.rules = this.rules.filter((rule) => rule.pattern !== pattern);
    this.rules.push({ pattern, validator });
    return this;
  }

  remove(pattern) {
    const before = this.rules.length;
    this.rules = this.rules.filter((rule) => rule.pattern !== pattern);
    return this.rules.length !== before;
  }

  clear() {
    this.rules = [];
    return this;
  }

  rulesFor(key) {
    return this.rules.filter((rule) => matchGlob(rule.pattern, key));
  }

  check(key, value, namespace = null) {
    this.checkKey(key, namespace);
    const rules = this.rulesFor(key);
    if (rules.length === 0) return value;
    for (const rule of rules) {
      const problem = rule.validator(value, '');
      if (problem !== null) {
        const where = namespace === null ? `key "${key}"` : `key "${namespace}/${key}"`;
        throw new ValidationError(`Value for ${where} does not match "${rule.pattern}": ${problem}`, {
          key,
          namespace,
          pattern: rule.pattern,
          problem
        });
      }
    }
    return value;
  }

  get patterns() {
    return this.rules.map((rule) => rule.pattern);
  }
}

module.exports = { Schema, validators: v, describe, MAX_DEPTH };
