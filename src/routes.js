'use strict';

const { ValidationError } = require('./core/errors');

function createRoutes(db, options = {}) {
  if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
    throw new ValidationError('createRoutes needs an open qeed handle');
  }
  const resource = options.resource === undefined ? 'items' : options.resource;
  if (typeof resource !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(resource)) {
    throw new ValidationError('A resource name must be 1-64 characters of letters, digits, underscore or hyphen');
  }
  const basePath = options.basePath === undefined ? `/${resource}` : options.basePath;
  if (typeof basePath !== 'string' || !basePath.startsWith('/') || basePath.endsWith('/')) {
    throw new ValidationError('A base path must start with a slash and must not end with one');
  }
  const configured = options.namespace;
  if (configured !== undefined && (typeof configured !== 'string' || configured.length === 0)) {
    throw new ValidationError('Routes namespace must be a non-empty string');
  }
  const scope = configured === undefined ? {} : { namespace: configured };
  const segments = basePath.slice(1).split('/');

  const notFound = { status: 404, body: { error: 'not found' } };
  const badRequest = (message) => ({ status: 400, body: { error: message } });

  const handlers = {
    read(request) {
      const { params = {} } = request || {};
      if (typeof params.key !== 'string' || params.key.length === 0) return badRequest('a key is required');
      const found = db.get(params.key, scope);
      if (found === undefined) return notFound;
      return { status: 200, body: { key: params.key, value: found } };
    },

    list(request) {
      const { query = {} } = request || {};
      const limit = query && query.limit === undefined ? 100 : Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return badRequest('limit must be a whole number from 1 to 1000');
      const listOptions = { ...scope, limit };
      if (query && typeof query.prefix === 'string') listOptions.prefix = query.prefix;
      const items = db.keys(listOptions).map((key) => ({ key, value: db.get(key, scope) }));
      return { status: 200, body: { items } };
    },

    write(request) {
      const { params = {}, body } = request || {};
      if (typeof params.key !== 'string' || params.key.length === 0) return badRequest('a key is required');
      if (body === undefined) return badRequest('a request body is required');
      const existed = db.get(params.key, scope) !== undefined;
      db.set(params.key, body, scope);
      return { status: existed ? 200 : 201, body: { key: params.key, value: body } };
    },

    remove(request) {
      const { params = {} } = request || {};
      if (typeof params.key !== 'string' || params.key.length === 0) return badRequest('a key is required');
      if (!db.delete(params.key, scope)) return notFound;
      return { status: 204, body: null };
    }
  };

  const routes = [
    { method: 'GET', path: basePath, handler: handlers.list },
    { method: 'GET', path: `${basePath}/:key`, handler: handlers.read },
    { method: 'PUT', path: `${basePath}/:key`, handler: handlers.write },
    { method: 'DELETE', path: `${basePath}/:key`, handler: handlers.remove }
  ];

  return {
    routes,

    match(method, path) {
      if (typeof method !== 'string' || typeof path !== 'string') return null;
      const parts = path.split('?')[0].split('/').filter((part) => part.length > 0);
      for (const route of routes) {
        if (route.method !== method.toUpperCase()) continue;
        const expected = route.path.slice(1).split('/');
        if (expected.length !== parts.length) continue;
        const params = {};
        let matched = true;
        for (let index = 0; index < expected.length; index += 1) {
          const piece = expected[index];
          if (piece.startsWith(':')) {
            if (parts[index].length === 0) {
              matched = false;
              break;
            }
            try {
              params[piece.slice(1)] = decodeURIComponent(parts[index]);
            } catch (error) {
              matched = false;
              break;
            }
            continue;
          }
          if (piece !== parts[index]) {
            matched = false;
            break;
          }
        }
        if (matched) return { handler: route.handler, params, path: route.path };
      }
      return null;
    },

    basePath
  };
}

module.exports = { createRoutes };
