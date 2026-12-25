'use strict';

const http = require('node:http');
const { openStore } = require('./store');

function createServer(store) {
  return http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'GET' && url.pathname === '/notes') {
      return send(200, store.list({ openOnly: url.searchParams.get('open') === '1' }));
    }
    if (request.method === 'POST' && url.pathname === '/notes') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        try {
          send(201, { id: store.add(JSON.parse(body)) });
        } catch (error) {
          send(400, { error: error.message });
        }
      });
      return undefined;
    }
    const done = url.pathname.match(/^\/notes\/([^/]+)\/done$/);
    if (request.method === 'POST' && done) {
      return store.complete(decodeURIComponent(done[1])) ? send(200, { ok: true }) : send(404, { error: 'no such note' });
    }
    const one = url.pathname.match(/^\/notes\/([^/]+)$/);
    if (request.method === 'DELETE' && one) {
      return store.remove(decodeURIComponent(one[1])) ? send(200, { ok: true }) : send(404, { error: 'no such note' });
    }
    return send(404, { error: 'not found' });
  });
}

if (require.main === module) {
  const store = openStore(process.env.NOTES_FILE ?? 'notes.sqlite');
  const server = createServer(store);
  server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
    const address = server.address();
    process.stdout.write(`notes api on http://${address.address}:${address.port}\n`);
  });
  const stop = () => server.close(() => {
    store.close();
    process.exit(0);
  });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createServer };
