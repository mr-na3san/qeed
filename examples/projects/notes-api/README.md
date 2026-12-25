# notes api

A small notes service on Qeed, meant to be copied and changed rather than installed. It is a real project: an HTTP layer, a store, and tests that run against a temporary database file.

```bash
npm install
npm test
npm start          # http://127.0.0.1:3000, PORT and NOTES_FILE override
```

```bash
curl -s -X POST localhost:3000/notes -d '{"text":"buy milk"}'
curl -s localhost:3000/notes
curl -s -X POST localhost:3000/notes/note:1/done
curl -s 'localhost:3000/notes?open=1'
```

## What to change first

- `src/store.js` holds every Qeed call. The note shape, the sort and the `openOnly` filter are the parts you will want for your own data.
- `src/server.js` is a plain `node:http` server with no framework, so you can swap in Express or Fastify without unpicking anything.
- The store opens one handle per process. If you run more than one process against the same file, add `busyRetries` and `cacheConsistency: 'file'` to the options; the README of the library explains what those do.

## What it deliberately does not have

No authentication, no pagination beyond `limit`, no migrations. It is a starting point, not a framework.
