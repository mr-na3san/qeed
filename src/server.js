'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { ServerError, ValidationError, QeedError } = require('./core/errors');

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const STATUS = {
  QEED_VALIDATION: 400,
  QEED_INVALID_KEY: 400,
  QEED_INVALID_VALUE: 400,
  QEED_QUERY: 400,
  QEED_LOCK: 409,
  QEED_BUSY: 409,
  QEED_READONLY: 403,
  QEED_DECRYPT: 422,
  QEED_SEARCH: 400,
  QEED_UNSUPPORTED: 400,
  QEED_CLOSED: 503,
  QEED_SCHEMA: 500,
  QEED_INTEGRITY: 500,
  QEED_CORRUPT: 500,
  QEED_BACKUP: 500
};

function decodeKey(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ValidationError('The key is not valid percent-encoding');
  }
}

function statusFor(error) {
  if (error instanceof ValidationError) return 400;
  return STATUS[error && error.code] || 500;
}

function send(response, status, payload, extraHeaders = null) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  };
  if (extraHeaders !== null) Object.assign(headers, extraHeaders);
  response.writeHead(status, headers);
  response.end(body);
}

function sendError(response, error) {
  const status = statusFor(error);
  const payload = { error: { code: error && error.code ? error.code : 'QEED_ERROR', message: status === 500 && !(error instanceof QeedError) ? 'Internal error' : String(error && error.message ? error.message : error) } };
  send(response, status, payload);
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new QeedError(`Request body exceeds ${limit} bytes`, 'QEED_PAYLOAD'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (size === 0) {
        resolve(undefined);
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new ValidationError('Request body must be JSON'));
      }
    });
    request.on('error', () => reject(new ValidationError('Request body could not be read')));
  });
}

function tokenMatches(expected, received) {
  if (typeof received !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function namespaceOf(store, url, body) {
  if (body && typeof body === 'object' && typeof body.namespace === 'string') return body.namespace;
  const fromQuery = url.searchParams.get('namespace');
  if (fromQuery !== null) return fromQuery;
  return undefined;
}

function createServer(store, options = {}) {
  const host = options.host === undefined ? '127.0.0.1' : String(options.host);
  const port = options.port === undefined ? 0 : Number(options.port);
  const token = options.token === undefined || options.token === null ? null : String(options.token);
  const allowUnauthenticated = options.allowUnauthenticated === true;
  const maxBodyBytes = options.maxBodyBytes === undefined ? store.options.maxValueSize + 65_536 : options.maxBodyBytes;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new ServerError('port must be an integer between 0 and 65535');
  if (token !== null && token.length < 16) throw new ServerError('token must be at least 16 characters');
  if (!LOOPBACK.has(host) && token === null && !allowUnauthenticated) {
    throw new ServerError('Refusing to listen on a public address without a token; pass a token or allowUnauthenticated: true');
  }

  const handler = async (request, response) => {
    const url = new URL(request.url, 'http://qeed.local');
    const path = url.pathname;
    if (token !== null) {
      const header = request.headers.authorization || '';
      const received = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!tokenMatches(token, received)) {
        send(response, 401, { error: { code: 'QEED_UNAUTHORIZED', message: 'Missing or wrong bearer token' } });
        return;
      }
    }
    try {
      if (path === '/v1/health' && request.method === 'GET') {
        send(response, 200, { ok: true, version: store.constructor.version, namespace: store.namespace });
        return;
      }
      if (path === '/v1/stats' && request.method === 'GET') {
        const namespace = url.searchParams.get('namespace');
        const stats = store.stats(namespace === null ? {} : { namespace });
        const { file, ...safe } = stats;
        send(response, 200, safe);
        return;
      }
      if (path === '/v1/keys' && request.method === 'GET') {
        const query = { namespace: url.searchParams.get('namespace') || undefined };
        const prefix = url.searchParams.get('prefix');
        if (prefix !== null) query.prefix = prefix;
        const limit = url.searchParams.get('limit');
        if (limit !== null) {
          const parsed = Number(limit);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
            send(response, 400, { error: { code: 'QEED_VALIDATION', message: 'limit must be a whole number from 1 to 10000' } });
            return;
          }
          query.limit = parsed;
        }
        const offset = url.searchParams.get('offset');
        if (offset !== null) query.offset = Number(offset);
        send(response, 200, { keys: store.keys(query) });
        return;
      }
      if (path === '/v1/changes' && request.method === 'GET') {
        const since = Number(url.searchParams.get('since') || 0);
        const limit = url.searchParams.get('limit');
        if (limit !== null) {
          const parsed = Number(limit);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
            send(response, 400, { error: { code: 'QEED_VALIDATION', message: 'limit must be a whole number from 1 to 10000' } });
            return;
          }
        }
        send(response, 200, { changes: store.changes(limit === null ? { since } : { since, limit: Number(limit) }) });
        return;
      }
      if (path === '/v1/mget' && request.method === 'POST') {
        const body = await readBody(request, maxBodyBytes);
        if (!body || !Array.isArray(body.keys)) throw new ValidationError('mget needs a keys array');
        send(response, 200, { values: store.mget(body.keys, { namespace: namespaceOf(store, url, body) }) });
        return;
      }
      if (path === '/v1/mset' && request.method === 'POST') {
        const body = await readBody(request, maxBodyBytes);
        if (!body || body.entries === undefined) throw new ValidationError('mset needs an entries field');
        send(response, 200, { results: store.mset(body.entries, { namespace: namespaceOf(store, url, body) }) });
        return;
      }
      if (path === '/v1/search' && request.method === 'POST') {
        const body = await readBody(request, maxBodyBytes);
        if (!body || typeof body.q !== 'string') throw new ValidationError('search needs a q field');
        send(response, 200, { hits: store.search(body.q, { namespace: namespaceOf(store, url, body), limit: body.limit, offset: body.offset, withValues: body.withValues === true }) });
        return;
      }
      if (path === '/v1/verify' && request.method === 'POST') {
        const body = await readBody(request, maxBodyBytes);
        send(response, 200, store.verify(body && typeof body === 'object' ? body : {}));
        return;
      }
      if (path.startsWith('/v1/history/') && request.method === 'GET') {
        const key = decodeKey(path.slice('/v1/history/'.length));
        const limit = url.searchParams.get('limit');
        const namespace = url.searchParams.get('namespace');
        send(response, 200, { versions: store.history(key, { namespace: namespace || undefined, limit: limit === null ? undefined : Number(limit) }) });
        return;
      }
      if (path.startsWith('/v1/kv/')) {
        const key = decodeKey(path.slice('/v1/kv/'.length));
        if (key.length === 0) throw new ValidationError('A key is required');
        const namespace = url.searchParams.get('namespace') || undefined;
        if (request.method === 'GET') {
          const value = store.get(key, { namespace });
          if (value === undefined) {
            send(response, 404, { error: { code: 'QEED_NOT_FOUND', message: `No value for key "${key}"` } });
            return;
          }
          send(response, 200, { key, value });
          return;
        }
        if (request.method === 'PUT') {
          const body = await readBody(request, maxBodyBytes);
          const wrapped = body !== null && typeof body === 'object' && !Array.isArray(body) && Object.prototype.hasOwnProperty.call(body, 'value');
          const writeOptions = { namespace };
          if (wrapped) {
            if (body.ttl !== undefined) writeOptions.ttl = body.ttl;
            if (body.meta !== undefined) writeOptions.meta = body.meta;
            if (body.compress === true) writeOptions.compress = true;
          }
          send(response, 200, store.set(key, wrapped ? body.value : body, writeOptions));
          return;
        }
        if (request.method === 'POST') {
          const body = await readBody(request, maxBodyBytes);
          if (!body || typeof body.op !== 'string') throw new ValidationError('POST needs an op field');
          const opOptions = (keys) => {
            const built = { namespace };
            for (const name of keys) {
              if (body[name] !== undefined) built[name] = body[name];
            }
            return built;
          };
          let result;
          if (body.op === 'inc' || body.op === 'dec') {
            result = body.op === 'inc' ? store.inc(key, body.amount, opOptions(['ttl'])) : store.dec(key, body.amount, opOptions(['ttl']));
          } else if (body.op === 'push') {
            result = store.push(key, body.value, opOptions(['ttl']));
          } else if (body.op === 'pull') {
            result = store.pull(key, body.value, opOptions([]));
          } else if (body.op === 'merge') {
            result = store.merge(key, body.value, opOptions(['ttl']));
          } else if (body.op === 'setIf') {
            const expected = body.expected === undefined && body.missing === true ? require('./index').MISSING : body.expected;
            result = store.setIf(key, expected, body.value, opOptions(['ttl']));
          } else {
            throw new ValidationError(`Unsupported op "${body.op}"`);
          }
          send(response, 200, { result });
          return;
        }
        if (request.method === 'DELETE') {
          send(response, 200, { deleted: store.delete(key, { namespace }) });
          return;
        }
        response.writeHead(405, { allow: 'GET, PUT, POST, DELETE' });
        response.end();
        return;
      }
      send(response, 404, { error: { code: 'QEED_NO_ROUTE', message: 'No such endpoint' } });
    } catch (error) {
      if (error && error.code === 'QEED_PAYLOAD') {

        send(response, 413, { error: { code: 'QEED_PAYLOAD', message: error.message } }, { connection: 'close' });
        response.on('finish', () => request.destroy());
        return;
      }
      sendError(response, error);
    }
  };

  const server = http.createServer((request, response) => {
    handler(request, response).catch((error) => {
      try {
        sendError(response, error);
      } catch {
        response.destroy();
      }
    });
  });
  server.requestTimeout = options.timeoutMs === undefined ? 30_000 : options.timeoutMs;
  server.headersTimeout = server.requestTimeout + 5_000;
  const ready = new Promise((resolve, reject) => {
    server.once('listening', () => resolve(true));
    server.once('error', (error) => reject(new ServerError(`Server could not start: ${error && error.code ? error.code : 'error'}`)));
  });
  server.listen(port, host);

  return {
    ready() {
      return ready;
    },
    server,
    host,
    get port() {
      const address = server.address();
      return address && typeof address === 'object' ? address.port : port;
    },
    get url() {
      const address = server.address();
      const actual = address && typeof address === 'object' ? address.port : port;
      return `http://${host}:${actual}`;
    },
    address() {
      return server.address();
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve(true)));
    }
  };
}

module.exports = { createServer };
