# Qeed

[Documentation](https://mr-na3san.github.io/qeed-docs/) | [Source](https://github.com/mr-na3san/qeed) | [npm](https://www.npmjs.com/package/@na3san/qeed)

A synchronous key-value store for Node.js, built on SQLite. One file, no server, no build step. Values are JSON or Buffers, every read is TTL aware, and every write is a prepared statement.

Qeed is built and maintained by **Mr. Na3san**.

```js
const Qeed = require('@na3san/qeed');

const db = new Qeed('app.sqlite', { namespace: 'app' });

db.set('user:1', { name: 'Ada', visits: 1 });
db.get('user:1');            // { name: 'Ada', visits: 1 }
db.inc('visits');            // 1
db.query().where('name', 'Ada').first();
```

## Install

```bash
npm install @na3san/qeed
```

Requires Node.js 22 or newer. The only runtime dependency is `better-sqlite3` 13, which is built on N-API, so one prebuilt binary works across Node versions and platforms.

## Quick start

```js
const Qeed = require('@na3san/qeed');

const db = new Qeed('data.sqlite', {
  namespace: 'default',
  maxValueSize: 1024 * 1024,
  cacheEntries: 1000,
  sweeperInterval: 60_000
});

db.set('config', { theme: 'dark', locale: 'ar' });
db.set('session:42', { userId: 42 }, { ttl: 60_000 });

console.log(db.get('config'));      // { theme: 'dark', locale: 'ar' }
console.log(db.has('session:42'));  // true
console.log(db.keys());             // [ 'config', 'session:42' ]

db.close();
```

From ESM the same file works, because the package is CommonJS with an exports map:

```js
import Qeed from '@na3san/qeed';
```

## How it works

Every row lives in one table:

| column | meaning |
| --- | --- |
| `namespace` | logical partition, part of the primary key |
| `key` | string key, part of the primary key |
| `value` | encoded bytes: JSON text or a raw Buffer |
| `type` | `json` or `buffer` |
| `meta` | optional small JSON object attached on write |
| `expires_at` | epoch milliseconds, or `NULL` |
| `created_at`, `updated_at` | epoch milliseconds |

The primary key is `(namespace, key)`, and `expires_at` is indexed so the sweeper stays cheap. A `qeed_meta` table stores the schema version, so later releases can migrate an existing file in place.

The database runs with `journal_mode = WAL`, `synchronous = NORMAL`, a configurable `busy_timeout` and a configurable `cache_size`.

## Values

Qeed stores any JSON serialisable value, plus `Buffer` instances.

```js
db.set('object', { nested: { list: [1, 2, 3] } });
db.set('array', [1, 'two', true, null]);
db.set('number', 42);
db.set('binary', Buffer.from('raw bytes'));

Buffer.isBuffer(db.get('binary')); // true
```

Values come back as ordinary objects with `Object.prototype` as their prototype. Input is checked on write, and rows are sanitised again on read so a file edited by another program cannot inject `__proto__`, `constructor` or `prototype` into your objects.

Values that JSON cannot represent are refused instead of being stored as `null` or dropped: `NaN`, `Infinity`, `-Infinity`, `undefined`, functions, symbols, BigInts, invalid `Date`s, circular references and nesting deeper than 64 levels all throw `InvalidValueError`. `Date` objects are stored as ISO strings, which is what JSON does with them.

Default maximum value size is 1 MB (`maxValueSize`). The limit applies to the encoded bytes.

## Namespaces

A default namespace is set in the constructor. Every method accepts `{ namespace }` to override it for one call.

```js
const db = new Qeed('app.sqlite', { namespace: 'prod' });

db.set('flag', true);                                  // prod
db.set('flag', false, { namespace: 'staging' });       // staging
db.get('flag', { namespace: 'staging' });              // false
db.keys({ namespace: 'staging' });                     // [ 'flag' ]
```

Namespace names are 1-64 characters of letters, digits, dot, colon, underscore or hyphen, starting with a letter or digit.

## TTL and expiry

Pass `ttl` in milliseconds. Reads filter expired rows, and a background sweeper removes them on an interval.

```js
db.set('otp', '123456', { ttl: 5 * 60_000 });
db.set('otp', '123456', { ttl: 300_000 });

db.on('expire', ({ keys, count }) => console.log('gone', keys, count));
```

Rules:

- `set` without `ttl` clears any existing expiry.
- `update`, `merge`, `inc`, `dec` and `push` keep the existing expiry unless you pass a new `ttl`; `pull` ignores `ttl`.
- Expired rows are invisible to `get`, `has`, `keys`, `values`, `entries`, `random`, `query()` and `stats().keys`.
- `stats().expired` counts rows that are past their expiry but not yet swept.
- Set `autoSweep: false` to run `db.database.sweep()` yourself, or `sweeperInterval: 0` for no sweeper at all.

## API

### `new Qeed(file?, options?)`

`file` defaults to `':memory:'`. Options:

| option | default | meaning |
| --- | --- | --- |
| `namespace` | `'default'` | default namespace |
| `maxValueSize` | `1048576` | maximum encoded value size in bytes |
| `cacheEntries` | `1000` | read cache entries, `0` disables it |
| `cacheEnabled` | `true` | turn the read cache off without resizing |
| `busyTimeout` | `5000` | SQLite busy timeout in ms |
| `sqliteCacheSize` | `-2000` | SQLite `cache_size` pragma |
| `journalMode` | `'wal'` | `wal`, `delete`, `truncate` or `persist` |
| `synchronous` | `'normal'` | `off`, `normal`, `full` or `extra` |
| `sweeperInterval` | `60000` | expiry sweep interval in ms |
| `autoSweep` | `true` | run the sweeper |
| `readonly` | `false` | open the file read-only |
| `fileMustExist` | `false` | fail when the file is missing |

Unknown options are rejected instead of ignored.

Handles opened on the same file inside one process each keep their own read cache with their own size, and they share invalidation, so a write through one handle is visible through another.

### `set(key, value, options?)`

Stores a value. Returns `{ key, namespace, created, expiresAt, updatedAt }`.

### `get(key, options?)`

Returns the value, or `undefined` when the key is missing or expired.

### `has(key, options?)`

Returns a boolean without decoding the value.

### `delete(key, options?)`

Removes a key. Returns `true` when a row was deleted.

### `clear(options?)`

Removes every key in the current namespace and returns the count. `clear({ namespace })` targets another namespace; `clear({ all: true })` empties the database.

### `ensure(key, defaultValue, options?)`

Returns the existing value, or writes and returns the default when the key is missing.

### `update(key, value, options?)`

Replaces the value of an existing key. Returns `false` when the key does not exist.

### `merge(key, partial, options?)`

Deep merges a plain object over the stored value and returns the result. Objects merge recursively, arrays are replaced, and the merge always builds fresh objects. Creates the key when missing.

### `inc(key, amount = 1)` / `dec(key, amount = 1)`

Atomic numeric increments inside the current write. Missing keys start at `0`. Throws `InvalidValueError` when the stored value is not a number. The read and the write are one statement pair inside this process; across processes the counter is read-modify-write, which is why Qeed stays a one-writer-process library.

### `push(key, values)` / `pull(key, target)`

Array helpers. `push` appends a value or the items of an array and returns the new length. `pull` removes items by deep equality, or by a predicate function, and returns the new length.

### `keys`, `values`, `entries`, `random`

```js
db.keys({ prefix: 'user:', limit: 100, offset: 0 });
db.values();                       // [ value, ... ] ordered by key
db.entries();                      // [ [key, value], ... ]
db.random();                       // { key, value } or undefined
```

### `stats(options?)`

Returns key counts, byte counts, expired-but-unswept rows, namespace breakdown, schema version, cache counters and operation metrics. Pass `{ namespace }` to scope the key, byte and timestamp numbers to one namespace.

### `optimize()` / `vacuum()`

`optimize` runs SQLite's `PRAGMA optimize` and truncates the WAL. `vacuum` rebuilds the file.

## Query builder

`db.query()` filters, sorts and projects stored values without loading the whole namespace into memory. Filtering and sorting run in SQLite against `json_extract`, so a query on 100k rows stays fast.

```js
db.query()
  .where('age', 'gte', 18)          // operator form
  .where('active', true)            // equality shorthand
  .orWhere('role', 'admin')
  .prefix('user:')
  .sort('age', 'desc')
  .limit(20)
  .offset(0)
  .get();                            // [ { key, value }, ... ]
```

| method | meaning |
| --- | --- |
| `where(field, op, value)` | adds a condition, ANDed with the current group |
| `orWhere(field, op, value)` | starts a new OR group |
| `prefix(value)` | key starts with this string |
| `sort(field, direction)` | `asc` or `desc`, on `key`, `createdAt`, `updatedAt`, `expiresAt` or a value field |
| `limit(n)` / `offset(n)` | pagination, default limit 100, maximum 10000 |
| `select(...fields)` | returns `{ key, name, age }` style rows |
| `pluck(field)` | projects every row down to one field, chain it with `get()` or `first()` |
| `get()` | every matching row |
| `first()` | the first row, or `undefined` |
| `count()` | number of matches, ignoring limit and offset |
| `exists()` | `true` when at least one row matches |

Operators: `=`, `!=`, `>`, `>=`, `<`, `<=` and the names `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `between`, `like`, `isNull`, `notNull`.

```js
db.query().where('tags', 'in', ['math', 'kernel']);
db.query().where('score', 'between', [100, 200]);
db.query().where('name', 'like', 'Ada%');
db.query().where('deletedAt', 'isNull');
db.query().sort('profile.city').pluck('name');
```

Field names are whitelisted identifiers with dot paths, so a field name can never become SQL. Values are always bound as parameters, and comparison values must be strings, finite numbers, booleans or null.

Two rules keep the generated SQL inside SQLite's limits: `in` accepts at most 30,000 values, and `null` is compared with `isNull` / `notNull` rather than `eq` / `ne`.

`select('meta')` returns the small JSON object passed as `set(key, value, { meta })`, which is handy for tagging rows without touching the value itself.

## Transactions

```js
db.transaction(() => {
  db.dec('account:a', 100);
  db.inc('account:b', 100);
});
```

The callback runs inside one SQLite transaction. If it throws, every write inside it rolls back and the error propagates unchanged. Nested calls use savepoints, so an inner failure rolls back only the inner writes.

Qeed is synchronous, so `transaction` rejects an `async` callback, and a callback that returns a promise, with a `TransactionError`. If you need async work, do it outside the transaction.

```js
await prepareData();
db.transaction(() => db.set('ready', true));
```

## Backup, restore, export, import

```js
const copy = db.backup('backups/app.sqlite');
copy.verified;   // true, after opening the copy and running integrity_check

db.restore('backups/app.sqlite');

const dump = db.export('dumps/app.ndjson');
db.import('dumps/app.ndjson');
```

- `backup(destination, { overwrite })` uses `VACUUM INTO`, then opens the copy, runs `PRAGMA integrity_check` and confirms the Qeed table exists. A copy that fails verification is deleted and reported as a `BackupError`.
- `restore(source)` verifies the file the same way, then swaps it in and reopens the handle. The cache is cleared.
- `export(destination, { namespace, prefix, overwrite })` streams NDJSON, one JSON object per row, with keyset pagination so memory stays flat on large datasets.
- `import(source, { namespace, overwrite })` applies the whole file in one transaction. A malformed line rolls back the entire import. Rows that already expired are skipped. `overwrite: false` keeps existing keys and counts them as skipped.

Neither in-memory databases nor `restore` on them is supported, because there is no file to write or replace.

## Events and watchers

```js
db.on('set', ({ key, value, created }) => {});
db.on('delete', ({ key }) => {});
db.on('clear', ({ namespace, count }) => {});
db.on('expire', ({ keys, count }) => {});
db.on('backup', report => {});
db.on('restore', report => {});
db.on('export', report => {});
db.on('import', report => {});
db.on('error', error => {});

db.off('set', listener);
db.once('set', listener);

const unwatch = db.watch('user:*', ({ key, namespace }) => {});
unwatch();
```

`watch(pattern, listener, { namespace })` is sugar over the `set` and `delete` events, filtered by a glob on the key (`*` matches any run of characters, `?` matches one). Patterns are matched in linear time, so a pattern full of wildcards cannot stall a write, and patterns are capped at 1024 characters. It returns a function that stops the watch.

A listener that throws never breaks a write: the error goes to `error` listeners if any exist, and is otherwise dropped. An `error` listener that throws is dropped the same way. Watchers are not persisted, and they see writes made by any handle on the same process, not by other processes.

## Errors

```js
const { QeedError, InvalidKeyError } = Qeed.errors;

try {
  db.set('', 1);
} catch (error) {
  error.name;    // 'InvalidKeyError'
  error.code;    // 'QEED_INVALID_KEY'
  error.message; // 'Key must not be empty'
}
```

| class | code |
| --- | --- |
| `QeedError` | `QEED_ERROR`, `QEED_CLOSED`, `QEED_READONLY`, `QEED_SCHEMA`, `QEED_OPEN`, `QEED_BUSY`, `QEED_WRITE`, `QEED_CORRUPT` |
| `InvalidKeyError` | `QEED_INVALID_KEY` |
| `InvalidValueError` | `QEED_INVALID_VALUE` |
| `ValidationError` | `QEED_VALIDATION` |
| `TransactionError` | `QEED_TRANSACTION` |
| `QueryError` | `QEED_QUERY` |
| `BackupError` | `QEED_BACKUP` |
| `CacheError` | `QEED_CACHE` |

Messages describe the problem in terms of the call you made. They never include file paths, SQL text or SQLite internals. Every error has `toJSON()` for logging.

## Security

Qeed's guarantees:

- Every statement is prepared once and values are always bound. No SQL is built from user input.
- Query field names and sort fields are matched against a whitelist pattern, and dot paths are checked segment by segment.
- `__proto__`, `constructor` and `prototype` are rejected at any depth on write, in keys and in merged objects.
- Rows are sanitised again on read, so a tampered or hand-edited file cannot pollute a prototype. Values come back as plain objects, never null-prototype objects and never live references into the database.
- Deep merge always builds fresh objects; it never writes into the object you passed in.
- Namespaces and keys are validated before they reach SQLite, including NUL bytes in keys and namespace character rules.
- Prefix filters (`keys`, `values`, `entries`, `query().prefix()`, `export`) match literally and case sensitively: `prefix: 'a'` never returns `A`, and a `*`, `?` or `[` in a prefix is matched as that character.
- A file whose `qeed` table has triggers is refused with `QEED_SCHEMA`, because a trigger rewrites rows behind the library and a cached read would no longer match the file.
- Every failure inside SQLite is translated: a locked file raises `QEED_BUSY`, a constraint raises `QEED_WRITE`, a corrupt file raises `QEED_CORRUPT`, and none of them leak a driver class or message.
- Backups are verified by opening the copy and running `PRAGMA integrity_check` before the backup counts as successful. Restore verifies its source the same way.
- Error messages contain no file paths or SQL.

What Qeed does not do:

- It does not encrypt the database file, and it does not protect data at rest. Use full-disk encryption or SQLCipher if you need that.
- It does not authenticate or authorise callers. Anyone who can call the API can read and write every namespace.
- It does not defend against a malicious process that already has write access to the file or the Node process. It defends against malformed data and injected values, not against an attacker with your file permissions.
- It is not a multi-process server. WAL allows several readers, but Qeed is designed for one writer process per file.
- It does not sandbox values: a value can be up to `maxValueSize` bytes, and a deeply nested value is rejected past 64 levels.
- It does not protect against SQLite CVEs or better-sqlite3 bugs; keep dependencies patched.
- It does not redact data you store. If you store secrets, they are in the file in plain text.

## Performance

`npm run bench` on 100,000 keys of about 200 bytes each, Node 22, better-sqlite3 13.2.0, SQLite 3.54, one core of a shared container. Median of three runs:

```
set (one by one)               100000 ops     2413.6 ms       41433 ops/s
set (single transaction)       100000 ops     1359.7 ms       73545 ops/s
get (sequential keys)          100000 ops     1290.1 ms       77513 ops/s
get (uncached, scattered)       20000 ops      181.9 ms      109937 ops/s
has                             20000 ops      263.1 ms       76023 ops/s
query where + limit 1000         1000 ops        5.1 ms      194917 ops/s
query count (2 filters)          5100 ops       54.7 ms       93224 ops/s
query sort + project              100 ops       51.0 ms        1959 ops/s
query prefix count               1111 ops        0.4 ms     2823660 ops/s
keys (full scan)               100000 ops      228.9 ms      436840 ops/s
export NDJSON                  100000 ops      407.4 ms      245460 ops/s
```

Numbers move with the machine, the value size and the number of keys. `set` in one transaction is roughly twice as fast as one write per key, which is the usual SQLite trade. The two `query` rows that finish in a few milliseconds are dominated by timer noise; loop them if you need a stable figure.

## TypeScript

`types/index.d.ts` ships with the package and covers every method, option object and event payload.

```ts
import Qeed = require('@na3san/qeed');

const db = new Qeed('app.sqlite');
interface User { name: string; visits: number }

db.set<User>('user:1', { name: 'Ada', visits: 0 });
const user = db.get<User>('user:1');
```

## Examples

Run any example directly:

```bash
node examples/basic.js
node examples/ttl.js
node examples/query.js
node examples/backup.js
```

## Tests

```bash
npm test        # node --test
npm run bench   # 100k key benchmark
```

## License

MIT. Copyright (c) 2026 Mr. Na3san.
