'use strict';

const crypto = require('node:crypto');
const { ValidationError } = require('./core/errors');

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateName(name) {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new ValidationError('A flag name must be 1-128 characters of letters, digits, dot, colon, underscore or hyphen');
  }
  return name;
}

function validateDefinition(definition) {
  if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new ValidationError('A flag definition must be an object');
  }
  const known = ['default', 'overrides', 'rollout'];
  for (const key of Object.keys(definition)) {
    if (!known.includes(key)) throw new ValidationError(`Unknown flag field: ${key}`);
  }
  if (definition.default !== undefined && typeof definition.default !== 'boolean') {
    throw new ValidationError('A flag default must be a boolean');
  }
  const result = { default: definition.default === true };
  if (definition.overrides !== undefined) {
    if (definition.overrides === null || typeof definition.overrides !== 'object' || Array.isArray(definition.overrides)) {
      throw new ValidationError('Flag overrides must be an object of environment to boolean');
    }
    result.overrides = {};
    for (const [environment, value] of Object.entries(definition.overrides)) {
      if (typeof value !== 'boolean') throw new ValidationError(`Override for ${environment} must be a boolean`);
      result.overrides[environment] = value;
    }
  }
  if (definition.rollout !== undefined) {
    const rollout = definition.rollout;
    if (!Number.isInteger(rollout) || rollout < 0 || rollout > 100) {
      throw new ValidationError('Flag rollout must be a whole number from 0 to 100');
    }
    result.rollout = rollout;
  }
  return result;
}

function bucket(name, subject) {
  const digest = crypto.createHash('sha1').update(`${name}\u0000${subject}`).digest();
  return digest.readUInt32BE(0) % 100;
}

function createFlags(db, options = {}) {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new ValidationError('createFlags needs an open qeed handle');
  }
  const namespace = options.namespace === undefined ? 'flags' : options.namespace;
  if (typeof namespace !== 'string' || namespace.length === 0) throw new ValidationError('Flag namespace must be a non-empty string');
  const environment = options.environment === undefined ? 'default' : options.environment;
  if (typeof environment !== 'string' || environment.length === 0) throw new ValidationError('Flag environment must be a non-empty string');
  const definitionKey = (name) => `flag:${name}`;
  const killKey = (name) => `kill:${name}`;

  const read = (name) => {
    const stored = db.get(definitionKey(name), { namespace });
    if (stored === undefined || stored === null) return null;
    return validateDefinition(stored);
  };

  const flags = {
    define(name, definition) {
      validateName(name);
      const clean = validateDefinition(definition);
      db.set(definitionKey(name), clean, { namespace });
      return { ...clean };
    },

    read(name) {
      validateName(name);
      const stored = read(name);
      return stored === null ? null : { ...stored };
    },

    forget(name) {
      validateName(name);
      return db.delete(definitionKey(name), { namespace });
    },

    names() {
      const prefix = 'flag:';
      return db
        .keys({ namespace, limit: Number.MAX_SAFE_INTEGER })
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length))
        .sort();
    },

    kill(name) {
      validateName(name);
      if (read(name) === null) throw new ValidationError(`No flag named ${name}`);
      db.set(killKey(name), true, { namespace });
      return true;
    },

    restore(name) {
      validateName(name);
      if (read(name) === null) throw new ValidationError(`No flag named ${name}`);
      return db.delete(killKey(name), { namespace });
    },

    killed(name) {
      validateName(name);
      return db.get(killKey(name), { namespace }) === true;
    },

    enabled(name, subject) {
      validateName(name);
      const definition = read(name);
      if (definition === null) throw new ValidationError(`No flag named ${name}`);
      if (db.get(killKey(name), { namespace }) === true) return false;
      if (definition.overrides && Object.prototype.hasOwnProperty.call(definition.overrides, environment)) {
        return definition.overrides[environment];
      }
      if (definition.rollout !== undefined) {
        if (definition.rollout === 0) return false;
        if (definition.rollout === 100) return true;
        if (typeof subject !== 'string' || subject.length === 0) {
          throw new ValidationError(`Flag ${name} has a percentage rollout, so it needs a subject`);
        }
        return bucket(name, subject) < definition.rollout;
      }
      return definition.default;
    },

    all(subject) {
      const result = {};
      for (const name of flags.names()) result[name] = flags.enabled(name, subject);
      return result;
    },

    onChange(listener) {
      if (typeof listener !== 'function') throw new ValidationError('onChange needs a function');
      const handler = (payload) => {
        if (payload && payload.namespace !== namespace) return;
        if (!payload || typeof payload.key !== 'string') return;
        if (!payload.key.startsWith('flag:') && !payload.key.startsWith('kill:')) return;
        listener({ name: payload.key.slice(payload.key.indexOf(':') + 1), killed: payload.key.startsWith('kill:') });
      };
      db.events.on('set', handler);
      db.events.on('delete', handler);
      return () => {
        db.events.off('set', handler);
        db.events.off('delete', handler);
      };
    }
  };

  return flags;
}

module.exports = { createFlags };
