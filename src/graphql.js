'use strict';

const { ValidationError } = require('./core/errors');

function createResolvers(db, options = {}) {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new ValidationError('createResolvers needs an open qeed handle');
  }
  const configured = options.namespace;
  if (configured !== undefined && (typeof configured !== 'string' || configured.length === 0)) {
    throw new ValidationError('Resolvers namespace must be a non-empty string');
  }

  const scope = (context) => {
    if (context && typeof context.namespace === 'string' && context.namespace.length > 0) return { namespace: context.namespace };
    return configured === undefined ? {} : { namespace: configured };
  };

  const keyOf = (args) => {
    if (args === null || typeof args !== 'object' || typeof args.key !== 'string' || args.key.length === 0) {
      throw new ValidationError('A resolver needs args.key');
    }
    return args.key;
  };

  const limitOf = (args) => {
    if (args === null || typeof args !== 'object' || args.limit === undefined || args.limit === null) return 100;
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 1000) {
      throw new ValidationError('args.limit must be a whole number from 1 to 1000');
    }
    return args.limit;
  };

  const prefixOf = (args) => {
    if (args === null || typeof args !== 'object') return;
    if (args.prefix === undefined || args.prefix === null) return;
    if (typeof args.prefix !== 'string') throw new ValidationError('args.prefix must be a string');
  };

  return {
    Query: {
      get(parent, args, context) {
        const found = db.get(keyOf(args), scope(context));
        return found === undefined ? null : found;
      },

      list(parent, args, context) {
        const options2 = { ...scope(context), limit: limitOf(args) };
        prefixOf(args);
        if (args !== null && typeof args === 'object' && typeof args.prefix === 'string' && args.prefix.length > 0) options2.prefix = args.prefix;
        return db.keys(options2).map((key) => ({ key, value: db.get(key, scope(context)) }));
      },

      count(parent, args, context) {
        const options2 = scope(context);
        prefixOf(args);
        if (args !== null && typeof args === 'object' && typeof args.prefix === 'string' && args.prefix.length > 0) options2.prefix = args.prefix;
        return db.keys(options2).length;
      }
    },

    Mutation: {
      set(parent, args, context) {
        const key = keyOf(args);
        if (args.value === undefined) throw new ValidationError('Mutation.set needs args.value');
        db.set(key, args.value, scope(context));
        return { key, value: args.value };
      },

      delete(parent, args, context) {
        return db.delete(keyOf(args), scope(context));
      }
    }
  };
}

module.exports = { createResolvers };
