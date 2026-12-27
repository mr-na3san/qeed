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

That also installs the `qeed` command, which reads, writes, verifies and repairs a database from a shell.

Requires Node.js 22 or newer. The only runtime dependency is `better-sqlite3` 13, which is built on N-API, so one prebuilt binary works across Node versions and platforms. On an older Node.js, opening a database throws a `ValidationError` that names the requirement, rather than reaching the native binding and crashing the process.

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

```js no-run
import Qeed from '@na3san/qeed';
```

## Opening and closing handles

`db.close()` drops the handle's references to its prepared statements before it closes the file, so a handle that stays alive does not keep its statements alive, and closes the file. The statements themselves are freed by the garbage collector: better-sqlite3 13 has no `finalize()`, so their memory comes back when a collection runs and the event loop gets a turn. A loop that opens and closes a handle per unit of work and never yields between them therefore grows until it does: 300 cycles in one synchronous loop raised RSS by about 50MB here, and 600 by about 80MB, with no plateau in sight. Letting the loop turn between cycles bounds it, but does not make it free: in a cold process the first 300 cycles still raised RSS by about 29MB and the next 300 by about 5MB, and after that it stops climbing and stays in the tens of MB above where it started, whether or not a collection runs between rounds. Reuse one handle per process where you can, and where you cannot, let the loop turn between cycles and expect the first few hundred to raise RSS before it flattens.

## How it works

Every row lives in one table:

| column | meaning |
| --- | --- |
| `namespace` | logical partition, part of the primary key |
| `key` | string key, part of the primary key |
| `value` | encoded bytes: JSON text or a raw Buffer |
| `type` | `json` or `buffer` |
| `codec` | `NULL`, `gzip`, `aes-256-gcm` or both |
| `meta` | optional small JSON object attached on write |
| `expires_at` | epoch milliseconds, or `NULL` |
| `created_at`, `updated_at` | epoch milliseconds |

The primary key is `(namespace, key)`, and `expires_at` is indexed so the sweeper stays cheap. A `qeed_meta` table stores the schema version and the encryption salt, so later releases can migrate an existing file in place.

Version 2 adds the optional tables: `qeed_history` (previous values), `qeed_change` (the change log), `qeed_audit` (the hash chain), `qeed_locks` (leases), `qeed_quarantine` (rows set aside by `repair`) and `qeed_fts` (the FTS5 index). A 0.1.1 file migrates in place the first time a writable handle opens it; a read-only handle on an unmigrated file still opens and reads.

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
| `cacheMaxBytes` | `0` | byte budget for the read cache, `0` for no budget |
| `cacheConsistency` | `'process'` | `process` trusts the local cache, `file` drops it when another connection commits |
| `busyTimeout` | `5000` | SQLite busy timeout in ms |
| `sqliteCacheSize` | `-2000` | SQLite `cache_size` pragma |
| `journalMode` | `'wal'` | `wal`, `delete`, `truncate` or `persist` |
| `synchronous` | `'normal'` | `off`, `normal`, `full` or `extra` |
| `sweeperInterval` | `60000` | expiry sweep interval in ms |
| `autoSweep` | `true` | run the sweeper |
| `readonly` | `false` | open the file read-only |
| `fileMustExist` | `false` | fail when the file is missing |
| `preset` | `'balanced'` | `fast`, `balanced` or `durable` pragma set |
| `maxKeys` | `0` | keep at most this many keys per namespace, evicting the oldest |
| `history` | `false` | keep the versions a key had before it was replaced |
| `historyMaxVersions` | `50` | versions kept per key, `0` keeps none |
| `changeLog` | `false` | record every mutation in `qeed_change` |
| `audit` | `false` | keep a tamper-evident hash chain of mutations |
| `fts` | `false` | maintain a full text index of stored values |
| `jsonb` | `false` | store JSON values as SQLite JSONB instead of JSON text: smaller rows, and the same reads |
| `redactKeys` | `false` | redact sensitive key segments on the way out of reads and exports; the stored row is never changed |
| `redactPatterns` | the list below | the segments that count as sensitive, replacing the default list |
| `redactReplacement` | `'[redacted]'` | what a redacted segment becomes |
| `compression` | `'off'` | `auto` gzips values larger than `compressAbove` |
| `compressAbove` | `1024` | size in bytes above which `compression: 'auto'` compresses |
| `encryptionKey` | `null` | 32 byte key, 64 character hex string or passphrase |
| `quickCheck` | `false` | run `PRAGMA quick_check` when the file is opened and throw `QEED_CORRUPT` if it fails |
| `maxNamespaceBytes` | `0` | refuse a write that would take a namespace past this many stored bytes, `0` meaning no budget |
| `maxFileBytes` | `0` | stop the file growing past this many bytes, `0` meaning no ceiling; a value below the size the database already occupies is refused with the floor named |
| `onQuery` | `null` | called after every query builder run with `{ kind, sql, params, namespace, namespaces, rows, durationMs }` |
| `slowQueryMs` | `0` | a builder run at or past this many milliseconds is counted, emitted as `slowQuery` and kept in `slowQueries()`. `0` keeps none |
| `onSpan` | `null` | `(span) => void`: called after every public method call with `{ name, op, traceId, startedAt, endedAt, durationMs, error }`, where `traceId` is the id `withTrace` set or `null`, which is what a tracer needs to build a span. No span ids, no parent context, no sampling - those belong to the tracer you hand it to |
| `statementCacheEntries` | `100` | how many prepared statements are kept, keyed by SQL text. `statementCache()` reports the size, the hits, the misses and the evictions |
| `negativeCacheMs` | `0` | cache a miss for this many milliseconds, so a repeated `get` of a key that is not there does not reach SQLite again. A write to that key, a `refresh()` that sees a new data version, or the window expiring clears it |
| `tempStore` | `'default'` | where SQLite keeps temporary tables and indexes: `'default'` follows the compile-time default, `'file'` forces a temp file, `'memory'` forces RAM. `'memory'` keeps a sort or a large scan off the disk, at the cost of holding it in memory |
| `clockGuard` | `'report'` | what to do when the clock goes backwards by more than `clockToleranceMs`: `'off'` says nothing, `'report'` counts `clock.skew` and emits a `clockSkew` event, `'strict'` also refuses the operation with `QEED_VALIDATION` and `{ reason: 'clock-skew' }` |
| `clockToleranceMs` | `1000` | how far the clock may step back before it counts as a jump. Small jitter is normal; a laptop waking from sleep is not |
| `now` | `null` | `() => number`: the clock the handle reads for TTL, expiry, the timestamps it records and the expiry filter in queries. Default is `Date.now`; a test can pass a counter and move time without waiting |
| `slowOpMs` | `0` | every public method call at or past this many milliseconds is counted, emitted as `slowOp` and kept in `slowOps()` as `{ op, durationMs, at, traceId }`, which covers writes, reads and scans rather than only builder runs. `0` keeps none |
| `allowKeys` | `null` | glob patterns a written key must match. A write to a key outside the list is refused with `QEED_WRITE` and `{ reason: 'policy' }` |
| `writeBudget` | `null` | `{ writes, perMs }`: refuse a write once this many have been made inside the window, with `QEED_WRITE` and `{ reason: 'budget' }`. Charged at the write funnels, so `mset`, `bulkLoad`, `seed` and `import` are covered; a delete and `clear()` are not charged. `writeBudget()` reports what is left |
| `openRecord` | `false` | record each open in `qeed_meta`: a count, first and last open, and the pid, version and Node that did it. `openRecord()` reads it back. Opt-in, because it turns opening a read-mostly file into a write |
| `allowPaths` | `null` | directories this handle may write files into. A `dump`, `export`, `exportCSV`, `exportSchema`, `backup` or `backupRotating` outside them is refused with `QEED_WRITE` and `{ reason: 'path' }` |
| `keyPolicy` | `null` | a function `(key, { namespace })` that returns `true` to allow a write, or a string to refuse it with that message |
| `slidingTtl` | `0` | a `get` or `getRaw` of a key that already has an expiry moves it to now plus this many milliseconds. `0` means reads never write |
| `debug` | `false` | emit a `debug` event for the operations that happen while you hold the handle: export, import, backup, rollback and close. `QEED_DEBUG=1` sets it |
| `busyRetries` | `0` | how many times a write retries a busy lock before reporting `QEED_BUSY`, `0` meaning no retry |
| `busyRetryBudget` | `2000` | total milliseconds those retries may spend waiting |
| `walAutocheckpoint` | `1000` | WAL frames between automatic checkpoints, in WAL mode only |
| `mmapSize` | `0` | SQLite's `mmap_size` in bytes; `0` leaves memory-mapped reads off, exactly as SQLite ships it |
| `metricsStore` | `false` | write one metrics snapshot into the `metrics` namespace on close, as `flushMetrics()` does on demand |

A ceiling smaller than the database itself is refused at open with `ValidationError` naming the floor, which is why a brand-new file needs at least 77,824 bytes (19 pages of 4,096) before a budget makes sense. `maxFileBytes` is set as SQLite's own `max_page_count`, so the ceiling holds for every write path, including `import` and `bulkLoad`, and a refused write comes back as `QEED_DISK_FULL` with `details.reason === 'file-size'`. `db.fileBudget()` reports `{ limit, bytes, remaining, pages, maxPages }`, or `null` when no ceiling is set. The limit is on the database file, not on the WAL: checkpoints and vacuums still move bytes between them.

Unknown constructor options are rejected instead of ignored. A method's own options argument has its type checked, on instance methods and on the static ones, so a non-object is refused with `QEED_INVALID_VALUE` naming the method. Every one of the 106 methods that take an options argument also declares the keys it accepts, so a key it does not declare is refused with `QEED_INVALID_VALUE` naming the method and the key: `db.changes({ limitt: 5 })`, `Qeed.restoreTo(src, target, { dryrun: true })` and `db.iterate({ limitt: 1 })` are all refused. A method that passes its options object to a helper, a manager or another method inherits that target's keys; `src/core/options-table.js` lists every method with what it forwards to, and a test re-reads the target's source so the table cannot claim a key nothing reads.

Handles opened on the same file inside one process each keep their own read cache with their own size, and they share invalidation, so a write through one handle is visible through another.

### `set(key, value, options?)`

Stores a value. Returns `{ key, namespace, created, expiresAt, updatedAt }`. With `{ previous: true }` it also returns `previous`, the value it replaced, decoded: `undefined` for a key that was absent or already expired. The decode is why it is off by default, and `mset` does not offer it.

### Refusing writes to keys you did not plan for

`allowKeys` is a list of glob patterns a written key has to match, and `keyPolicy` is the function form for anything a pattern cannot say:

```js
const db = new Qeed('app.sqlite', {
  allowKeys: ['user:*', 'config:*'],
  keyPolicy: (key, { namespace }) => (namespace === 'audit' ? 'the audit namespace is written by the logger' : true)
});
```

A refused write throws `QEED_WRITE` with `{ reason: 'policy' }`, and a string returned by `keyPolicy` becomes the message, so the caller reads why. It holds at every write entry point: `set`, `mset`, `bulkLoad`, `seed`, `setIf`, `ensure`, `merge`, `update`, `inc`, `push`, `rename`, `copy`, `move`, `setMeta`, `import` and `revert`. A `bulkLoad` or `import` that is refused part-way writes nothing, because the refusal happens inside the transaction. Reads and deletes are not filtered: a policy decides what may be written, not what may be read, and a key that is refused can still be deleted.

### Sliding expiry

`slidingTtl` makes a read extend the expiry of the key it read: `new Qeed(file, { slidingTtl: 60_000 })` gives every session a minute from its last read rather than from its last write.

```js
const db = new Qeed('app.sqlite', { slidingTtl: 60_000 });
db.set('session:1', { user: 7 }, { ttl: 60_000 });
db.get('session:1');   // the expiry moves to a minute from now
```

The limits are worth knowing before you turn it on. Only `get` and `getRaw` slide; `has`, `mget`, `query()`, `keys` and `values` do not, because a scan should not write. A key with no expiry is left alone, so a permanent key does not acquire one, and a read-only handle never slides. And a sliding read is a write: it takes the write lock and it is what `assertNoWrite` is there to catch, so do not enable it on a path you have proved read-only.

### `get(key, options?)`

Returns the value, or `undefined` when the key is missing or expired.

### `delete(key, options?)`

Removes a key, returning `true` when a row was there. `{ secure: true }` overwrites the stored bytes with random bytes of the same length before the row is removed, so the value is not left in a freed page. It is not a guarantee: SQLite keeps copies in the write-ahead log and in pages it has not reused yet, so pair it with `optimize()` after a checkpoint, or with `vacuum()` for a file-wide rewrite. The key, the namespace and the timestamps stay as they were, and the row's `meta` and codec are set to NULL on the way out, so nothing of the value or its metadata is left in the row.

### `getRaw(key, options?)`

Returns `{ type, codec, bytes }` without decoding: `bytes` is what is stored, which for a JSON value is the JSON text, for a buffer the bytes you stored, for a compressed value the gzip stream, and for a sealed value the ciphertext. `type` is `json`, `string` or `buffer`, and `codec` is `null`, `gzip` or `aes-256-gcm`. This is the call for streaming a blob out, or for checking what a compressed or encrypted row really holds, and it needs no key for the sealed bytes it returns. A missing or expired key returns `undefined`.

### `has(key, options?)`

Returns a boolean without decoding the value.

### `delete(key, options?)`

Removes a key. Returns `true` when a row was deleted.

### `clear(options?)`

Removes every key in the current namespace and returns the count. `clear({ namespace })` targets another namespace; `clear({ all: true })` empties the database.

### `rename(key, newKey, options?)` / `copy(key, newKey, options?)`

`rename` moves a value and deletes the source; `copy` leaves the source in place. Both carry the value's type, ttl and meta, run in one transaction, and return `false` when the source key does not exist. The destination is refused with `QEED_EXISTS` unless you pass `{ overwrite: true }`. `{ to: 'namespace' }` writes the copy into another namespace.

### `move(key, namespace, options?)`

Moves a key into another namespace and removes it from the current one.

### `touch(key, ttl, options?)` / `expire(key, ttl, options?)` / `persist(key, options?)`

Change an expiry without rewriting the value by hand. `touch` and `expire` set a new ttl in milliseconds; `persist` removes the expiry. All three return `false` when the key does not exist.

### `deleteMany(keys, options?)`

Deletes a list of keys in one transaction and returns how many rows went. An invalid key aborts the whole call, so nothing is deleted.

### `deletePrefix(prefix, options?)`

Deletes every key under a prefix inside one namespace and returns the count. `{ namespace }` targets another namespace; the default namespace is never touched from another one.

### `setPath(key, path, value, options?)`

Writes one dotted path into the stored object and returns the new object. Missing branches are created, and a scalar or array sitting on the path is replaced by an object. The write goes through `set`, so it takes `{ ttl }` and emits the usual events.

### `swap(keyA, keyB, options?)`

Exchanges two values in one transaction. When only one side exists the other side is moved across, and the call returns `false` only when neither key exists.

### `inspect(key, options?)`

Returns `{ key, namespace, type, value, meta, createdAt, updatedAt, expiresAt, ttl }` for one key, or `undefined` when it is missing. `ttl` is the remaining milliseconds, or `null` when the key never expires.

### `forEach(callback, options?)`

Synchronous loop over `entries()`; `callback(value, key)` runs for each row and the call returns how many rows it visited. Takes `{ prefix, namespace }`. `iterate()` remains the async generator for very large scans.

### `ensure(key, defaultValue, options?)`

Returns the existing value, or writes and returns the default when the key is missing.

### `update(key, value, options?)`

Replaces the value of an existing key. Returns `false` when the key does not exist.

### `merge(key, partial, options?)`

Deep merges a plain object over the stored value and returns the result. Objects merge recursively, arrays are replaced, and the merge always builds fresh objects. Creates the key when missing.

### `inc(key, amount = 1)` / `dec(key, amount = 1)`

Atomic numeric increments. Missing keys start at `0`. Throws `InvalidValueError` when the stored value is not a number.

`{ min, max }` clamp the result: `inc('n', 10, { max: 10 })` stores and returns `10` rather than overshooting, and `dec('n', 100, { min: 1 })` stops at `1`. The value returned is what was stored, so a caller reading the return value never sees a number the database does not hold. A clamp can also rescue an increment that would otherwise cross the safe integer range, which is why the clamp is applied before that check. The read and the write happen under SQLite's write lock, so concurrent increments from several processes add up instead of overwriting each other.

### `push(key, values)` / `pull(key, target)`

Array helpers. `push` appends a value or the items of an array and returns the new length. `pull` removes items by deep equality, or by a predicate function, and returns the new length.

### Query builder

`db.query()` returns a builder over one namespace. `where(field, operator, value)` chains with AND, `orWhere` opens an OR group, `prefix` limits by key prefix, `sort`/`limit`/`offset` shape the read, `select` and `pluck` project fields, and `get`, `first`, `count`, `exists` and `toSQL` run it. `whereGroup(build)` and `orWhereGroup(build)` open a bracketed group, and a group can hold another group, so `(a OR b) AND (c OR d)` is one call each:

```js
db.query()
  .whereGroup((group) => group.where('team', 'eq', 'core').orWhere('team', 'eq', 'design'))
  .whereGroup((group) => group.where('score', 'gte', 10).orWhere('tag', 'eq', 'pinned'));
```

Inside a group the methods are `where`, `whereMeta`, `orWhere`, `whereGroup` and `orWhereGroup`; values are bound as parameters exactly as they are at the top level.

```js
db.query()
  .where('team', 'eq', 'a')
  .where('name', 'startsWith', 'user')
  .whereBetween('createdAt', new Date('2026-01-01'), new Date('2026-12-31'))
  .sort('age', 'desc').nulls('last')
  .limit(20)
  .get();
```

Operators: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `between`, `like`, `isNull`, `notNull`, `contains`, `startsWith`, `endsWith` and `has` (an array member). Column fields are `key`, `namespace`, `type`, `createdAt`, `updatedAt`, `expiresAt` and `meta`; anything else is a path into the stored value, and a numeric segment reaches into an array (`select('tags.0')`).

| call | what it does |
| --- | --- |
| `whereType(type)` | filter on the stored type (`json` or `buffer`) |
| `whereMeta(field, op, value)` | filter on a meta field, nested paths included |
| `whereText(text)` | match anywhere in the stored value |
| `whereBetween(field, from, to)` | a range, with `Date` bounds turned into timestamps |
| `after(key)` | keyset cursor: everything after this key |
| `namespaces([a, b])` | query more than one namespace in one pass |
| `aggregate(field)` | `{ count, sum, avg, min, max }`; also `sum`, `avg`, `min`, `max` |
| `groupBy(field, { minCount, limit, aggregate, having })` | `[{ value, count, sum?, avg?, min?, max? }]`, sorted by count |
| `distinct(field)` / `countDistinct(field)` | unique values and how many there are |
| `map(fn)` / `each(fn)` | transform the rows, or walk them all in pages |
| `sample(n)` | `n` random matched rows |
| `explain()` | the rows of `EXPLAIN QUERY PLAN` for this builder |
| `updateAll(patchOrFn, { ttl })` / `deleteAll()` | apply to every matched row in one transaction |

A query you run often can be built once and re-run with different values. `prepareQuery` keeps the shape and rebinds the values, so SQLite compiles the statement once:

```js
const byTeam = db.prepareQuery((query, params) => query.where('team', 'eq', params.team).limit(20));
byTeam.all({ team: 'core' });
byTeam.count({ team: 'design' });
```

When something goes wrong and you want to see what the handle actually did, `record()` keeps the last events in memory with no listener to write:

```js
const recorder = db.record({ max: 200, types: ['set', 'delete', 'evict'] });
// ... the work that misbehaved ...
recorder.entries();   // [{ type, at, payload }], newest last
recorder.counts();    // { set: 41, delete: 2 }
recorder.stop();      // detaches; entries already kept stay readable
```

**Every operation, not only queries.** `slowOpMs` times each public method call on the handle and keeps the ones at or past the threshold: a `mset`, a `bulkLoad`, a `get` of a large value, a `keys()` scan, a `deletePrefix`, an `export`. A record is `{ op, durationMs, at, traceId }`, where `op` is the method the caller used and `traceId` is null outside `withTrace`, so a `mset` that spent its time in a thousand inner writes is one record and not a thousand. The log keeps the last 100, `slowOps()` reads it, `clearSlowOps()` empties it, and the `slowOp` counter and event are there for a metrics pipeline.

Nesting is why the name matters: a `bulkLoad` calls `set` for every entry, and only the call the caller made is timed. Recording is best effort by design - a record that cannot be written never fails the operation that was timed, and `close()` records itself like anything else.

```js no-run
const db = new Qeed('app.sqlite', { slowOpMs: 50 });
db.bulkLoad(entries);              // one record: { op: 'bulkLoad', durationMs: 812, at: ... }
db.slowOps();                      // the last 100 slow operations
db.clearSlowOps();                 // how many records went
```

`onQuery` is called after every builder run with the SQL, the values that were bound, the row count and the time it took, so a slow query is visible without a profiler. `slowQueryMs` keeps the slow ones without a hook: a builder run at or past the threshold is counted as `slowQuery`, emitted as a `slowQuery` event, and kept in `slowQueries()` (the last 100, cleared by `clearSlowQueries()`), with its SQL, namespaces, row count and duration. It is off by default, because reading a clock on every query costs something. A hook that throws does not break the query: it is counted as `error.QEED_HOOK` and emitted as `hookError` on the event bus.

Honest limits: `aggregate`, `groupBy`, `distinct`, `countDistinct`, `updateAll`, `deleteAll` and `each` scan every matched row and compute in JavaScript, so the cost is the row count rather than an index lookup. They ignore the builder's default display limit of 100 and read every match; an explicit `limit(n)` caps them, which is the caller asking for a sample rather than a match set. `get()`, `first()` and `toSQL()` still apply the default 100. `groupBy` filters groups with `minCount`, or with `having` over `count` and, when `aggregate` names a numeric field, `sum`, `avg`, `min` and `max`, each compared with `eq`, `ne`, `gt`, `gte`, `lt`, `lte` or their symbols; a group with no numeric value for the aggregate field keeps its count and never satisfies a `having` on the aggregate; `where`/`orWhere` give one level of OR grouping and `whereGroup`/`orWhereGroup` nest as deep as you like, but a group is the only structure: there is no NOT group and no way to point a group at another namespace; `whereText` needs plain values, so it is refused on a compressed or encrypted handle.

### `query().deadline(milliseconds)` and `query().plan()`

```js
db.query().where('index', 'gte', 0).limit(500).deadline(50).get();
// throws QEED_QUERY with { reason: 'deadline', deadlineMs: 50 } once 50 ms have passed
db.query().where('index', 'gte', 0).plan();
// { sql, params, plan: [ { id, parent, detail } ], verdict: 'index', indexes: [...], warnings: [],
//   estimate: 1200, estimateDetail: { ... }, note: '...' }
```

`deadline()` bounds the work a query does after SQLite hands rows back: a scan stops partway, and a materialised read refuses the rows it has not projected yet. It cannot interrupt a single SQLite call, because the API is synchronous - if one statement spends a minute inside SQLite, the deadline fires when it returns, not during it. That is the honest limit of a timeout in a synchronous library.

`plan()` returns the plan SQLite chose, with the values it would bind, and how many rows it expects the filter to match, plus `verdict`, `indexes` and `warnings`. The estimate comes from `sqlite_stat1`, which SQLite fills in when it runs `ANALYZE`, using the same arithmetic SQLite itself uses: for an index search, the average rows per distinct value of the constrained index columns, divided by four for each range constraint; for a scan, the table's row count. `estimateDetail` carries the number it started from and the rows it worked out for each step, so the figure can be checked rather than trusted. A file that has never been analyzed has no `sqlite_stat1`, so `estimate` is `null` and the note says to run `analyze()`. The number is a planner's guess about a filter, not a count: `count()` answers the real one. `verdict` is `index`, `scan`, `temp-btree`, `no-op` or `other`; `indexes` names the indexes the plan uses; and `warnings` is a list of `{ code, message }` for the things that will cost: `temp-btree` (the sort is not read from an index), `full-scan` (the table is scanned, with the row count when the file has statistics), `filter-not-narrowed` (a prefix or filter was given and the plan still scans), `whole-namespace` (the plan reads every live row in the namespace) and `no-estimate` (the file has no statistics). The planner is SQLite's; this layer exists to say what it chose and where that choice will hurt, not to replace it.

### `saveQuery(name, spec)` / `runSavedQuery(name)`

```js
db.saveQuery('over-five', { filter: { n: { gte: 5 } }, sort: { field: 'n', direction: 'desc' }, limit: 10 });
db.runSavedQuery('over-five');
db.savedQueries();          // [ { name, spec, savedAt } ]
db.deleteQuery('over-five'); // true, or false when there was nothing there
```

A named query lives in `qeed_meta` in the same file, so it survives a reopen and travels with a backup. The spec is the serialisable part of the builder: `filter`, `sort`, `limit`, `offset`, `pluck`, `select` and `namespaces`. Anything else is refused at save time rather than silently dropped, and a read-only handle can run saved queries but not write them.

### `find(spec, options?)` and `query().filter(spec)`

A filter is the query builder written as an object: each key is a field, each value is a comparison.

```js
db.find({ role: 'admin', age: { gte: 18 } });          // AND, with an operator per field
db.find({ role: ['admin', 'root'] });                   // an array means in
db.find({ city: null });                                // null means isNull
db.find({ $or: [{ age: { lt: 18 } }, { city: 'Giza' }] });   // fields before $or are ANDed with the group
db.find({ role: 'admin' }, { sort: { age: 'desc' }, limit: 10 });
```

The operators are `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `like`, `in`, `between` and `isNull`, and anything else is refused with `QEED_QUERY` rather than ignored. `query().filter(spec)` is the same thing mid-chain, `orFilter(spec)` adds an alternative to what is already there, and field names are validated exactly as they are everywhere else, so a filter cannot become SQL.

### `count(options?)`

Counts the live keys in a namespace, skipping expired rows. `{ prefix }` narrows to a key prefix, `{ match }` takes a glob such as `user:0[12]`, and `{ namespace }` targets another namespace. `prefix` and `match` are refused together.

### `page(options?)`

Walks a namespace one page at a time with a key cursor:

```js
let page = db.page({ prefix: 'user:', limit: 100 });
while (page.hasMore) {
  for (const [key, value] of page.entries) handle(key, value);
  page = db.page({ prefix: 'user:', limit: 100, after: page.cursor });
}
```

Returns `{ entries, cursor, hasMore }`. The cursor is the last key of the page, not an offset, so a row inserted behind the cursor does not shift the next page and no row is skipped or repeated. `{ reverse: true }` walks the other way.

### `stat(key, options?)`

Reports one key without decoding the value: `{ key, namespace, type, bytes, metaBytes, createdAt, updatedAt, expiresAt, ttl }`. An expired or missing key returns `undefined`. `bytes` is the stored payload size, so a compressed value reports the compressed size.

### `getMeta(key, options?)` / `setMeta(key, meta, options?)`

Read and write the meta of an existing key without touching its value. `getMeta` returns the parsed object, or `null` when the key has no meta, or `undefined` when the key is missing. `setMeta` keeps an existing ttl and returns `false` when the key does not exist. It rewrites the row through `set`, so the cache, the change log, the history table and the `set` event all see the change; the cost is one decode and re-encode of the value.

### `keys`, `values`, `entries`, `random`

Every scan takes `{ prefix }`, `{ match }` (a glob), `{ reverse: true }`, `{ limit }` and `{ offset }`.

```js
db.keys({ prefix: 'user:', limit: 100, offset: 0 });
db.values();                       // [ value, ... ] ordered by key
db.entries();                      // [ [key, value], ... ]
db.random();                       // { key, value } or undefined
```

### `stats(options?)`

Returns key counts, byte counts, expired-but-unswept rows, namespace breakdown, schema version, cache counters and operation metrics. Pass `{ namespace }` to scope the key, byte and timestamp numbers to one namespace.

`stats({ redact: true })` reports the file's base name instead of its full path, which is what a log line or a health endpoint should carry. `stats().cache.namespaces` breaks the cache hits and misses down by namespace.

`stats().space` is the file on disk: `pageSize`, `pages`, `freePages` and `fragmentation` (free pages divided by all pages, so `0` means nothing to reclaim). `stats().errors` counts failures by code for this handle, so a service can see what is being refused without reading logs; a successful call adds nothing, and one failed call adds one.

### `withTrace(id, callback)` and `traceId()`

```js
db.withTrace('request-4711', () => {
  db.set('a', 1);       // span: { op: 'set', traceId: 'request-4711', ... }
  db.get('a');          // span: { op: 'get', traceId: 'request-4711', ... }
});
db.traceId();           // null again
```

Sets a trace id for everything inside the callback: spans from `onSpan` and records in `slowOps()` carry it, so a tracer can group the database work of one request without the library knowing anything about that tracer. Traces nest - the inner id wins until it ends - and a callback that throws still pops it, so a failed request does not leave the next one labelled with its id.

A trace is a context, not an operation: `withTrace` itself does not appear as a span, and the calls inside it are still recorded individually.

### `adaptCache(options?)`

```js
db.adaptCache({ targetHitRate: 0.8 });
// { from: 1000, to: 2000, hitRate: 0.61, entries: 1000, changed: true,
//   reason: 'hit rate under target and the cache is full' }
```

One adjustment, made when you call it: a hit rate under the target with a full cache doubles the size, a hit rate over the target with a mostly empty cache halves it, and `minEntries` and `maxEntries` bound both directions. It is not a background autotuner - there is no timer in the library - so call it after a warmup, on a schedule of your own, or never.

### `statementCache()`

```js
db.statementCache();
// { limit: 100, size: 12, hits: 240, misses: 12, evictions: 0, hitRate: 0.9524 }
```

The prepared-statement cache, which is keyed by SQL text and was a fixed hundred entries with no way to see it. `statementCacheEntries` sets the size, and the report says whether the statements the builder compiles are being reused or thrown away - a low hit rate with evictions means the queries are too varied for the cache, which is worth knowing before blaming SQLite for the time.

### `setReferences(key, targets)` / `references(key)` / `referencedBy(key)` / `unresolvedReferences()`

```js
db.set('order:1', { id: 1 });
db.set('line:1', { id: 1 });
db.setReferences('line:1', ['order:1']);
db.referencedBy('order:1');        // ['line:1']
db.delete('order:1');
db.unresolvedReferences();         // [ { key: 'line:1', namespace: 'default', missing: 'order:1' } ]
```

Which keys a key depends on, kept in `qeed_meta`: nothing appears in `keys()` or `stats()`, they survive a reopen and travel with a backup, and there is no schema change. `referencedBy` scans the reference entries rather than an index, so it is a small scan bounded by how many keys have references at all.

`delete(key, { cascade: true })` follows the graph the other way and removes the key with everything that references it, transitively, returning `{ removed, keys }`. A visited set stops a cycle instead of looping. A plain delete is unchanged: it leaves the children, and `unresolvedReferences()` is how you find them.

### `related(key, { type })`

A relation is a reference with a type. `related(key)` resolves each target to its value and marks the ones that are gone:

```js
db.set('order:1', { id: 1 });
db.set('line:1', { id: 1 });
db.setReferences('order:1', ['line:1'], { type: 'has-line' });
db.related('order:1');   // [ { key: 'line:1', type: 'has-line', value: { id: 1 }, missing: false } ]
db.referencedBy('line:1', { type: 'has-line' });   // ['order:1']
```

A key can hold several types at once; each type is replaced on its own. A cascade delete follows every type. This is a typed edge between keys, not a join: there is no query across more than one hop.

### `derive(target, sources, compute)`

A derived key is computed from other keys and recomputed when one of them changes:

```js
const compute = (values) => values[0] * values[1];
db.set('cart:items', 3);
db.set('cart:price', 250);
db.derive('cart:total', ['cart:items', 'cart:price'], compute);
db.derived('cart:total', { compute });   // 750
db.set('cart:price', 300);
db.derived('cart:total', { compute });   // 900
```

`compute` receives the source values in order, with `null` for a source that is not there, and must be synchronous. `derived()` re-reads the sources and recomputes only when one of them changed, so the cached value is never returned stale; pass `compute` on that read, because without it `derived()` throws rather than return the old value (the library stores the value, not the function); `refreshDerived()` recomputes on demand, `derivedKeys()` lists them and `removeDerived()` forgets one. The registration and the cached value live in `qeed_meta`, so a derived key does not appear in `keys()` or `stats()` and never shadows a real key: `derive` refuses a name a key already holds, and `derived` refuses once a key appears there.

### A Redis-style facade: `@na3san/qeed/redis`

```js
const { createRedisFacade } = require('@na3san/qeed/redis');
const r = createRedisFacade(db, { namespace: 'redis' });

r.set('count', 1);
r.incr('count');            // 2
r.set('session', { token: 'abc' }, 60); // a 60 second ttl, in seconds
r.ttl('session');           // 60, or -1 without an expiry, or -2 when the key is gone
r.get('missing');           // null
```

`get`, `set`, `setex`, `del`, `exists`, `mset`, `mget`, `incr`, `decr`, `incrby`, `decrby`, `expire`, `persist`, `ttl`, `keys`, `scan`, `dbsize`, `flushdb` and `ping`, answering the way Redis does: a string `OK` for a write, an integer count for a delete, `null` for a missing key, TTLs in seconds. It is a facade over the store, not a Redis server: there is no wire protocol, and it is not a drop-in replacement for a redis client.

### GraphQL resolvers: `@na3san/qeed/graphql`

```js
const { createResolvers } = require('@na3san/qeed/graphql');
const resolvers = createResolvers(db, { namespace: 'app' });

resolvers.Query.get({}, { key: 'user:1' });      // the value, or null
resolvers.Query.list({}, { prefix: 'user:', limit: 50 });
resolvers.Mutation.set({}, { key: 'user:1', value: { id: 1 } });
```

A resolver map for `Query.get`, `Query.list`, `Query.count`, `Mutation.set` and `Mutation.delete`. The namespace comes from `context.namespace` when the context carries one, otherwise from the options. A missing key answers `null` rather than an error, and a bad argument throws, so GraphQL reports it as a field error. Reads are one key or one prefix per call: there is no batching and no DataLoader, which is the honest limit of a synchronous store.

### Resource routes: `@na3san/qeed/routes`

```js
const { createRoutes } = require('@na3san/qeed/routes');
const router = createRoutes(db, { resource: 'users', basePath: '/users' });

const match = router.match('PUT', '/users/u:1');
match.handler({ params: match.params, body: { id: 1 } });   // { status: 201, body: { key: 'u:1', value: { id: 1 } } }
```

Four routes for one resource: `GET /users`, `GET /users/:key`, `PUT /users/:key` and `DELETE /users/:key`. A handler takes `{ params, query, body }` and returns `{ status, body }`, with 200 for a read, 201 for the first write and 200 when it replaces, 204 for a delete, 404 for a missing key and 400 for a bad body or limit. `match` returns the handler and its path parameters, or null. It is a description of handlers, not a framework: no dependency, and you adapt it to Express, Fastify or a fetch handler in a few lines.

### `mmapSize` and `mmap()`

```js
const db = new Qeed('app.sqlite', { mmapSize: 64 * 1024 * 1024 });
db.mmap();   // { requested: 67108864, actual: 67108864, active: true }
```

`mmapSize` sets SQLite's `mmap_size` pragma in bytes. The default is `0`, which leaves memory-mapped reads off, exactly as SQLite ships it. `mmap()` reports what was asked for, what the platform granted, and whether mapping is active at all; the OS may grant less than you ask for.

### Container limits: `Qeed.containerLimits()` and `db.containerLimits()`

```js
Qeed.containerLimits();   // { source: 'cgroup2', memoryBytes: 536870912, cpus: 1.5 }
```

Reads the cgroup v2 files `memory.max` and `cpu.max`, falls back to the cgroup v1 equivalents, and reports `source: 'none'` with both values `null` when neither is there. When a memory limit is found and you did not set `cacheEntries` or `sqliteCacheSize`, the defaults come from it: one cache entry per megabyte of the limit, bounded to 100 and 10,000, and a page cache of half that many pages. An explicit option always wins, and `db.containerLimits()` reports what this handle saw.

### Collections: `db.collection(name, { shape })`

```js
const users = db.collection('users', { shape: { id: 'number', name: 'string' } });
users.set('u:1', { id: 1, name: 'ada' });
users.get('u:1');    // { id: 1, name: 'ada' }
users.all();         // [ { key: 'u:1', value: { id: 1, name: 'ada' } } ]
```

A collection is a namespace with a name, a `get`/`set`/`has`/`delete`/`keys`/`all`/`count` surface, and an optional `shape` or `validate` checked before every write. It is the same storage: no second model, no index, and `db.keys()` outside the collection does not see it.

### Metrics in the store: `flushMetrics()` and `metricsStore`

```js
db.flushMetrics();    // writes a snapshot into the 'metrics' namespace
db.storedMetrics();   // the last snapshot, or null
new Qeed('app.sqlite', { metricsStore: true });   // also flushes on close
```

Metrics normally live in memory. `flushMetrics()` writes one snapshot into the `metrics` namespace, and with `metricsStore: true` a close writes one too. It costs one write per flush, not per increment, which is why the counters since the last flush are lost if the process dies.

### Feature flags: `@na3san/qeed/flags`

```js
const { createFlags } = require('@na3san/qeed/flags');
const flags = createFlags(db, { environment: 'production' });

flags.define('checkout-v2', { default: false, overrides: { production: true }, rollout: 20 });
flags.enabled('checkout-v2', 'user-42');   // true or false, stable for that subject
flags.kill('checkout-v2');                 // false everywhere until restore
```

A flag has a default, optional per-environment overrides, and an optional percentage rollout bucketed by a stable hash of the subject, so the same subject always lands on the same side. A kill switch beats the override and the default. `enabled` on a flag that was never defined throws rather than answering false, and `all()` answers for every flag at once. Definitions are ordinary keys in the `flags` namespace, so they survive a reopen, are visible with `keys({ namespace: 'flags' })`, and `onChange` fires through the store's own events.

### `expiring(options?)`

```js
db.set('session:1', 'token', { ttl: 60_000 });
db.expiring({ withinMs: 120_000 });
// [ { key: 'session:1', namespace: 'default', expiresAt: 1797861344000, inMs: 60000 } ]
```

The keys that have a ttl, soonest first. With no `withinMs` it lists every key with an expiry, up to `limit`, which defaults to 100; with a window it lists only what expires inside that window, which is what a caller wants when it is deciding whether to renew a batch of sessions now. A key that has already passed its expiry is not in the list, because it is gone.

### `mset(entries, { chunkSize })`

```js no-run
db.mset(entries, { chunkSize: 5000 });   // five thousand rows per transaction
```

Commits every `chunkSize` entries in its own transaction, which bounds the memory and the write-ahead log a large load holds at once. The trade is real and is why it is opt-in: **a chunked write is not atomic**. A failure part way through leaves the chunks before it committed, so a load that must be all-or-nothing leaves `chunkSize` unset.

### `warmCache(options?)`

```js
db.warmCache({ prefix: 'session:', limit: 500 });
// { warmed: 500, skipped: 0, keys: 500 }
```

Reads keys into the read cache before traffic arrives, which is what a service does after a restart so the first requests do not all miss. `prefix`, `limit` and `namespace` choose what to warm, and the answer says how many keys were listed, how many were warmed and how many vanished between the listing and the read - expired keys never reach the list, so `skipped` is a race counter rather than an expiry counter.

**Negative caching.** `negativeCacheMs` caches a miss: a repeated `get` of a key that is not there is answered from memory with `cache.negativeHits` instead of reaching SQLite, for that many milliseconds. A write to the key clears its entry immediately, `refresh()` clears all of them when the file changed underneath, and the window bounds how long a write from another process can stay invisible - which is the same staleness the read cache already has, which is why the window should be short. It is off by default (`0`), so nothing is cached until you set it.

### `sampleStats(options?)` / `statsHistory(options)` / `clearStatsHistory()`

```js
db.set('a', 1);
db.sampleStats();
// { at: 1797861283645, namespace: null, keys: 1, bytes: 24, expired: 0,
//   freePages: 0, fragmentation: 0, cacheEntries: 1, hitRate: 0 }
db.statsHistory({ limit: 5 });
// the last five samples, oldest first
```

`stats()` is a snapshot of right now. `sampleStats()` takes a snapshot and keeps it, so a caller that already runs on a timer - a health endpoint, a cron, a `setInterval` in a service - can keep a trend without a second store. A sample is the numbers that move: keys, bytes, expired, free pages, fragmentation, cache entries and hit rate, plus the namespace it was scoped to and the time it was taken.

The history is in memory, keeps the last 100 samples, and does not survive `close()` or reach the file. Nothing samples on its own: there is no timer in the library, and a library-owned one would keep the process alive and fire when the caller is not looking. `clearStatsHistory()` empties it and returns how many samples went.

### `growthProjection(options?)`

```js
db.sampleStats();
// ... an hour later ...
db.sampleStats();
db.growthProjection({ horizonMs: 7 * 24 * 60 * 60 * 1000 });
// { samples: 2, horizonMs: 604800000, bytesPerDay: 1440, projectedBytes: 1209600,
//   from: 1797861283645, to: 1797864883645,
//   note: 'a projection from 2 samples, linear extrapolation of what was sampled, not a promise' }
```

Projects stored bytes forward from the `sampleStats()` history, by a least-squares line through the samples. It needs at least two samples and says so instead of guessing; samples that share a timestamp have no slope and say that too. A shrinking history never projects below zero.

The `note` is part of the answer on purpose: this is a straight line through what was sampled, and a store that doubles its write rate tomorrow is not on it. Read it as "at the rate you have been going", not as a capacity plan.

### `wal()`

```js
db.wal();
// { mode: 'wal', pageSize: 4096, pages: 62, autoCheckpointPages: 1000,
//   walBytes: 0, checkpoints: 1, lastCheckpointAt: 1797861283643 }
```

The write-ahead log as it stands: the journal mode, the page size and count, the automatic checkpoint threshold, and `walBytes`, which is how much is sitting in the `-wal` file and therefore how far the main file lags behind the writes. `checkpoints` and `lastCheckpointAt` count the checkpoints this handle ran itself through `optimize()`; SQLite's automatic ones are not counted, which is why `walBytes` is the honest measure of lag rather than the counter.

An in-memory handle reports `mode: 'memory'` and `walBytes: 0`. A missing `-wal` file reports zero rather than failing.

### The `onSpan` callback

```js
const db = new Qeed('app.sqlite', {
  onSpan: (span) => {
    const finished = tracer.startSpan(span.name, { startTime: span.startedAt, attributes: { 'qeed.op': span.op } });
    if (span.error) finished.setStatus({ code: 'ERROR', message: span.error.message });
    finished.end(span.endedAt);
  }
});
```

Called after every public method call with `{ name, op, startedAt, endedAt, durationMs, error }`, where `error` is `null` or `{ code, message }`. `onSpan` is a constructor option, not a method: `db.onSpan` is `undefined`. That is the set of facts the library actually owns, and it is enough to build a span in whatever tracer you already run.

What it does not give you: span ids, a parent context, sampling decisions or an exporter. Those belong to the tracer, and a library that invented them would be wrong about the caller's trace. A nested call reports once, under the method the caller used. A hook that throws is counted as `error.QEED_HOOK` and emitted as `hookError`, and the operation it was watching still succeeds - the same rule as `onQuery`.

### `metrics.histogram(name, buckets?)`

```js
const write = db.metrics.histogram('write_duration_milliseconds');
write.observe(0.4);
write.observe(12);
db.metrics.histograms();
// { write_duration_milliseconds: { buckets: [ { le: 1, count: 1 }, ... ], sum: 12.4, count: 2 } }
```

`metrics` keeps counters and timings, and a timing keeps only a count, a sum and a min and max. A histogram keeps the distribution: counts in cumulative buckets, plus the sum and the count. The default buckets are the millisecond boundaries most operations land in - 1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000 - and a name already used returns the same histogram, so two call sites observing the same thing add up.

`prometheus()` prints a histogram as a Prometheus histogram (`_bucket`, `_sum`, `_count`, with a `+Inf` bucket equal to the count) rather than as gauges, so a scraper can compute quantiles. The name carries its unit if you put it there: the library does not add one, because it does not know what you are measuring.

### `prometheus(options?)`

```js
db.prometheus();
// # HELP qeed_keys Keys stored in this handle, unexpired.
// # TYPE qeed_keys gauge
// qeed_keys 1200
// # HELP qeed_operations Operations by name since the handle opened or metrics.reset() was called. A gauge rather than a counter, because reset() can zero it.
// # TYPE qeed_operations gauge
// qeed_operations{op="set"} 1200
```

The counters, timings and stored sizes as Prometheus text exposition, ready to serve from a `/metrics` route. Every name it prints is one the handle already records: the stored sizes from `stats()`, the counters and timings from `metrics`, and nothing else. `prefix` replaces `qeed` and an empty string drops the prefix.

Everything is a gauge, including the counters, and that is deliberate: `metrics.reset()` can zero a counter mid-process, so exposing it as a monotonic counter would be a lie to the scraper. Durations carry their unit in the name - `qeed_operation_duration_milliseconds` - and are the same numbers `metrics.observe()` recorded, not a rescaling.

### `supportBundle(destination, options?)` / `htmlReport(destination, options?)`

```js
db.supportBundle('/tmp/qeed-bundle.json');   // { file, bytes, sections }
db.htmlReport('/tmp/qeed-report.html');      // { file, bytes }
```

Two ways to hand someone the state of a handle. `supportBundle` writes one JSON file: the version, runtime, schema version, the resolved options with functions and the encryption key replaced by `'<function>'` and `'<set>'`, the stats, the metrics snapshot, the WAL, the health checks, the slow query and slow operation logs, and the maintenance record. `htmlReport` writes the same facts as one self-contained page - inline CSS, no scripts, no external references - for a person rather than a tool.

Both are counts only: no key names and no values, which is what makes a bundle safe to paste into a support thread. Neither includes an absolute path unless you pass `{ paths: true }`, and both honour `allowPaths`. Both need a writable handle, like every other writer in the library.

### `health()`

```js
db.health();
// { ok: true, version: '1.0.2', namespace: 'default', file: 'app.sqlite',
//   space: { pageSize: 4096, pages: 42, freePages: 0, fragmentation: 0 },
//   checks: [ { name: 'quick_check', ok: true, detail: 'ok' },
//             { name: 'readable', ok: true, detail: '1200 keys' } ],
//   durationMs: 1 }
```

One call for a health probe: it runs `PRAGMA quick_check` and reads the key count, and reports `ok: false` with the failing check instead of throwing, which is what a supervisor or a load balancer wants. It is cheaper than `verify()` because it does not decode every value; use `verify()` when you need the audit chain and every row checked.

Timings are recorded through `db.metrics.time(name)`, which returns a stop function, or `db.metrics.observe(name, milliseconds)` directly; both feed the `timings` block of `stats().metrics`. Qeed itself never calls them, so the block is empty until you time something.

### `refresh()`

Compares the file's data version with the one this handle last saw, drops the cache when it changed, and returns `true` if it did. A read-only follower uses it to see writes made by another process without reopening the file. It does not poll on its own; call it before you read, or on a timer.

### `Qeed.restoreTo(source, target, options?)`

Restores a backup into a *new* file and returns an open handle on it, leaving the original database untouched.

`{ dryRun: true }` returns a preview instead of writing anything: `{ dryRun, ok, source, target, sourceBytes, keys, namespaces, schemaVersion, targetExists, targetIsDirectory, wouldOverwrite, remap }`. The source is integrity-checked for the preview, so a backup that would fail the restore fails the dry run too, and the target file is not created, touched or replaced. That is what a deploy script should call before it replaces a live file.

`{ remap: { old: 'new' } }` rewrites namespaces on the restored copy, so a backup taken under one naming scheme can land under another. It runs on the staged copy after the integrity check and before the copy is moved into place, it touches the restored file only - the backup is unchanged - and it applies to the live rows, the history and the audit tables where they exist. A dry run with a remap previews the namespaces you would get. It checks the copy's integrity first, writes the new file with `VACUUM INTO` (so the result is compact), refuses a target that already exists unless `{ overwrite: true }`, and refuses `source === target`. `{ open }` passes options to the handle it returns.

`db.use({ name, install(store) })` is the registration point for a plugin: it calls `install` with the handle, refuses a name that is already installed with `QEED_EXISTS`, does not register a plugin whose `install` throws, and returns the handle so calls chain. `plugins()` lists the names in the order they went in.

Opening a file that another process already has open is supported and normal: the pragmas and the schema migration retry a busy lock for up to two seconds, so a second process gets a handle rather than an error. Each file-backed handle also registers itself under `<file>.locks/`, which is what lets `restore()` refuse while any process holds the file: see [Backup, restore, export, import](#backup-restore-export-import). A worker that cannot open its file posts the coded error back and `ready()` rejects with it; the worker does not exit silently.

### `Qeed.optionsFromEnv(env?, prefix?)`

Builds an options object from environment variables, which is what a container or a service wants: `QEED_NAMESPACE`, `QEED_PRESET`, `QEED_JOURNAL_MODE`, `QEED_SYNCHRONOUS`, `QEED_BUSY_TIMEOUT`, `QEED_CACHE_ENTRIES`, `QEED_COMPRESSION`, `QEED_ENCRYPTION_KEY`, and the flags `QEED_HISTORY`, `QEED_FTS`, `QEED_AUDIT`, `QEED_CHANGE_LOG`, `QEED_READONLY` (`0`, `false`, `no`, `off` and empty mean off). Unknown variables are ignored and a missing variable leaves the option out, so the library defaults still apply. `prefix` changes `QEED_` to something else.

Qeed does not read the environment on its own: pass the result to the constructor. That is deliberate, because a library that quietly changes durability or cache behaviour based on the machine it finds itself on is hard to reason about.

### `exportCSV(path, options?)`, `dump(path)`, `exportSchema(path)`

Three file exports next to `export()` (which writes JSON lines):

- `exportCSV` writes `key,namespace,type,updated_at,expires_at,value` with the value as JSON, quoting any field that holds a comma, a quote or a newline. `{ namespace }` scopes it.
- A dump is as sensitive as the database: it carries every value, and for an encrypted database it also carries the salt, so a dump plus the passphrase reads everything. Treat a dump the way you treat the file.
- `dump` writes a SQL script: `BEGIN`, the schema, the `qeed_meta` rows (which carry the encryption salt and the schema version), one `INSERT` per row with the value as a hex blob, `COMMIT`. Running it against an empty SQLite file rebuilds the database, values, meta, expiry and encryption salt included, so a dump of an encrypted database can be opened with the same passphrase. History, the change log, the audit chain, locks and quarantined rows are not in a dump: those tables hold operational state, not values.
- `exportSchema` writes the tables, indexes and the `qeed_meta` rows with no values, which is what you want for a migration or a review.

All three return `{ path, rows | statements, bytes }` and refuse an empty destination. FTS shadow tables are skipped, because SQLite recreates them from the virtual table definition.

### `Qeed.reopen(handle, options?)`

Closes the handle and opens the same file again with the same options, which is what a long-lived process wants after the file was restored or replaced underneath it. It retries on `QEED_BUSY` (5 attempts, 50 ms apart by default; `reopenAttempts` and `reopenWait` change that) and throws the last error if it cannot get the file back. The retries share a total budget of 5000 ms, `reopenBudget` changes it, and a file that stays busy for the whole budget throws `QEED_BUSY` with `reason: 'budget'` instead of sleeping through the remaining attempts. The old handle is closed, so use the returned one.

### `advice()`

Reports what maintenance would reclaim: `{ pageCount, pageSize, freePages, freeBytes, fileBytes, liveKeys, expiredKeys, recommendations }`. Each recommendation is `{ action, reason }` with `action` one of `vacuum` (more than 10% free pages and more than 1 MB of them), `sweep` (expired rows still stored) or `none`. It reads pragmas and two counts; it changes nothing.

### `backupReport(path)`

Opens a backup copy read-only and reports what is in it: `{ path, integrity, keys, liveKeys, expiredKeys, bytes, namespaces, newestWrite, schemaVersion }`. `integrity` is SQLite's own check result and must be `ok`; a file that cannot be opened or read as a Qeed database raises `QEED_BACKUP` without a path in the message. This is the check to run after a `backup()` or a rotation, when you want to know what the copy holds rather than just that a file exists.

### `view(name, predicate, options?)`

```js
const open = db.view('open', (value, key) => value !== null && typeof value === 'object' && value.status === 'open');
db.set('job:1', { status: 'open' });
db.set('job:2', { status: 'closed' });
open.keys();   // ['job:1']
open.size;     // 1
open.get('job:1');
open.refresh();  // rebuild from a full scan
open.close();
```

A view keeps a set of keys whose values satisfy a predicate, and keeps it current one write at a time instead of re-running a query. The predicate is a function of `(value, key)` that you own, so there is no second filter language to keep in step with the builder, and a predicate that throws counts as no match rather than breaking the write. The view seeds itself with one scan when it is created, then follows the handle's own events: a `set` adds or updates, a `delete` removes, a `clear` empties it, an expiry removes the key that expired. `mset`, `bulkLoad`, `inc`, `push`, `merge` and `update` all reach the same write path, so they all feed it.

`view.refresh()` rebuilds it from a full scan, and it is the honest answer to the one limit worth knowing: events are per handle, so a write made through another handle or another process is invisible until you refresh, exactly as with `liveQuery`. `db.views()` lists the open views with their counters, `db.dropView(name)` closes one, and closing the handle closes all of them. The counters are `{ added, removed, updated, refreshes, writes }`.

### `redactKeys: true`, and what it hides

```js
const db = new Qeed('app.sqlite', { redactKeys: true });
db.set('user:1:password', 'hunter2');
db.keys();          // ['user:1:[redacted]']
db.get('user:1:password');  // 'hunter2': the key you know still reads
```

Keys are stored in clear, and a key often names the thing it holds. `redactKeys: true` hides the sensitive part on the way out of every read and every export, and changes nothing in the file: the row is still the row, `get` on the real key still answers, and a handle opened without the option sees the real keys again. That ordering is the whole point. Redacting on the way in would destroy the caller's data, because the key would no longer be the key.

The rule is a segment match on the colon-separated key. A segment that contains one of the patterns becomes the replacement, so `user:1:password` answers `user:1:[redacted]` and `api:token:abc` answers `api:[redacted]:abc`; a key that matches as a whole becomes `[redacted]`. The default list is the names people actually use:

`password`, `passwd`, `secret`, `token`, `apikey`, `api_key`, `authorization`, `cookie`, `session`, `credential`, `private_key`, `cvv`, `ssn`, `pin`.

```js
new Qeed('app.sqlite', { redactKeys: true, redactPatterns: ['email', 'phone'], redactReplacement: '***' });
```

`redactPatterns` replaces the default list rather than adding to it, so a handle that only cares about `email` says exactly that; `redactReplacement` changes the marker. Both are validated when the handle opens.

What is covered: `keys`, `entries`, `page`, `forEach`, every row the builder returns, `search` (the key is fetched before it is redacted, so `withValues` still answers), `inspect`, `stat`, `random`, `hotKeys`, `topPrefixes`, `changes`, `tombstones`, `export` and `exportCSV`. What is not: anything that takes a key from you rather than returning one (`get`, `has`, `delete`, `history`), the events a watcher receives, and the file itself. The internal machinery reads through the raw keys, so a queue, a CRDT document, a derived value or a view keeps working on real keys while the display is redacted.

### `jsonb: true`, and what it does to the stored bytes

```js
const db = new Qeed('app.sqlite', { jsonb: true });
db.set('user:1', { name: 'Ada', tags: ['math'] });
db.getRaw('user:1').type;   // 'jsonb'
db.get('user:1');           // { name: 'Ada', tags: ['math'] }
```

A JSON value is normally stored as its JSON text, which is what `type: 'json'` means in a row. With `jsonb: true` the value is stored in SQLite's JSONB format instead: the same JSON, in a binary layout SQLite can read without parsing, with repeated object keys and type markers stored once. On a small object like the one above it was 22% fewer bytes than the text (`test/jsonb.test.js` asserts the direction, not that number), and it grows with repetition rather than shrinking further on tiny values. Nothing about the API changes: `get`, `query`, `history`, `at`, `search`, `export` and `import` all behave the same.

What is worth knowing before you turn it on:

- **The option controls writing, not reading.** A handle opened without `jsonb` reads a JSONB row fine, because the row says its own type. That also means a file written by a `jsonb` handle opens in 0.33.0 and earlier, which refuses the row with `InvalidValueError: Unknown stored type "jsonb"` rather than guessing at it.
- **`getRaw` says `jsonb`**, and `export` writes `type: 'json'` with the value as JSON text, so an export from a JSONB file imports anywhere. Importing into a `jsonb` handle stores the rows as JSONB again.
- **It composes with compression and encryption.** JSONB is the stored form, so `compression: 'auto'` gzips it and `encryptionKey` seals it exactly as it would the text.
- **A Buffer stays a Buffer.** `jsonb` is about JSON values only.
- **Field queries keep working**, because SQLite's JSON functions read JSONB directly: the builder emits `json_extract(value, ...)` for a JSONB row instead of casting the bytes to text.

### `optimize()` / `analyze()` / `vacuum()`

`optimize` runs SQLite's `PRAGMA optimize` and truncates the WAL. `analyze` runs `ANALYZE` and reports how many statistics rows the file now holds, which is what makes `query().plan()` able to estimate rows. `vacuum` rebuilds the file.

### `runMaintenance(options?)` / `maintenanceDue(options)`

```js
db.maintenanceDue({ everyMs: 60 * 60 * 1000 });
// { due: true, lastAt: null, count: 0, everyMs: 3600000 }
db.runMaintenance();
// { task: 'optimize', at: 1797860044324, count: 1, durationMs: 1 }
db.runMaintenance({ vacuum: true });
// { task: 'vacuum', at: 1797860044326, count: 2, durationMs: 1 }
```

`runMaintenance()` runs `optimize()`, or `vacuum()` with `{ vacuum: true }`, and records when it ran, how many times and which task in `qeed_meta`. `maintenanceDue({ everyMs })` reads that record and says whether another run is owed. Both tasks need a writable handle.

Nothing runs on a timer: the record is what makes a schedule possible, and the caller owns the trigger, whether that is a `setInterval`, a cron entry or a line in a deploy script. Because the record lives in the file, every process that opens it shares one schedule rather than each one optimizing on its own clock.

The command line carries the same record, so a cron line is one command and needs no script:

```bash
qeed maintain app.sqlite --every 86400000 --json
# { ran: true, task: 'optimize', at: ..., count: 4, advice: {...}, after: {...} }
# a second run inside the day: { ran: false, due: false, lastAt: ..., count: 4 }
```

`qeed maintain <file> --every MS` reads the shared record, does nothing when the interval has not passed, and otherwise runs `runMaintenance()` and prints what it did. Without `--every` it always runs. `--vacuum` picks the vacuum task. It exits `0` in both cases, so the cron line does not mail a failure for a run that was not owed.

### `openRecord()`

```js
const db = new Qeed('app.sqlite', { openRecord: true });
db.openRecord();
// { count: 1, firstOpenedAt: 1797859872315, lastOpenedAt: 1797859872315,
//   lastOpenedBy: { pid: 1008, version: '1.0.2', node: 'v22.24.0' } }
```

Records each open of the file in `qeed_meta` when the handle was created with `openRecord: true`: a count, the first and last open as epoch milliseconds, and the pid, Qeed version and Node version that opened it last. A handle without the option still reads the record, so a service can ask "was this file opened since the last deploy" without keeping a log of its own.

It is off by default because recording turns opening a read-mostly file into a write. A read-only handle never records, a handle that has never recorded returns `null`, and a failed record never fails the open. The keys live under the `open.` prefix in `qeed_meta`, so they are not visible to `keys()`, `stats()` or the key allowlist.

## Writes across processes

SQLite lets one writer in at a time. Qeed now takes that write lock for the whole span of every read-modify-write, so `inc`, `dec`, `push`, `pull`, `merge`, `update`, `ensure` and `setIf` are safe when several processes share one file: no process can change a row between another process reading it and writing it back.

```js
// worker-a.js and worker-b.js, both open the same file
db.inc('jobs.done');          // 200 after 4 processes x 50 increments
db.push('queue.log', 'item'); // 100 items, none lost
```

What is still per process is the read cache. A cached key stays cached until this process writes that key, another handle in the same process writes it, or you clear the cache. If another process writes a key that this one has cached, `get` keeps returning the cached value. Open with `cacheConsistency: 'file'` to have Qeed compare SQLite's `data_version` before every read and drop the cache the moment another connection commits.

```js
const db = new Qeed('shared.sqlite', { cacheConsistency: 'file' });
```

That check costs one pragma per read, which is why it is opt-in.

### `setIf(key, expected, value, options?)`

Compare-and-set. Writes only when the stored value deep-equals `expected`, and returns whether it wrote. Use `Qeed.MISSING` to require that the key does not exist, or pass a predicate.

```js
db.setIf('config.version', 1, { version: 2 });        // true the first time
db.setIf('config.version', 1, { version: 3 });        // false, it is 2 now
db.setIf('lock.owner', Qeed.MISSING, 'worker-7');     // exactly one process wins
db.setIf('queue.size', (n) => n === undefined || n < 10, 0);
```

## Batch reads and writes

```js
db.mget(['a', 'b', 'c']);                 // [1, undefined, 3], in the order you asked
db.mset([['a', 1], ['b', 2]]);            // array of set results
db.mset({ a: 1, b: 2 });                  // plain object form
db.mset([{ key: 'a', value: 1, options: { ttl: 60_000 } }]);

db.batch([
  { type: 'set', key: 'user:1', value: { name: 'Ada' } },
  { type: 'inc', key: 'users.count' },
  { type: 'push', key: 'users.log', value: 'ada' },
  { type: 'delete', key: 'user:0' }
]);                                        // one result per operation
```

`mget` is a single query per 400 keys. `mset`, `batch` and its alias `many` run inside one transaction: if any operation throws, none of them are kept.

`seed(fixtures)` fills several namespaces in one call, from an object of namespace to key/value pairs or from rows that need `meta` or a `ttl`. It runs through `bulkLoad`, so it is one transaction, it validates keys and values the way any other write does, and a bad fixture rolls the whole seed back.

```js
db.seed({ users: { ada: { name: 'Ada' }, grace: { name: 'Grace' } }, config: { theme: 'dark' } });
db.seed([{ namespace: 'users', key: 'ada', value: { name: 'Ada' }, meta: { role: 'admin' } }]);
```

It returns `{ count, skipped, namespaces, mode }`. With `overwrite: false` a second run of the same fixtures changes nothing and reports what it skipped, which is what makes it usable from a test setup or a startup path.

`bulkLoad` is the fast path for filling a database from scratch: one transaction, one upsert per row instead of the read-then-write that `set` does, and one `bulk` event for the load rather than an event per row. It takes the same entries as `mset`, and `overwrite: false` keeps existing keys and counts them as skipped.

```js no-run
const report = db.bulkLoad(rows);          // { count, skipped, mode, durationMs }
```

Honest limits: it does not record per-key history and it does not check the per-namespace byte budget as it goes, so when either is switched on the call falls back to the exact `set` path and says `mode: 'set'`. It emits no per-key `set` events. Rows still go through key, TTL, schema and size validation, still clear branch tombstones, still update the search index, and any failure rolls the whole load back.

## Iteration

`iterate` walks a namespace in key order without loading it, fetching one page at a time.

```js
for await (const [key, value] of db.iterate({ prefix: 'user:', batchSize: 500 })) {
  // ...
}

for await (const [key] of db.iterate({ reverse: true, limit: 10 })) {
  // the ten highest keys
}
```

## Locks

Named locks live in the database, so they work across processes and across machines that share the file.

```js
const lock = db.acquireLock('nightly-report', { ttl: 30_000 });
if (lock) {
  try {
    // work
  } finally {
    db.releaseLock('nightly-report', lock.token);
  }
}

db.withLock('nightly-report', () => { /* runs only when the lock was taken */ }, { ttl: 60_000 });

db.renewLock('nightly-report', lock.token, 60_000);
db.locks();        // held locks, without their tokens
db.purgeLocks();   // drop leases that ran out
```

`db.cache.clearPrefix(prefix, { namespace })` drops the cached entries for one key family without touching the rest, which is what a bulk update wants when a whole prefix changed.

A lock is a row with an expiry, so a process that dies while holding one cannot block the others forever. `acquireLock` never waits: it returns `null` when the lock is held. `withLock` throws `LockError` (`QEED_LOCK`) when it cannot get the lock, and releases it even when the callback throws. Its `wait` option blocks the calling thread, so it takes at most 60000 ms; a larger value is refused rather than accepted.

## History and time travel

Open with `history: true` to keep the values a key had before they were replaced or deleted.

```js
const db = new Qeed('app.sqlite', { history: true, historyMaxVersions: 50 });

db.set('doc', { title: 'one' });
db.set('doc', { title: 'two' });

db.history('doc');            // [ { seq: 1, value: { title: 'one' }, op: 'set', recordedAt } ]
db.revert('doc');             // restores the newest stored version, returns true
db.revert('doc', { seq: 1 }); // restores a specific version
db.at(Date.now() - 60_000);   // { 'doc': { title: 'one' }, ... } as the namespace stood a minute ago
```

`historyMaxVersions` caps the versions kept per key (default 50, `0` keeps none). Deleting a key records the deleted value, so `revert` brings a deleted key back. History is off by default because it costs a row per overwrite.

## Compression

```js no-run
const db = new Qeed('app.sqlite', { compression: 'auto', compressAbove: 1024 });
db.set('big', hugeObject);            // stored gzipped, read back as an object
db.set('small', { a: 1 }, { compress: true }); // force it for one write
```

Values larger than `compressAbove` bytes are gzipped when that actually makes them smaller; incompressible values are stored as they are. The `codec` column records what was done, so reads need no configuration.

Compressed values are bytes to SQLite, so the query builder cannot run `json_extract` on them. A handle opened with compression on refuses field filters, sorts and projections with `QueryError` instead of returning a query that quietly misses rows. Filter on `key` or `meta`, or read the value in JavaScript.

## Encryption at rest

```js
const db = new Qeed('app.sqlite', { encryptionKey: process.env.QEED_KEY });

new Qeed('app.sqlite', { encryptionKey: crypto.randomBytes(32) });  // 32 byte key
new Qeed('app.sqlite', { encryptionKey: 'a long passphrase' });      // stretched with scrypt
```

Values are sealed with AES-256-GCM, a fresh random IV per write, and the tag stored with the ciphertext, so a changed byte fails to decrypt instead of returning wrong data. A passphrase is stretched with scrypt against a random salt that Qeed writes into `qeed_meta`.

What this covers and what it does not: values are encrypted, and a passphrase never leaves memory. Keys, namespaces, `meta`, expiry timestamps and row sizes stay readable, because the store still has to find rows by key. Encrypted rows are never added to the full text index. Field queries are refused for the same reason as with compression, and `repair()` refuses to discard rows it cannot decrypt with the current key unless you pass `force: true`.

Rows carry their own codec label, so opening an existing file with a key leaves the rows written before it readable and encrypts the rows written after it. The reverse is refused: a row sealed under a key cannot be read without it, and a row whose codec label was changed by hand throws `QEED_SCHEMA` instead of being returned as bytes.

## Full text search

```js
const db = new Qeed('app.sqlite', { fts: true });

db.set('note:1', { title: 'Groceries', body: 'milk, honey, bread' });
db.search('honey');
// [ { key: 'note:1', namespace: 'default', score: -1.2, snippet: 'milk, <mark>honey</mark>, bread' } ]
```

The index is a SQLite FTS5 table kept in step by every write, delete and clear on a handle opened with `fts: true`. Searches are ranked with `bm25`, return a snippet, and accept `{ namespace, limit, offset, withValues }`.

Every word in the query must appear in the value; the words can be in any order. Query text is tokenised and quoted before it reaches FTS5, so `OR`, `NEAR(`, `*` and quotes in a search string are treated as words, never as operators. Values that are encrypted are not indexed. `rebuildSearchIndex()` rebuilds the index from the rows when a handle without `fts` has written in between.

A query is capped at 32 terms: the first 32 are used and the rest are ignored, because each term is another FTS5 phrase and an unbounded query is a way to make one call do unbounded work. If you need more, run two searches and merge the results.

The snippet is HTML-escaped before the `<mark>` tags go in, so a consumer can render it directly without a stored `<script>` becoming executable.

## Keys

A key is a string of up to 1024 characters that must not contain a NUL byte and must be well-formed Unicode: a lone surrogate is refused with `InvalidKeyError`, because SQLite stores keys as UTF-8 text and an unpaired half would come back as U+FFFD, so the key you read would not be the key you wrote.

## Validation

A schema rule checks a value before it is written. Rules are glob patterns over the key, so one rule can cover a family of keys.

```js no-run
const { validators: v } = Qeed;

db.defineSchema('user:*', v.object({
  name: v.string({ min: 1, max: 80 }),
  age: v.optional(v.integer({ min: 0, max: 150 })),
  tags: v.optional(v.array(v.string(), { max: 10 }))
}));

db.set('user:1', { name: 'Ada' });     // ok
db.set('user:2', { age: 3 });          // ValidationError: name must be a string, received undefined
```

`Qeed.shape({ name: 'string', age: 'int?', address: { city: 'string' } })` is the short way to write that: a field is a type name, a validator you already built, or a nested shape. The type names are `string`, `number`, `int`, `boolean`, `date`, `buffer`, `array`, `object` and `any`; a `?` suffix makes a field optional, `|null` makes it nullable, and both together make it either.

Validators: `any`, `string({ min, max, pattern, enum })`, `number({ min, max })`, `integer`, `boolean`, `buffer({ min, max })`, `date`, `array(item, { min, max, unique })`, `object(shape, { strict, allowNull })`, `record(check, { max })`, `union([...])`, `literal(value)`, `optional(check)`, `nullable(check)`, `predicate(fn)`.

Rules run on every write path, including `inc`, `push`, `merge`, `mset`, `setIf` and `import`, and on the value that would result, not on the input. `db.validate(key, value)` checks without writing.

Keys can be typed the same way. A key schema names the shape of a key and the type of each variable segment, and a key that matches the shape with a segment of the wrong type is refused with `QEED_INVALID_KEY` before anything is written:

```js no-run
db.defineKeySchema('user/:id/:field', { id: 'int', field: 'string' });
db.set('user/42/name', 'Ada');   // ok
db.set('user/abc/name', 'Ada');  // QEED_INVALID_KEY: :id must be an integer
```

Types are `int`, `uuid`, `date` (`YYYY-MM-DD`), `string`, or a `RegExp`.

A key template is the same declaration with the other half attached: it builds a key from typed values and parses one back, so a key is written in exactly one place in your code.

```js
const userKey = Qeed.keyTemplate('user/:id/:field', { id: 'int', field: 'string' });

userKey.build({ id: 42, field: 'name' });   // 'user/42/name'
userKey.parse('user/42/name');              // { id: 42, field: 'name' }, with id as a number
userKey.parse('user/abc/name');             // null
userKey.matches('user/7/age');              // true
```

`build` refuses a value of the wrong type and names the segment it is missing; `parse` returns `null` rather than throwing when a key is not of that shape, so it is safe to try one template after another. A template and a key schema take the same pattern and types, so `db.defineKeySchema(template.pattern, template.types)` makes every write agree with the template. A key whose segment count or literal segments do not match passes untouched, so a schema constrains the keys it describes and no others. `removeKeySchema(pattern)` drops one, `keySchemas()` lists them, and a declaration that cannot be enforced, such as a type for a segment the pattern does not contain, is refused when you make it.

## Integrity and repair

```js
db.verify();
// {
//   ok: true,
//   checks: [ { name: 'sqlite.integrity_check', ok: true, detail: 'ok' }, ... ],
//   problems: [],
//   schemaVersion: 2, keys: 1200, bytes: 402313, durationMs: 8
// }

db.repair({ quarantine: true, rebuildSearch: true, vacuum: true });
// { quarantined: 1, removed: 1, metaCleared: 0, rebuiltSearch: 1200, vacuumed: true, durationMs: 41 }
```

`repair({ readonly: true })` is a report-only pass: it does the same work and writes nothing, and it is the one repair that runs on a handle opened with `{ readonly: true }`, which is the handle you open to inspect a damaged file. The real pass still refuses on that handle with `QEED_READONLY`. It returns the same shape with `readonly: true`, every count that would have changed set to zero, and `wouldQuarantine`, `wouldRemove` and `wouldClearMeta` holding the numbers the real pass would produce, so you can look before you commit to it.

A row whose `meta` is not valid JSON is cleared by `repair` rather than deleted: the meta is not the data, so the value stays and `metaCleared` counts the rows. `verify` still reports the broken meta before repair runs.

Pass `{ quickCheck: true }` to the constructor and the same quick check runs at open, before the first statement is prepared, so a damaged file fails where it is opened rather than halfway through a request. It costs one pass over the file's structure, not over the values.

`vacuum()` rewrites the file. `vacuum({ incremental: true })` frees the pages on the freelist without rewriting, and is refused with `QEED_UNSUPPORTED` when the file was created without `auto_vacuum`, because there is no page map to walk.

`verify` runs `PRAGMA integrity_check`, then decodes every stored value, parses every `meta`, and checks the audit chain when one exists. It reports each problem with the key it belongs to instead of throwing on the first one. `repair` moves unreadable rows into the `qeed_quarantine` table before deleting them, so nothing is silently destroyed.

## Pragma presets

| preset | journal | synchronous | cache_size | busy_timeout |
| --- | --- | --- | --- | --- |
| `fast` | wal | off | -8000 | 5000 |
| `balanced` | wal | normal | -2000 | 5000 |
| `durable` | wal | full | -4000 | 10000 |

```js
new Qeed('app.sqlite', { preset: 'durable' });
new Qeed('app.sqlite', { preset: 'fast', synchronous: 'full' }); // explicit option wins
```

## Indexes on meta

```js
db.set('a', { v: 1 }, { meta: { owner: 'ada' } });
db.createMetaIndex('owner');
db.indexes();                 // every index on the store
db.dropMetaIndex('owner');
```

`createMetaIndex` builds an expression index on `json_extract(meta, '$.owner')`, so filtering on a meta field stops scanning. Field names are validated, and the index name is derived from the field, never from raw input.

## The change log

```js
const db = new Qeed('app.sqlite', { changeLog: true });

db.set('a', 1);
db.delete('a');
db.changes();          // [ { seq: 1, namespace: 'default', key: 'a', op: 'set', ts }, { seq: 2, ... } ]
db.changes({ since: 1 });
db.changeSequence();   // 2
```

Every single-key mutation appends one row to `qeed_change`, in the same transaction as the write. `import` records none, and `repair` records none, whether it removes rows or only rebuilds indexes: both write in bulk outside the change log, so `changes({ since })` and the audit chain do not see them. Other processes can read that table and follow along, which is how a second process notices writes it did not make.

## The audit log

```js
const db = new Qeed('app.sqlite', { audit: true });

db.set('invoice:1', { total: 100 });
db.delete('invoice:1');

db.audit.list(10);        // entries with their hash and the hash before them
db.audit.verify();        // { ok: true, checked: 2, brokenAt: null, reason: null }
db.audit.assertIntact();  // throws IntegrityError when the chain is broken
```

Each entry hashes `prev + timestamp + op + namespace + key` with SHA-256, so an edited, removed or reordered row breaks the chain at the point it was changed, and `verify()` reports where. The log records what happened to which key, never the value. Keys and namespaces are stored in clear text in the audit table, so switch it on where key names are not themselves sensitive.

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

Operators: `=`, `!=`, `>`, `>=`, `<`, `<=` and the names `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `between`, `like`,
`isNull`, `notNull`.

Filterable names are the columns `key`, `namespace`, `createdAt`, `updatedAt`, `expiresAt`, `meta` and `type`, and stored field paths such as `age` or `address.city`. The stored value is reached by naming its field, never by prefixing it with `value`: `where('value.age', 18)` refuses and names `age` instead.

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

```js no-run
await prepareData();
db.transaction(() => db.set('ready', true));
```

## Backup, restore, export, import

`restore` replaces the file under the handle, so it refuses with `QEED_RESTORE_IN_USE` while any other handle on the same file is open, in this process or another one. Each handle registers a sidecar file under `<file>.locks/` holding its pid and process start time, `restore` checks those files and takes an exclusive marker of its own, and a holder is treated as stale and removed only when its pid is gone, is not a positive number, or is alive but with a different start time. A pid that exists but cannot be signalled, which is what another user's process looks like, counts as alive: that is the root-owned service and the unprivileged maintenance process sharing a file, and it must block the restore. Where `/proc` is unavailable and the pid cannot be signalled either, the holder file's own timestamps decide, and a holder unverifiable for more than a day stops blocking so a dead one cannot wedge the file forever. A handle whose file is replaced behind it refuses to write with `QEED_FILE_REPLACED` instead of writing to the file nobody reads. Reads are not checked, deliberately: the check costs a stat on every read, and a detached handle still reads the file it opened, so a long-lived read-only consumer can serve values from a replaced file without a signal. Close every other handle first, so the restore is not refused, and close and reopen a handle you keep for reads across a restore. A handle left open when something else replaces the file, another tool or a restore this process never saw, keeps serving the file it opened, which is why a read-only consumer has to reopen to follow the replace. The lock records are ordinary files in that directory, so anything with write access to it can forge one: a holder naming a live pid blocks a restore, and a restore marker naming a pid that cannot be signalled blocks every open. That is accepted rather than defended, because the same write access can destroy the database outright, and quietly: a file truncated to nothing reopens as an empty database rather than failing.


```js
const demo = new Qeed('restore-demo.sqlite');
demo.set('a', 1);
const copy = demo.backup('restore-demo-copy.sqlite');
copy.verified;   // true, after opening the copy and running integrity_check

demo.restore('restore-demo-copy.sqlite');
demo.get('a');   // still there: the copy replaced the file under this handle
demo.close();

const dump = db.export('dumps/app.ndjson');
db.import('dumps/app.ndjson');
```

- `backup(destination, { overwrite })` uses `VACUUM INTO`, then opens the copy, runs `PRAGMA integrity_check` and confirms the Qeed table exists. A copy that fails verification is deleted and reported as a `BackupError`.
- `restore(source)` verifies the file the same way, then swaps it in and reopens the handle. The cache is cleared.
- `export(destination, { namespace, prefix, overwrite })` streams NDJSON, one JSON object per row, with keyset pagination so memory stays flat on large datasets. The last line is a footer: `{"$qeed":"footer","format":1,"rows":N,"sha256":"..."}`, the SHA-256 of every row line before it. `import` verifies the footer when it is there and refuses a file whose rows or checksum do not match, with `QEED_INTEGRITY` and `reason: 'checksum'`, rolling back the whole import. A file with no footer, such as one written by an older release, still imports and reports `verified: false`.
- `import(source, { format, namespace, overwrite, policy })` applies the whole file in one transaction. A malformed line rolls back the entire import. Rows that already expired are skipped. `policy` is `'skip'` (keep what is here and count the row as skipped), `'overwrite'` (take the file's row, the default) or `'newer'` (take it only when its `updatedAt` is newer than the stored row). `overwrite: false` still means `'skip'`; an unknown policy is refused before any row is read.
- `format` is how another program's file gets in. `'ndjson'`, the default, is Qeed's own export: one JSON object per line with `namespace`, `key` and `value`, plus the optional `type`, `meta`, `expiresAt`, `createdAt` and `updatedAt`, and a namespace is required on every line. `'json'` takes a whole JSON document: an object of `key: value` pairs, a single `{ key, value }` record, or an array of records. `'jsonl'` is one JSON record per line without the namespace requirement. `'csv'` takes a header row with `key` and `value` columns, and the optional `namespace`, `ttl`, `expires_at` and `meta` columns that `exportCSV` writes, so a CSV export imports back. In `'json'`, `'jsonl'` and `'csv'` a record without a namespace goes to `'default'`, or to the one you pass as `namespace`, and `ttl` (milliseconds from now) is accepted next to `expiresAt`. CSV values are parsed as JSON when they parse and kept as strings when they do not, and a Buffer has no CSV form, so a binary value belongs in NDJSON.

Neither in-memory databases nor `restore` on them is supported, because there is no file to write or replace.

## Events and watchers

```js no-run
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

A listener that throws never breaks a write: the error goes to `error` listeners if any exist, and is otherwise dropped. An `error` listener that throws is dropped the same way. Watchers are not persisted. They see writes made through the handle that owns the listener: events are per handle, so a write through a second handle in the same process does not reach them even though the cache does. Use `watchShared` or a change log for that.

## Command line

The package installs a `qeed` command, so a database can be read and repaired without writing a script.

```bash
qeed set app.sqlite user:1 '{"name":"Ada"}'
qeed get app.sqlite user:1
qeed keys app.sqlite --prefix user:
qeed inc app.sqlite visits --by 2
echo '{"from":"stdin"}' | qeed set app.sqlite piped -
qeed query app.sqlite --where 'age>=30' --pluck key
qeed search app.sqlite milk --fts
qeed verify app.sqlite --json
qeed backup app.sqlite copy.sqlite
qeed maintain app.sqlite --every 86400000
qeed import app.sqlite rows.csv --format csv
```

`qeed --help` lists every command. Exit codes: `0` ok, `1` error, `2` usage, `3` key not found, so a shell script can branch on a missing key. `--json` prints machine readable output. The `init` command takes a directory rather than a file. `import` takes `--format ndjson|json|jsonl|csv`, and `maintain` takes `--every MS`. The flags are `--namespace`, `--history`, `--fts`, `--audit`, `--change-log`, `--compress`, `--key`, `--preset` and `--readonly`; the tuning options (`maxValueSize`, `cacheEntries`, `cacheEnabled`, `cacheMaxBytes`, `cacheConsistency`, `busyTimeout`, `sqliteCacheSize`, `journalMode`, `synchronous`, `sweeperInterval`, `autoSweep`, `fileMustExist`, `maxKeys`, `historyMaxVersions`, `compressAbove`) have no flag, so set them in code.

## Worker threads

A synchronous library blocks the event loop for as long as a call takes. `QeedWorker` moves the database into a worker thread and gives you promises back.

```js
const { QeedWorker } = require('@na3san/qeed/worker');

const db = new QeedWorker('app.sqlite', { cacheConsistency: 'file' });
await db.ready();
await db.set('user:1', { name: 'Ada' });
const user = await db.get('user:1');
await db.close();
```

Every operation returns a promise, errors arrive as the same `QeedError` subclasses with the same codes, and two workers on one file are two connections, so the cross-process rules apply. Arguments cross a structured clone boundary, so functions cannot be passed; `QeedWorker` rejects them with `QEED_VALIDATION` instead of letting a `DataCloneError` escape from `postMessage`.

## HTTP server

```js no-run
const db = new Qeed('app.sqlite');
const app = db.listen({ port: 8080, token: process.env.QEED_TOKEN });
await app.ready();
console.log(app.url);   // http://127.0.0.1:8080
await app.close();
```

| method | path | meaning |
| --- | --- | --- |
| `GET` | `/v1/health` | liveness, version, namespace |
| `GET` | `/v1/stats` | the same report as `stats()`, with the `file` path removed |
| `GET` | `/v1/keys?prefix=&limit=&offset=` | key list |
| `GET` | `/v1/kv/:key` | one value, `404` when missing |
| `PUT` | `/v1/kv/:key` | store a value; body is the value or `{ value, ttl, meta }` |
| `POST` | `/v1/kv/:key` | `{ op: 'inc' \| 'dec' \| 'push' \| 'pull' \| 'merge' \| 'setIf', ... }` |
| `DELETE` | `/v1/kv/:key` | delete |
| `POST` | `/v1/mget`, `/v1/mset`, `/v1/search`, `/v1/verify` | batched reads, writes, search and checks |
| `GET` | `/v1/changes?since=` | the change log |
| `GET` | `/v1/history/:key` | stored versions |

It binds to `127.0.0.1` by default. With a token, every request needs `Authorization: Bearer <token>`, compared in constant time. Binding to a public address without a token throws `ServerError` unless you pass `allowUnauthenticated: true`, and a token shorter than 16 characters is refused. Request bodies are capped (`maxBodyBytes`, `maxValueSize + 64 KB` by default) and an oversized body gets `413` with the connection closed. Keys travel URL encoded, so `a/b` is `/v1/kv/a%2Fb`.

## Cross-process watch and live queries

```js
// Follow the change log instead of the local events, so writes from another process show up.
const stop = db.watchShared('user:*', ({ key, op, seq }) => {}, { interval: 250 });

// Re-run a query whenever the data behind it changes.
const live = db.liveQuery(
  () => db.query().where('status', 'open').count(),
  (count, previous) => console.log(`${previous} -> ${count}`),
  { poll: 1000 }
);
live.refresh();
live.stop();
```

`watchShared` polls `qeed_change`, so the writing handle has to run with `changeLog: true`. It reports `set`, `delete` and `clear` entries, filters by glob and namespace, and never fires for writes made before it started unless you pass `since`.

`liveQuery` accepts a function or an object with a `get()` method as its source (anything else could never change, so it is refused with `QEED_VALIDATION`), compares each result with the last one by deep equality, and calls your listener only when the result actually changed. Local writes trigger it through the events system; `poll` adds the change log so another process's writes count too. `refresh()` forces a re-run, `stop()` removes every listener it added.

## Job queue

A queue lives in the same database as everything else, so a job and the state it changes commit together.

```js
const queue = db.queue('email', { lease: 60_000, delay: 1_000, maxDelay: 60_000 });

queue.add({ to: 'ada@example.com' }, { priority: 10 });
queue.add({ to: 'grace@example.com' }, { delay: 5 * 60_000 });   // due in five minutes

const job = queue.claim();          // null when nothing is due
if (job) {
  try {
    send(job.payload);
    queue.complete(job.id);
  } catch (error) {
    queue.fail(job.id, error);      // retry with backoff, or give up
  }
}

// Or let the queue drive the loop.
queue.process((job) => send(job.payload));
```

| method | meaning |
| --- | --- |
| `add(payload, { delay, priority, maxAttempts, id, ttl })` | queue a job; higher priority runs first, ties run in the order they were added |
| `claim({ worker })` | take the next due job and hold it for `lease` milliseconds |
| `complete(id)` / `fail(id, error)` | finish, or retry with backoff until `maxAttempts` |
| `process(handler, { max })` | claim and run until nothing is due |
| `cron(expression, payload)` / `tick()` | a five field cron schedule that turns into jobs |
| `schedules()` / `unschedule(id)` | list and remove recurring schedules |
| `stats()` / `list({ state })` / `remove(id)` / `retryFailed()` | inspection and repair |

Claiming is a transaction, so two processes, or two workers, never take the same job. A job claimed by a process that dies is picked up again once its lease runs out. `process` leaves a job that just failed for the next drain, so a short backoff cannot burn every attempt in one go.

Backoff defaults to exponential: 1 s, 2 s, 4 s and so on, capped at 60 s, with 20% jitter either way. `backoff: 'fixed'` keeps it constant. Cron expressions are the usual five fields (`minute hour day month weekday`) with `*`, lists, ranges and steps; `nextCronTime` is exact to the minute, and a schedule that can never match throws instead of silently never firing.

## What Qeed does not do

Six ceilings, in one place, each with the reason it is where it is. Everything else in this README is a promise the code keeps.

A wrong encryption passphrase is not a broken file: the database opens, every read throws `QEED_DECRYPT`, and `verify()` reports the `rows.readable` check false with a count of unreadable rows.

| what | the ceiling | why |
| --- | --- | --- |
| Branch merge | A delete made inside the branch reaches the live file through a tombstone, and a live write newer than that delete wins. A deletion made on the live file after the branch was made is still respected. | `export`/`import` of NDJSON rows does not carry tombstones yet, so a merge that travels through an export file rather than the branch file cannot see a delete; the branch file and `dump` both carry them. |
| Sharded queries | A shard read is capped at 10,000 rows, so a page whose `offset + limit` passes it throws `QEED_QUERY` instead of returning a short page. There is no cross-shard transaction. | The merge can only be correct if every shard returns its full match set. A cross-shard transaction needs a two-phase commit over files, which SQLite does not give for free. |
| CRDT sync | No network transport: you carry operations between replicas yourself, and the file transport assumes something you trust moves the file and does not lock it. Compaction keeps every seq-insert. | Transport, peer authentication and a snapshot protocol are a different project from a store. Keeping every seq-insert is what makes convergence safe without snapshots. |
| Cluster | One file, one lease, one leader. No quorum, no membership change, no log compaction. It is not Raft. | A real cluster needs a transport and a quorum, which is the same missing piece as CRDT sync. |
| Vector search | The default is an exact scan. The optional index is ours (deterministic k-means), it goes stale on any write, and at one probe it finds about 40% of the true top ten on random data. | `sqlite-vec` is a native extension; this build ships no native extension. The index is honest about what it trades. |
| Branch tombstones | Every delete writes a tombstone row and nothing prunes them: 300 set/delete cycles leave 300 tombstones, and `export` and `dump` carry them, so a workload that churns keys grows that table without bound. | A tombstone is the only record that a key was deleted rather than never written, and a merge cannot tell the difference without it. Pruning them safely needs a watermark per branch, which is not in this release. |
| AI memory | No model is bundled. The default embedder hashes tokens, so it is lexical and cannot connect synonyms. Nothing is extracted or summarised for you. | Shipping a model means shipping weights, a licence and a size the package cannot carry. |

## What a value round trip does not keep

Values are stored as JSON, with one exception: a top level `Buffer` is stored as raw bytes and comes back as a `Buffer`. Everything else goes through `JSON.stringify` and `JSON.parse`, so a few things do not survive:

- `-0` comes back as `0`.
- An integer above `Number.MAX_SAFE_INTEGER` loses precision. `inc` and `dec` refuse a result outside the safe range; `set` does not, so store money in cents or as a string.
- A `Buffer` nested inside an object or array becomes `{ type: 'Buffer', data: [...] }` on the way back. Store binary at the top level if you need it intact.
- `undefined` inside an object is dropped, a `Map` or `Set` becomes `{}`, and a `Date` becomes an ISO string.

These are limits of JSON, not of the storage layer; the README states them rather than pretending otherwise.

## Sharding

`Qeed.sharded(files)` routes keys across several files by hashing the key with FNV-1a.

```js no-run
const store = Qeed.sharded(['data/0.sqlite', 'data/1.sqlite', 'data/2.sqlite']);

store.set('user:1', { name: 'Ada' });
store.get('user:1');                      // routed to the same shard
store.mget(['user:1', 'user:2']);         // grouped per shard, order preserved
store.mset([['a', 1], ['b', 2]]);         // one transaction per shard
store.keys();                             // merged and sorted
store.count();                            // summed across shards, agrees with query().count()
store.stats();                            // totals and per shard counts
```

What it is not: there are no cross-shard transactions. An `mset` that spans shards is one transaction per shard, so a failure in the second shard leaves the first committed. `query()` runs on every shard and merges, `count()` sums, and locks are routed by lock name, so all three work across shards. `rebalance(files)` copies every key into a new shard count with its meta and expiry intact; it copies rather than moves, so the old files keep their data until you delete them, and it is not atomic across the swap. Point it at a fresh set of files: if a target file is also one of the source shards, every key that moves into it lands twice, because the copy is an upsert next to the row it came from.

## Querying and locking across shards

```js no-run
const sharded = Qeed.sharded(['a.sqlite', 'b.sqlite', 'c.sqlite']);

sharded.query().where('done', false).sort('createdAt', 'desc').limit(20).get();
sharded.query().count();
sharded.query({ limit: 20, offset: 40 });  // the window applies to the merged result

sharded.withLock('job:42', () => run(job), { ttl: 30_000 });
```

A sharded query runs on every shard, then merges: rows come back in key order, `sort` orders the merged set, and `limit`/`offset` apply to the merged result rather than to each shard, so a page is a page of the whole.

One ceiling: a shard read is capped at 10,000 rows, so a sharded query whose `offset + limit` passes 10,000, or whose merged result would need more than 10,000 rows from one shard, throws `QEED_QUERY` instead of returning a short page. Narrow the filter or page with a smaller offset. Silent truncation would answer a different question than the one asked. `count()` sums the shards. The chainable surface is `where`, `orWhere`, `prefix`, `sort` (also `orderBy`), `limit`, `offset`, `select`, `pluck`, then `get`/`all`/`first`/`count`/`exists`.

Locks are routed by the hash of the lock name, so every process that asks for the same name reaches the same shard file and they agree on who holds it. `acquireLock`, `releaseLock`, `renewLock`, `withLock`, `locks()` and `purgeLocks()` all work that way.

Changing the shard count means rewriting the keys, because the hash depends on it:

```js
const old = Qeed.sharded(['a.sqlite', 'b.sqlite', 'c.sqlite', 'd.sqlite']);
old.rebalance(['one.sqlite', 'two.sqlite'], { verify: true });
// { from: 4, to: 2, keys: 50, written: 50, skipped: 0, verified: 50 }
```

`rebalance` copies every key, in every namespace, into the new shard set at its new home, and with `verify: true` it reads each value back and checks the total. It refuses a target that already holds data unless you pass `overwrite: true`, and it never deletes from the source: you point the application at the new files once the copy has been verified.

It refuses with `QEED_LOCK` while any shard of this store, or any file it is about to write into, holds a live lease, naming the locks it found: a lease belongs to the shard it was taken on, not to the key, so carrying it across a reorganisation would silently drop it. Release the leases and rebalance.

What a rebalance carries is the keys, their TTL and their `meta`. It does not carry history, the audit chain, the change log, tombstones or the full-text index: those live per file and stay behind in the old shards.

What is still missing: a transaction that spans shards. `mset` across shards is one transaction per shard, so a failure in the second leaves the first committed; if you need that guarantee, keep the related keys in one shard or use one file.

## Branching and rotating backups

```js no-run
db.branch('before-migration');      // a verified copy under .qeed-branches/
db.branches();                      // name, path, size, modifiedAt
db.checkout('before-migration');    // replace the current file with the branch
db.dropBranch('before-migration');

db.backupRotating('/var/backups/qeed', { keep: 7 });
// { path, kept: 7, removed: [...] }
```

A branch is a full copy of the file written with `VACUUM INTO` and verified, not a copy-on-write fork: it costs the size of the database and does not follow later writes. Checkout replaces the live file, so it is a restore.

Merging a branch back is last-write-wins per key, with the strategy named:

```js no-run
db.mergeBranch('before-migration');                      // newest write per key wins
db.mergeBranch('before-migration', { strategy: 'ours' });  // only fill keys we do not have
db.mergeBranch('before-migration', { strategy: 'branch' }); // the branch wins every shared key
db.mergeBranch('before-migration', { dryRun: true });      // report, write nothing
// { branch, strategy, scanned, added, updated, kept, skipped, conflicts, durationMs }
```

It merges values. A key deleted on the live file after the branch was made is not written back: `branch()` writes a sidecar next to the branch copy, `.qeed-branches/<file>.<name>.sqlite.keys.json`, listing the keys that existed at branch time, and a key in that list that is missing from the live file now counts as `deleted` in the report and is skipped. `{ readd: true }` restores the old behaviour on purpose. A key deleted inside the branch is carried to the live file by a tombstone: `delete` writes a row into `qeed_tombstones` with the time of the delete, and `mergeBranch` removes the live key when that tombstone is newer than the live row. A live write made after the branch's delete wins, and the key is reported in `conflicts` with `winner: 'ours'`. Writing a key again clears its tombstone, `tombstones()` lists them, and a `dump` carries them so a rebuilt file knows what was deleted. If the sidecar is missing or cannot be parsed, the merge cannot tell a deletion from a key that never existed and falls back to writing the branch's copy back, which resurrects it. `dropBranch` removes the sidecar with the branch. Keys that expired in the branch are skipped. The timestamps come from each file's own `updated_at`, so the newer write wins even when both sides changed the same key, and `conflicts` lists those keys with which side won.

## Vectors

```js no-run
const vectors = db.vectors({ metric: 'cosine' });

vectors.set('doc:1', embedding);          // number[] or Float32Array
vectors.nearest(query, { k: 5 });         // [{ key: 'doc:1', score: 0.93 }, ...]
vectors.get('doc:1');                     // Float32Array
vectors.remove('doc:1');
```

One prefix must not be a prefix of another prefix used on the same namespace. A stored key is the prefix followed by the key with no separator, so a store at `v` also reads the rows of a store at `ve`, under truncated names, and if the two hold different lengths the outer store's `nearest` refuses with a message naming the prefix that holds the odd vector. Use prefixes that cannot be one another's prefix, such as `vec:a:` and `vec:b:`.

Two key names in a namespace belong to the vector store itself and are not data: `vecdims:<prefix>` holds the length the prefix was first written at, and `vecindex:<prefix>` holds the index `buildIndex()` writes. They live in the namespace you call the store with, so they appear in `keys()` and in a dump, and every scan, `count()`, `buildIndex()` and indexed search skips them. A vector key that would land on either name is refused with `QEED_VALIDATION`, so a caller cannot shadow the bookkeeping by accident. Neither name collides with a normal key under any prefix: with `prefix: 'v'` the reserved names are `vecdims:v` and `vecindex:v`, and a key of `ecdims:v` is the only way to reach one, which is refused.

Vectors are stored as Float32 Buffers. One prefix holds one dimension: the first write records the length and a later write of a different length is refused with `QEED_VALIDATION` naming both, because a single wrong-length vector makes every later search on that prefix fail. A different length needs a different prefix. `nearest` still accepts `skipMismatched: true` for a store that already holds mixed lengths from an older version, and it refuses mixed lengths without it. By default `nearest` is a **brute force** scan: it reads every vector under the prefix, scores it, sorts and returns the top k. `k` is the count, and `limit` is accepted as a name for the same thing; a count of `0` returns an empty list rather than a default page. Every vector under the prefix must have the same length as the query, and a store that holds two lengths is refused with `QEED_VALIDATION` naming both, rather than quietly returning the rows that happened to match: pass `skipMismatched: true` to compare only the vectors of the query's length.

There is also an optional index, for when that scan stops being acceptable:

```js no-run
db.vectors().buildIndex();                       // k-means over the vectors, sqrt(n) lists by default
db.vectors().nearest(query, { k: 5, index: true, nprobe: 3 });
db.vectors().indexStats();                       // { present, stale, vectors, lists, dims, builtAt }
db.vectors().dropIndex();
```

`buildIndex({ lists })` clusters the vectors into lists with deterministic k-means (no random seed, so a rebuild on the same data gives the same lists) and stores the centroids and the assignments in the same file. A search with `index: true` scores the centroids, probes `nprobe` of the closest lists (a quarter of them by default) and scores only the members of those lists, so it reads a fraction of the vectors.

What that costs: it is **approximate**. Probing every list gives exactly the same answer as the scan, and probing fewer trades recall for speed; how much depends on how well your vectors cluster, and on random data recall at `nprobe: 1` is around 40% of the true top ten. The index is also **stale** as soon as a vector is added or removed: `indexStats().stale` says so, `nearest({ index: true })` refuses with `QEED_INDEX_STALE` rather than answering from an out-of-date index, and the plain scan keeps working in the meantime. Nothing rebuilds it for you.

What it is not: it is not `sqlite-vec`, not HNSW, and not a graph index. There is no incremental insert into the index, no deletion handling, no product quantisation, and the whole index is rewritten by `buildIndex()`. At a few thousand vectors of a few hundred dimensions the scan is usually fine; the index is there for the tens of thousands where it is not.

## CRDT sync

`db.crdt()` is a replicated document layer: several replicas of the same document take writes while disconnected, exchange operations later, and end up with the same value. The data types and the merge are here; the transport is yours.

```js no-run
const replica = db.crdt({ replicaId: 'phone' });   // stable per replica, generated when omitted
const doc = replica.doc('note');

doc.set('title', 'Groceries');       // last writer wins
doc.add('tags', 'home');             // a set: concurrent adds both survive
doc.insert('items', 0, 'milk');      // an ordered list

replica.compact();                   // rewrite the log as a minimal equivalent set
replica.exportOps();                 // operations to send
replica.applyOps(incoming);          // operations received
replica.sync(otherReplica);          // exchange both ways in one call
// { sent: 3, received: 1 }
```

**Per-field clocks.** Every operation carries a hybrid logical clock: wall clock milliseconds, a counter for events inside the same millisecond, and the replica id as the final tie break. The clock never goes backwards and it moves forward to cover anything a peer has seen, so the order is the same on every replica.

**The conflict policy, per type:**

| field type | merge rule | what a conflict looks like |
| --- | --- | --- |
| scalar (`set`) | last writer wins, by clock | the later clock wins everywhere; the earlier value is gone |
| set (`add`/`remove`) | OR-Set with a tag per add | an add that the remover never saw survives the remove; removing an element both saw removes it everywhere |
| list (`insert`/`deleteAt`) | RGA: each entry names the entry it was inserted after | concurrent inserts at the same position are ordered by clock, newest closest to the anchor, so every replica builds the same list |

An insert whose anchor has not arrived yet sits at the root of the list until the anchor shows up, so no operation is ever dropped. Deleting an entry leaves its children in place, as RGA does.

**Convergence** is proved two ways in `test/crdt.test.js`: two divergent replicas receive the same operations in opposite orders and must agree, and a randomised test does the same across 100 seeds with three replicas, random edits and a random sync order. `test/fuzz.test.js` adds 120 more: random edits, shuffled delivery, and garbage mixed into a valid stream.

**What a merge discarded.** A register resolves by clock, so the losing write is gone from the document but still in the log until compaction. `replica.conflicts()` reports it: one entry per field that more than one replica wrote, carrying `{ doc, field, winner, discarded }`, where `winner` and each entry of `discarded` hold `{ replica, value, clock }`.

```js no-run
const doc = replica.doc('profile');
doc.conflicts();                     // every contested field in this document
replica.conflicts({ doc: 'profile' }); // the same, from the replica
```

Read it as "these writes lost", not as "these writes were concurrent": without vector clocks the library cannot tell a write made while disconnected from one made later on another device, and the clock only orders them. `compact()` drops the losing register, so the report empties once the log is compacted, and the test suite pins that behaviour - if you need the history of a field, read it before compacting.

**Compaction.** `replica.compact({ doc })` rewrites the log as a minimal equivalent operation set: a superseded register is dropped, a set add that a remove already suppresses is dropped, and an insert that is deleted with no live entry anchored to it is dropped. Every delete and every remove is kept, and the clocks are untouched, so a replica that syncs afterwards still converges, and an old operation that arrives late is still suppressed by the tombstone that covered it. What survives is the live state plus the tombstones, not a constant: a document that is edited and pruned forever still accumulates deletes.

**Moving operations between machines.** There is a file transport for a shared folder, a synced drive or a USB stick:

```js no-run
replica.exportTo('/shared/phone.ndjson');                    // header plus one operation per line
replica.exportTo('/shared/phone.ndjson', { append: true });   // accumulate a stream instead
replica.applyFrom('/shared/laptop.ndjson');                   // { applied, skipped, malformed, headers }
```

The file starts with a header that names the format and the version, so a file from another version is refused instead of half-applied, and a line that is not JSON is counted in `malformed` rather than crashing the import.

**What this does not do.** There is no network transport: no sockets, no gossip, no presence and no authentication of a peer. The file transport assumes the folder is moved by something you trust, and it does not lock or claim files, so two writers on one file will interleave. `exportOps()` sends every operation still in the log and `sync()` is a full exchange, so without a `compact()` the log grows with the edit history. There is no schema and no validation of document shape beyond field and document names. Two replicas must not share a `replicaId`. Nothing here makes a single `Qeed` file safe for two writers over a network: the file is still SQLite on one disk, and `crdt()` gives you replicated documents, not a distributed database.

## Consensus clustering

`db.cluster('jobs')` gives one file a single writer at a time: a lease based leader, a fence for every leadership term, and an append-only log the leader writes inside the same transaction as the change it describes. It coordinates the handles on one SQLite file. It is not Raft, and it does not talk to another machine. The name is required, one to 64 characters, and two names over the same file are two independent clusters.

```js no-run
const node = db.cluster('jobs', { nodeId: 'worker-1', lease: 10_000 });

node.join();                       // register this node
node.campaign();                   // { elected: true, term: 1, fence: 1 }
node.isLeader();                   // true while the lease holds
node.renew();                      // extend the lease, false once another node took over

node.write(() => db.inc('jobs:done'), { kind: 'job-done', payload: { id: 7 } });
// { index: 1, term: 1, fence: 1, result: 1 }

node.exportLog({ since: lastIndex });  // entries a follower is missing
follower.applyLog(entries, handler);   // refuses a hole, skips a resend
node.status();                         // leader, term, fence, members, log length
```

**What it actually gives you.** Every write that goes through `write()` is refused unless the calling node holds an unexpired lease, so two workers on one file cannot both mutate shared state through it. Each successful write appends a numbered log entry in the same transaction, so the change and its record commit or roll back together, and a callback that throws burns no index. The term is monotonic, and the term doubles as the **fence**: a stale leader that thinks it still leads is refused by `write({ fence })` once another node has taken the lease.

**The ceiling, plainly.** This is coordination between handles on one file, not consensus across a network:

- **No transport.** Nothing here sends a message to another machine. Followers read `exportLog()` and apply it; how those bytes travel, and whether they arrive at all, is yours to arrange.
- **No quorum.** With one file there is one copy of the truth, so there is nothing to vote on. There is no majority, no replicated log across nodes, no leader election among machines, and no partition tolerance: a machine that cannot reach the file simply is not in the cluster.
- **Leases depend on the host clock.** A lease that expires early or late is a leadership that ends early or late. Skewed clocks between hosts sharing a network file will misbehave, and nothing here detects it.
- **The file is still one writer.** Leadership serialises the code that goes through `write()`; it does not make SQLite concurrent. Every write still takes the single write lock.
- **No log compaction, no snapshots, no membership change protocol.** The log grows forever, a slow follower can only be caught up by replaying it, and removing a node is `leave()` plus your own bookkeeping.
- **Not Raft.** No randomised election timeouts, no log matching invariant across peers, no pre-vote, no persistent vote state per node. Calling it Raft would be a lie.

If you need agreement across machines, the honest answer is a real consensus system (etcd, Consul, Raft in your service) and Qeed as local storage, not this.

## Agent memory

`db.memory()` is a memory an agent can write to and recall from: text stored with a vector, one query that searches by words and by vector together, a reranking step, and a policy for what is forgotten.

```js no-run
const memory = db.memory('notes', {
  embedder: hashingEmbedder({ dims: 256 }), // or your own { embed(text) }
  halfLife: 7 * 24 * 60 * 60 * 1000,        // ranking weight halves in a week
  maxItems: 500,                             // capacity, enforced as memories are added
  ttl: 90 * 24 * 60 * 60 * 1000              // forget anything older than 90 days
});

memory.remember('the deploy key rotates every friday', { importance: 0.9, meta: { topic: 'ops' } });
memory.recall('when does the deploy key rotate', { k: 3 });
// { hits: [{ id, text, score, lexical, semantic, overlap, recency, ... }], sources: { lexical: 2, semantic: 3 } }

memory.prune();      // { expired, evicted, kept }
memory.forget(id);
memory.stats();      // { items, vectors, ttl, maxItems, halfLife }
```

**One query, two paths.** `recall` runs the query against the full text index and against the vectors, fuses the two rankings with reciprocal rank fusion, multiplies by importance and a recency decay, then reranks. The lexical side is searched term by term, because the index matches every term at once and a natural language question rarely does. Without a full text index the vector path still answers, and `sources` says how many hits each path contributed.

**Reranking.** The default reranker adds token overlap to the fused score, so an exact word match beats a vector neighbour that shares nothing with the query. Pass `rerank(query, candidates)` to replace it; it receives the candidate pool and must return an array.

**Near duplicates.** With `dedupe: 0.95` (a cosine threshold), `remember` first looks at the closest stored vectors and, when one is that close, folds the new memory into it instead of adding a second: the higher importance wins, the metadata is merged, the creation time is kept, and the result comes back with `merged: true` and the id it landed on. Without the option nothing is merged. It is a similarity threshold, not a model, so how well it catches duplicates depends on the embedder you plug in.

**The provider is pluggable.** `embedder` is any synchronous `(text) => vector` or an object with `embed(text)`. Nothing is hardcoded to a vendor and nothing calls the network. The default is `hashingEmbedder`, which hashes tokens into buckets: it is **lexical, not semantic**, so "car" and "automobile" do not land near each other. For real semantic recall, pass an embedding model. Because this library is synchronous, an asynchronous provider is used out of band: compute the vector yourself and pass it with `remember(text, { vector })`.

**What is remembered and what is forgotten.** Every memory carries `importance` (0 to 1), `createdAt`, `lastAccessAt` and a `hits` count; a recall counts as use. Forgetting is a policy, not a chore: `ttl` expires memories by age, `maxItems` keeps the highest scoring ones (importance x recency x hits) and is applied as you add, and `prune()` runs both on demand. Nothing is summarised, merged or rewritten for you.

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
| `QeedError` | `QEED_ERROR`, `QEED_CLOSED`, `QEED_READONLY`, `QEED_SCHEMA`, `QEED_OPEN`, `QEED_BUSY`, `QEED_WRITE`, `QEED_CORRUPT`, `QEED_RESTORE_IN_USE`, `QEED_FILE_REPLACED` |
| `InvalidKeyError` | `QEED_INVALID_KEY` |
| `InvalidValueError` | `QEED_INVALID_VALUE` |
| `ValidationError` | `QEED_VALIDATION` |
| `TransactionError` | `QEED_TRANSACTION` |
| `QueryError` | `QEED_QUERY` |
| `BackupError` | `QEED_BACKUP` |
| `CacheError` | `QEED_CACHE` |
| `ClusterError` | `QEED_CLUSTER` |
| `NotLeaderError` | `QEED_NOT_LEADER` |
| `DecryptionError` | `QEED_DECRYPT` |
| `LockError` | `QEED_LOCK` |
| `SearchError` | `QEED_SEARCH` |
| `IntegrityError` | `QEED_INTEGRITY` |
| `ServerError` | `QEED_SERVER` |
| `QueueError` | `QEED_QUEUE` |

Messages describe the problem in terms of the call you made. They never include file paths, SQL text or SQLite internals. Every error has `toJSON()` for logging.

Every code, what it means, and the status the HTTP server answers with:

| code | meaning | HTTP |
| --- | --- | --- |
| `QEED_INVALID_KEY` | the key is empty, too long, or not a string | 400 |
| `QEED_INVALID_VALUE` | the value is not serialisable, too large, or the wrong type for the call | 400 |
| `QEED_VALIDATION` | an argument or option is out of range or the wrong shape | 400 |
| `QEED_SCOPE` | a scoped handle was asked for a key, namespace or method outside what it reaches | 403 |
| `QEED_UNEXPECTED_WRITE` | `assertNoWrite` saw a write during a function that should only read | 500 |
| `QEED_QUERY` | the query builder or the SQL it produced was refused | 400 |
| `QEED_SEARCH` | the search index is missing or the query is not usable | 400 |
| `QEED_UNSUPPORTED` | the operation does not apply to this file or handle | 400 |
| `QEED_EXISTS` | the target already exists and no overwrite was asked for | 400 |
| `QEED_NOT_EMPTY` | the target shards already hold data | 400 |
| `QEED_PAYLOAD` | a request body is larger than the server's cap | 413 |
| `QEED_NOT_FOUND` | the key or file is not there | 404 |
| `QEED_NO_ROUTE` | the server has no such endpoint | 404 |
| `QEED_UNAUTHORIZED` | a missing or wrong bearer token | 401 |
| `QEED_READONLY` | a write was attempted on a read-only handle | 403 |
| `QEED_LOCK` | a lock is held by another holder | 409 |
| `QEED_BUSY` | another process holds the write lock | 409 |
| `QEED_RESTORE_IN_USE` | a restore was attempted while another handle on the same file is open, in this process or another one, or a handle was opened while another process is restoring that file | 409 |
| `QEED_FILE_REPLACED` | the database file was replaced after this handle opened, so a write would be lost | 409 |
| `QEED_NOT_LEADER` | the operation has to run on the cluster leader | 409 |
| `QEED_DECRYPT` | a value cannot be decrypted with this key | 422 |
| `QEED_CLOSED` | the handle is closed | 503 |
| `QEED_OPEN` | the file could not be opened, including a file that is not a SQLite database at all, which carries `details.reason: 'not-a-database'` | 500 |
| `QEED_CORRUPT` | a file that starts as a SQLite database but is damaged or cut short, or one that fails the integrity check `quickCheck` runs | 500 |
| `QEED_SCHEMA` | the file holds an incompatible schema, or an unknown codec | 500 |
| `QEED_INTEGRITY` | an integrity check failed | 500 |
| `QEED_BACKUP` | a backup or restore could not be completed | 500 |
| `QEED_TRANSACTION` | a transaction could not be committed or rolled back | 500 |
| `QEED_WRITE` | a write was rejected by the database constraints | 500 |
| `QEED_CACHE` | a cache operation was refused | 500 |
| `QEED_CLUSTER` | the cluster is not in a state that can serve the call | 500 |
| `QEED_QUEUE` | a queue operation was refused | 500 |
| `QEED_VERIFY` | a stored value failed verification | 500 |
| `QEED_IO` | the disk refused a read or a write | 500 |
| `QEED_DISK_FULL` | the disk is full and the write was rolled back | 500 |
| `QEED_CRDT_FILE` | a CRDT transport file is malformed | 400 |
| `QEED_NO_INDEX` | an approximate vector index was asked for and none exists | 400 |
| `QEED_INDEX_STALE` | the vector index no longer matches the rows | 409 |
| `QEED_INDEX_DIMS` | a vector has the wrong number of dimensions | 400 |
| `QEED_SERVER` | the server could not start with those options | 500 |
| `QEED_ERROR` | a failure with no more specific code | 500 |

## Compatibility

Qeed is 1.x. What a release can do to you:

- Within 1.x, documented API is not removed.
- Behaviour changes only where the previous behaviour was wrong.
- Each such change is listed under a `Changed` heading, with what it was and why.

The public surface is the methods on a handle, the `@na3san/qeed/*` subpaths, the `qeed` command and the option keys the tables accept: a change to any of them is a major version. Anything outside those points can change in a minor release. The schema stays version 3, so a file written by 0.3.0 opens here with no migration and a file written here opens in 0.3.0; the schema version stated with each release tells you when a file written by an older version needs migrating.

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

- It does not encrypt the database file. `encryptionKey` seals values with AES-256-GCM, but keys, namespaces, `meta`, expiry timestamps and row sizes stay readable, and the file header, schema and indexes are not protected. Use full-disk encryption or SQLCipher when the whole file has to be opaque.
- It does not authenticate or authorise callers. Anyone who can call the API can read and write every namespace.
- It does not defend against a malicious process that already has write access to the file or the Node process. It defends against malformed data and injected values, not against an attacker with your file permissions.
- It does not run in a browser or in WebAssembly. SQLite itself runs in WASM (the official `@sqlite.org/sqlite-wasm` build runs under Node with FTS5 and JSON, synchronously), but that build has no file VFS, is compiled `THREADSAFE=0`, and does not expose `better-sqlite3`'s driver or backup API, so a Qeed build needs a VFS, a driver adapter and a durability decision first.
- It is not a distributed database. `crdt()` replicates documents as operations you carry between replicas yourself, with no transport and no peer authentication. `compact()` is manual and its bound is honest: it drops superseded registers and set adds that a remove already suppresses, and it keeps every seq-insert, its tombstones included, because dropping an anchor lets a late insert land in a different position on each replica. A list that inserts and deletes a thousand items keeps a thousand inserts.
- It is not a server. Several processes can share one file safely: every write takes SQLite's single write lock, and a read-modify-write holds it for the whole operation, so counters and lists stay correct across processes. What that does not give you is parallelism: a write-heavy workload belongs in one process, or behind the worker thread or the HTTP server that ship with the package.
- It does not sandbox values: a value can be up to `maxValueSize` bytes, and a deeply nested value is rejected past 64 levels.
- It does not protect against SQLite CVEs or better-sqlite3 bugs; keep dependencies patched.
- It does not redact data you store. Without `encryptionKey`, values are in the file in plain text, and the audit log and the change log record key names either way.

## Performance

Qeed does not publish benchmark numbers, because a number from this machine says nothing about yours. What it publishes is the method and a script, so you can run the same measurement on the machine you care about and get an answer you can defend:

```bash
node bench/report.mjs --preset mixed --repeats 5      # median of five runs, plus machine details
node bench/report.mjs --preset smoke --repeats 3      # about a minute
```

The report is a JSON file next to the script: the median, minimum and maximum ops/s for each scenario, with the CPU, core count, memory, platform and Node version it ran on. The method is in `bench/method.md`: the value shape, the key count, the warmup, the number of repeats, what is measured and what is not. The short version is that `set` inside one transaction is about twice as fast as one write per key, a prefix count is nearly free because it walks the index, and a sort on a value field is the expensive one because SQLite evaluates `json_extract` for every candidate row.

Two rules if you publish the output: report the median of at least five runs, and never compare two numbers from different machines, different SQLite builds, or a shared CI runner. The script prints both rules at the end of every report for that reason.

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
npm test           # the whole suite, test/*.test.js
npm run test:hostile  # only the hostile and fuzz suites
npm run bench      # the mixed preset: every scenario once on 100k keys
node bench/bench.js --list                                  # the presets
node bench/bench.js --preset write-heavy --json             # machine readable
QEED_BENCH_KEYS=10000 node bench/bench.js --preset scan     # a smaller scan
```

The README you are reading is part of the suite: `test/readme.test.js` extracts every JavaScript snippet, runs them in order against a real handle in a temporary directory, and fails on the first one that throws, so a snippet that stops working cannot sit here unnoticed. A snippet that is a fragment rather than a complete example, or that needs a port, another process or a directory that does not exist yet, is fenced as `js no-run` and skipped; 35 of the 52 snippets are executed.

Nine test files are case harnesses rather than single tests: `test/hostile.test.js` runs 572 distinct attack cases, `test/fuzz.test.js` 1,045 seeded fuzz cases, and the `test/attack-*.js` files another 806, so 2,423 separate cases run in total. Each case is a different input, not the same test repeated: bad keys, bad namespaces, values JSON cannot hold, prototype pollution, query and FTS operator injection, glob and cron abuse, tampered ciphertext at seven offsets, forged lock tokens, import files that mix valid and invalid lines, malformed CRDT operations and clocks, forged leadership fences and corrupted cluster logs, malformed memory records and bad embedders, and seeded random operation sequences checked against a reference model.

`test/property.test.js` is the other half of the hostile suite: instead of named cases it states properties and runs them over generated inputs, with a seeded generator so a failure is reproducible and a shrinker that reports a smaller failing case. The properties are that a written value comes back unchanged, that `mset` leaves the same state as the same writes one by one, that a delete leaves nothing and repeats safely, that `inc` is additive over any sequence of integers, that a query filter agrees with the same predicate in JavaScript, that an export and import round trip any database, and that two namespaces never see each other's values.

The presets are `smoke` (a second, for CI), `read-heavy`, `write-heavy`, `mixed` (the default) and `scan`; each one names the scenarios it runs, so a write preset does not spend its time on full scans. `--json` prints the same numbers as an object, and `--keys` or `QEED_BENCH_KEYS` overrides the key count. The numbers are this machine's, not a promise about yours.

## Handing code a smaller handle

`db.scope({ namespace, prefix, readonly })` returns a handle that reaches one namespace, one key prefix, or reads only. Code that only needs the `user:` keys can be given a handle that cannot touch anything else, and a mistake is refused rather than silently writing somewhere else:

```js no-run
const users = db.scope({ prefix: 'user:', readonly: true });

users.get('user:1');        // fine
users.keys();               // only the user: keys
users.set('user:2', {});    // QEED_READONLY
users.get('config:theme');  // QEED_SCOPE, not undefined
```

It refuses rather than answering `undefined` for a key outside its prefix, because a silent miss is a lie about the database. `clear()` and `close()` are on a scoped handle only to refuse: both throw `QEED_SCOPE`, since `clear` takes no key and would empty the whole namespace. `describe()` says what the handle reaches.

Honest limit: this is a boundary for code, not a security boundary. Someone who holds the parent handle still has the parent handle, and the scope cannot stop them. Use it to keep a module honest, not to sandbox untrusted code.

## Migrating your own data

`migrate(name, fn)` runs a function once and records that it ran, in the same transaction, so a migration that throws leaves nothing behind and can be retried. The record lives in the `qeed_migrations` namespace, which is reserved: do not write there yourself.

```js
db.migrate('2026-01-add-roles', () => {
  for (const key of db.keys({ prefix: 'user:' })) {
    const user = db.get(key);
    db.set(key, { ...user, role: user.role ?? 'member' });
  }
});

db.migrate('2026-01-add-roles', () => {});   // { name, applied: false }
db.migrations();                             // [{ name, appliedAt }], in the order they ran
```

This is a runner for your data, not for Qeed's own schema, which migrates itself when a file is opened by a newer version. A migration is one synchronous function; a long one holds the write transaction for its whole run, so batch it or accept the pause.

## Asserting that nothing was written

Three reports answer "what is in here" without reading every value into JavaScript: `topPrefixes({ depth, delimiter, limit })` groups the live keys of a namespace by their first segments and returns `{ prefix, keys, bytes }` per group, largest first; `sizeHistogram({ buckets })` counts the live keys into byte buckets with an overflow bucket, so a value that is far too large is visible rather than averaged away; `hotKeys({ limit })` returns the most read keys with their access counts. `hotKeys` reads the cache's own counters, so it only knows keys that are in the cache in this process - with the cache off it returns nothing, which is the honest answer rather than a guess.

`listeners()` reports what is listening without you keeping a list: `{ events: { name: count }, total, watchers, taps }`, where `taps` is the one internal listener the handle keeps. `eventCounts()` counts every emission since the handle opened, whether or not anyone listened, which is how you find out that a `set` listener is firing a hundred times a second. `closeOnExit()` registers `SIGINT` and `SIGTERM` handlers that close the handle and then let the signal do what it would have done, plus an `exit` handler, and returns a function that removes them; a killed process then leaves a file that opens clean.

`assertNoWrite(fn)` runs a function and throws `QEED_UNEXPECTED_WRITE` if anything wrote during it, naming what wrote. It is for the test that a read path really is a read path:

```js no-run
db.assertNoWrite(() => db.query().where('team', 'eq', 'core').get());   // fine
db.assertNoWrite(() => db.set('sneaky', 1));                            // QEED_UNEXPECTED_WRITE
```

It counts `set`, `delete`, `clear`, `expire`, `import`, `restore` and `bulk` as writes. An `expire` counts because reading a key whose ttl has passed deletes the row, which is a write; the function still returns its value, and if the function throws its own error, that error is what you see. It watches this process only: a write from another process against the same file is invisible to it, and the write itself is not rolled back, so use it to prove a code path, not to enforce a policy.

## Debugging and deprecations

`debug: true` emits a `debug` event with `{ area, message, data, at }` for the things that happen while you hold a handle: an export, an import, a backup, a transaction rollback, a close. It does not log every write, because that is what `onQuery`, `record()` and the change log are for, and it cannot report the open itself, because the handle does not exist until the constructor returns.

```js
const db = new Qeed('app.sqlite', { debug: true });
db.on('debug', ({ area, message, data }) => console.error(area, message, data));
```

`Qeed.deprecate(name, message)` is the matching channel for your own code and for anything built on Qeed. The first use writes one line to stderr and every use is counted, so a deprecated path shows up in a test run without flooding it:

```js
const useOldOption = Qeed.deprecate('options.cacheTtl', 'use cacheEntries instead');
useOldOption();                 // warns once, on stderr
Qeed.deprecations();            // [{ name, message, count, warned }]
```

`QEED_SUPPRESS_DEPRECATIONS=1` silences the warning and keeps the count. Nothing in Qeed itself is deprecated in 1.0.2; the channel exists so the first deprecation has somewhere to go.

## A project to start from

`qeed init my-app` writes a starter project into a directory: a store module, a command line front end, a test, a README and a `.gitignore`. It refuses a directory that is not empty unless you pass `--force`, and `--json` reports what it wrote.

```bash
npx @na3san/qeed init my-app
cd my-app && npm install && npm test
```

The project it writes depends on Qeed the way any other project would, so it is a starting point rather than a copy of this repository.

## A project to copy

`examples/projects/notes-api` is a small HTTP service built on Qeed: a store, a `node:http` server, and tests, with no framework in the way. Copy the directory, run `npm install && npm test`, and change `src/store.js` first. The suite copies it to a temporary directory, links it to this checkout and runs its tests, so it cannot drift from the library.

## License

MIT. Copyright (c) 2026 Mr. Na3san.
