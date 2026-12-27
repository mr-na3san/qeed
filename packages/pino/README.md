# @na3san/qeed-pino

A [pino](https://getpino.io) transport and stream that write log lines into a [Qeed](https://www.npmjs.com/package/@na3san/qeed) file, so the logs live in the same SQLite file as the rest of an application and can be queried like any other row.

```bash
npm install @na3san/qeed-pino pino @na3san/qeed
```

As a transport, which pino runs in its own worker:

```js
const pino = require('pino');

const logger = pino({
  transport: { target: '@na3san/qeed-pino', options: { file: 'logs.qeed', ttlMs: 7 * 24 * 60 * 60 * 1000 } }
});
logger.info({ user: 7 }, 'signed in');
```

As a stream, for the handle in the application's own process:

```js
const Qeed = require('@na3san/qeed');
const { createStream } = require('@na3san/qeed-pino');

const db = new Qeed('app.sqlite');
const logger = pino({ level: 'info' }, createStream({ db, namespace: 'logs' }));
```

## What it does

Each line pino writes becomes one row in a namespace, keyed `log:<time>:<sequence>` so the keys sort in arrival order and a time range is a key range. A chunk carrying several lines is split, because pino's worker does batch lines into one write.

| option | default | what it does |
| --- | --- | --- |
| `db` | none | a Qeed handle owned by the caller. When one is passed, the transport never opens or closes it. |
| `file` | `logs.qeed` | the file to open when no handle is passed. |
| `namespace` | `logs` | the Qeed namespace the lines land in. |
| `keyPrefix` | `log:` | the prefix of every key. |
| `ttlMs` | none | a retention window in milliseconds, applied to every row, so the file keeps the last N minutes rather than everything ever written. |
| `preset`, `compression`, `encryptionKey`, `cacheEnabled` | none | passed to the handle the transport opens, and ignored when `db` is passed. |

A line that is not JSON is kept as `{ msg: line }` rather than dropped, so a stray write is still visible.

## TypeScript

The package ships its own declarations in `index.d.ts`, so no `@types` package is needed: `createTransport`, `createStream` and `createWriter` are typed, with the options they accept and the writer they return.

## Querying what was logged

The rows land in the `logs` namespace, so a handle opened on the same file reads them by naming that namespace, or by opening the handle with it: `new Qeed('logs.qeed', { namespace: 'logs' })`. Without it the builder reads the handle's own namespace, which is `default`, and finds nothing.

```js
db.query({ namespace: 'logs' }).where('level', 'gte', 40).limit(20).get();          // warnings and errors
db.query({ namespace: 'logs' }).where('err.message', 'contains', 'timeout').get();  // one failure mode
db.keys({ namespace: 'logs', prefix: 'log:01798' });                                // one time range
```

## The honest limits

- A write per line is a transaction per line. That is fine for application logs at a modest rate and the wrong tool for a hot loop: batch with `mset` yourself, or raise the level.
- There is no rotation of its own beyond `ttlMs`. For a hard cap, run `qeed maintain` on a schedule, or use a dedicated log file per service and let the retention window bound it.
- The transport opens the file in its worker process. Two processes writing the same file is supported by the store, but the retention sweep is not a coordination point: each process only applies the ttl to the rows it writes.
- `flushSync` is a no-op, because every write is already committed when `write` returns.

## Changes

**0.1.6** - documentation and packaging only, no code change. The query examples name the `logs` namespace the transport writes into, so they return the rows they claim instead of reading the handle's `default` namespace and finding nothing. The package ships its own TypeScript declarations and the MIT licence file.

**0.1.5** - a line split across two chunks is held until its newline arrives, including a multi-byte character split across chunks, and a trailing line is written when the stream closes.

**0.1.4** - each writer carries a random id in its record key, so two streams writing in the same millisecond no longer overwrite each other.

## Tests

```bash
npm test
```

The suite runs against the real `pino` package: a logger writing through the stream, the transport driven directly, a chunk carrying two lines, key order, a line that is not JSON, a retention ttl, a handle passed in never being closed, the default file, and a namespace keeping the logs apart. One test drives pino's own transport worker end to end and reads the rows back.
