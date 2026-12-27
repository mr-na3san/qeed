# Changelog

## 1.0.2

### Fixed

- `@na3san/qeed/worker` ships its own declarations, `types/worker.d.ts`, and the export map points at them. `import { QeedWorker } from '@na3san/qeed/worker'` compiles under strict TypeScript; before, that subpath resolved to `types/index.d.ts`, which declares the handle and has no `QeedWorker`, so the import failed to compile while working at runtime.
- Opening a database on Node.js older than 22 throws a `ValidationError` naming the requirement instead of reaching better-sqlite3's native binding, which crashes the process on those versions with no message. The check runs in the `Qeed` constructor and in the `QeedWorker` constructor, so both report it.

The schema is still version 3. Nothing changed on Node.js 22 and newer.

## 1.0.1

No library code changed in this release. The schema is still version 3.

### Fixed

- `types/index.d.ts` declares `use(plugin)` and `plugins()`, which the handle has had since 0.3.0 and the types never described, and the `Qeed.Plugin` shape they take: a `name` and an `install(handle)` function.
- The README's compatibility section no longer says Qeed is 0.x. It states the 1.x promise the 1.0.0 changelog made.

## 1.0.0

The first stable release. The API, the file format and the behaviour are what 0.39.7 shipped.

### Stability

- The schema stays version 3, so a file written by 0.3.0 opens here with no migration, and a file written here opens in 0.3.0.
- The public surface is the methods on a handle, the `@na3san/qeed/*` subpaths, the `qeed` command and the option keys the tables accept. A change to any of them from here is a major version.

## 0.39.7

No library code changed in this release.

### Documentation

- Key redaction, the query plan layer and the adapter packages are described as the code implements them.

The schema is still version 3.

## 0.39.6

No library code changed in this release.

### Documentation

- Key redaction, the query plan layer and the adapter packages are described as the code implements them.

The schema is still version 3.

## 0.39.5

No library code changed in this release.

### Documentation

- Key redaction, the query plan layer and the adapter packages are described as the code implements them.

The schema is still version 3.

## 0.39.4

No library code changed in this release.

The schema is still version 3.

## 0.39.3

No library code changed in this release.

The schema is still version 3.

## 0.39.2

No library code changed in this release.

The schema is still version 3.

## 0.39.1

No library code changed in this release.

The schema is still version 3.

## 0.39.0

Key redaction and the query plan layer. Both are decided the same way - do the smaller, safer thing and write down why.

### Added

- `{ redactKeys: true }` redacts sensitive key segments at read and export time. The stored row is never altered, so a key you know still reads and nothing is destroyed; a handle opened without the option sees the real keys again. The rule is a segment match on the colon-separated key (`user:1:password` answers `user:1:[redacted]`), a whole-key match falls back to the replacement, `redactPatterns` replaces the default list and `redactReplacement` changes the marker. It covers `keys`, `entries`, `page`, `forEach`, every row the builder returns, `search` (the value is read before the key is redacted, so `withValues` still answers), `inspect`, `stat`, `random`, `hotKeys`, `topPrefixes`, `changes`, `tombstones`, `export` and `exportCSV`. Internal readers go through `_rawKeys`/`_rawEntries`, so the queue, CRDT, cluster, derived values and views keep working on real keys.
- `query().plan()` now returns `verdict` (`index`, `scan`, `temp-btree`, `no-op`, `other`), `indexes` and `warnings`, alongside the estimate it already had. Each warning is `{ code, message }`: `temp-btree` when the sort is not read from an index, `full-scan` with the row count when the table is scanned, `filter-not-narrowed` when a prefix or filter was given and the plan still scans, `whole-namespace` when the plan reads every live row in the namespace, and `no-estimate` when the file has no statistics.

### Decisions

- **Redaction at read time, not write time.** Redacting on the way in would destroy the caller's own data and cannot be undone: the key would no longer be the key, so `get` on what you wrote would fail. The pattern list is explicit and overridable because guessing sensitivity from a key name is a heuristic, and a heuristic that silently hides a key is worse than one the caller can read and change.
- **No planner of our own.** SQLite's planner stays; the layer around it explains and validates the choice. A second planner is a large piece of software whose only advantage would be measured, and nothing measured it. What a caller needs is to know what SQLite chose and where that will cost, which is a small amount of code over `EXPLAIN QUERY PLAN` and `sqlite_stat1`.

Tests: `test/redact.test.js` covers the off-by-default case, a segment match, the stored data being untouched, every read surface, the whole-key fallback, a replaced pattern list and marker, the default list, the export and CSV paths, search, hot keys and tombstones, and the option validation. `test/plan-layer.test.js` covers an indexed plan with nothing to warn about, a whole-namespace read, a temporary B-tree sort, a prefix range, a file without statistics, and the shape of a warning.

The schema is still version 3.

## 0.38.0

Two more adapter packages, and a docs page covering the adapters. The library itself did not change in this version.

### Added

- `@na3san/qeed-pino` 0.1.0 (`packages/pino`): a pino transport and stream that write log lines into a Qeed file. It returns a writable stream, which is what pino's transport worker needs, and the same writer is exported as `createStream` for the in-process form. One row per line, keyed `log:<time>:<sequence>` so keys sort in arrival order; a chunk carrying several lines is split, because pino's worker batches lines into one write; a line that is not JSON is kept as `{ msg }`; `ttlMs` gives the file a retention window; and a handle you pass in is never opened or closed for you. Nine tests against the real `pino` package, one of them driving pino's own worker end to end.
- `qeed-bench-action` 0.1.0 at github.com/mr-na3san/qeed-bench-action, tagged `v1`: a composite action that benchmarks a chosen Qeed version on the runner, writes the table to the job summary, attaches the JSON report as an artifact, and records the version, Node version, platform, preset, key count and file size with every number. The same `bench.js` runs locally through the same environment variables.

### Notes

- Three adapters are not written yet: a Next.js cache handler, an Electron settings store, and a set of test utilities for Qeed-backed stores.
- The pino transport's `flushSync` is a no-op on purpose: every write is committed before `write` returns, so there is nothing to flush.

The schema is still version 3.

## 0.37.0

Two more adapter packages, published as their own npm packages. The library itself did not change in this version.

### Added

- `@na3san/qeed-keyv` 0.1.0 (`packages/keyv`): a Keyv 6 store. It implements the v6 storage contract - `get`, `getMany`, `set`, `setMany`, `delete`, `deleteMany`, `has`, `clear`, `iterator`, `disconnect` and a `capabilities` getter that declares the absolute `expires` timestamp v6 passes - so Keyv keeps the adapter rather than wrapping it in a bridge, and a write goes straight to the file. Values are stored as themselves in a namespace, a ttl becomes Qeed's own ttl so expiry is enforced by the file, and its ten tests run against the real `keyv` package.
- `@na3san/qeed-unstorage` 0.1.0 (`packages/unstorage`): an unstorage driver, built with `defineDriver`. It implements `hasItem`, `getItem`, `getItemRaw`, `setItem`, `setItemRaw`, `removeItem`, `getKeys`, `getMeta`, `clear`, `dispose` and `getInstance`, so it goes anywhere a built-in driver does, including inside `mount()`. Items are stored as themselves, `getMeta` reports the remaining ttl, and its nine tests run against the real `unstorage` package.

### Notes

- Both packages take a Qeed handle you own and never open or close it, and both take a `namespace`, so a cache and the rest of an application can share one file without sharing keys. Each README states its own limits: every read is a SQLite read, the driver carries no serialization layer of its own, and `getKeys`/`iterator` are not snapshots.
- Five adapters were still to come at this point: a Next.js cache handler, an Electron settings store, a pino transport, a benchmark action and a set of test utilities for Qeed-backed stores.

The schema is still version 3.

## 0.36.0

The search index as a Qeed file. No library code changed in this version.

### Changed

- What the library leaves out is now stated rather than left to be discovered: `Map` and `Set` values are not stored, `BigInt` values are not stored, values are not deduplicated, buffers are not zero-copy, there is no composite index for live scans, no per-row HMAC, no pluggable storage backend and no query language of its own.

### Documented

- The search endpoint: the index is built as a Qeed file. `scripts/build-search-db.mjs` reads the built pages, splits them at every `h2` and `h3` with an id, and writes one row per section into `search.qeed` with the full text index on - 482 sections from 24 pages, 528,854 bytes stored. `scripts/search-server.mjs` serves it read-only over HTTP: `GET /search?q=&limit=` answers `{ query, count, results: [{ page, anchor, title, url, snippet }] }` from `search()`, `GET /health` answers the section count, a missing `q` is a 400 and an unknown path a 404. `scripts/search-test.mjs` starts it on an ephemeral port and checks seven things against the real index, and `npm run check` runs the index and that test with the rest.

The schema is still version 3.

## 0.35.0

Incremental views: a set of keys kept current one write at a time, instead of a query re-run.

### Added

- `db.view(name, predicate, { namespace })` returns a view over the keys whose values satisfy `predicate(value, key)`. It seeds itself with one scan, then follows the handle's events: `set` adds or updates, `delete` removes, `clear` empties, an expiry removes the key. Every write path that reaches the store's write path feeds it, so `mset`, `bulkLoad`, `inc`, `push`, `merge` and `update` are covered as well as `set`. The view holds the decoded values, so `keys()`, `entries()`, `values()`, `get()`, `has()` and `size` answer without a query.
- `view.refresh()` rebuilds from a full scan. That is also the honest limit: events are per handle, so a write from another handle or another process is invisible until a refresh, the same rule `liveQuery` already states.
- `db.views()` lists the open views with their counters, `db.dropView(name)` closes one, and closing the handle closes them all. The counters are `{ added, removed, updated, refreshes, writes }`.

### Notes

- The predicate is a function you own rather than a filter spec, deliberately: a second filter language would have to be kept in step with the builder's operators, and a view that filters differently from the query it looks like is worse than one that asks you for the rule. A predicate that throws counts as no match, so a view cannot break a write.
- `test/views.test.js` covers writes, updates, deletes, the other write paths, namespace isolation, `clear`, expiry, a predicate that throws, the naming refusals, closing, and the cross-handle drift that `refresh()` fixes.

The schema is still version 3.

## 0.34.0

JSONB storage: one option, and the row's type says what is in it.

### Added

- `{ jsonb: true }` stores a JSON value in SQLite's JSONB format instead of its JSON text, with the row's `type` set to `jsonb`. The value is the same value: `get`, `query` including field and nested-path filters, `sort`, `history`, `at`, `search`, `verify`, `repair` and its search rebuild, `getRaw`, `export` and `import` all read it. Compression and encryption sit on top of the JSONB bytes exactly as they sat on the text. A Buffer is unaffected, and the option controls writing only: a handle opened without it reads a JSONB row because the row says its own type.
- The builder emits `json_extract(value, path)` for a `jsonb` row instead of casting the bytes to text, because SQLite's JSON functions read JSONB directly.
- `export` writes `type: 'json'` for a JSONB row and the value as JSON text, so an export from a JSONB file imports into any handle; `import` on a JSONB handle stores the rows as JSONB again.

### Documented

- What the option buys, measured: a small object stored 22% smaller than its JSON text in `test/jsonb.test.js`, with the test asserting the direction rather than that number. A file written by a JSONB handle is refused by 0.33.0 and earlier with `Unknown stored type "jsonb"` rather than misread, which is the same rule those releases already applied to any type they did not know.

Tests: `test/jsonb.test.js` covers every JSON shape, the smaller stored bytes, a plain handle reading a JSONB file, nested field queries and sorting, compression and encryption, the export and import path, `verify` and the search rebuild, Buffers, meta and ttl, history and time travel.

The schema is still version 3.

## 0.33.0

Three additions that needed a surface rather than a decision: row estimates on the query plan, a maintenance trigger the host can schedule, and importers for the formats other programs write.

### Added

- `query().plan()` reports `estimate` and `estimateDetail`: how many rows the filter is expected to match, and the arithmetic behind the number. It comes from `sqlite_stat1`, the statistics SQLite fills in when it runs `ANALYZE`, using the rule SQLite itself uses: for an index search, the average rows per distinct value of the constrained index columns, divided by four for each range constraint; for a scan, the table's row count; for an integer primary key hit, one. `estimateDetail` carries the table's row count and the rows worked out for each plan step, so the figure can be checked rather than trusted. Before this, `estimate` was `null` on the grounds that SQLite publishes no estimate; the estimate is now computed from the statistics SQLite does publish.
- `db.analyze()` runs `ANALYZE` and reports `{ at, durationMs, statistics }`, the number of statistics rows the file now holds. A file that has never been analyzed answers `null` for `estimate` and a note that says to run it, rather than a number nothing supports.
- `import()` takes `format`: `'ndjson'` (the default, Qeed's own export, with a namespace on every line), `'json'` (an object of key/value pairs, one `{ key, value }` record, or an array of records), `'jsonl'` (one record per line, no namespace required) and `'csv'` (a header row with `key` and `value`, plus the `namespace`, `ttl`, `expires_at` and `meta` columns `exportCSV` writes, so a CSV export imports back). In the three migration formats a record without a namespace goes to `default` or to the one passed in, `ttl` is accepted next to `expiresAt`, `meta` is accepted as an object, and a CSV value that parses as JSON is stored as JSON and otherwise as a string. An unknown format is refused before a row is read.
- The command line has `qeed maintain <file> [--every MS] [--vacuum]`. It reads the shared maintenance record in `qeed_meta`, does nothing when the interval has not passed, and otherwise runs `runMaintenance()` and prints what it did along with `advice()` before and after, so a cron line is one command. It exits `0` for a run that was not owed as well as for one that ran.

### Changed

- `test/query-plan.test.js` asserted that `estimate` is always `null`. It now asserts the estimate against a known 1,000-row file, that a scan is estimated at the table's row count, that a range estimates below an equality on the same column, that two asks agree, and that a file with no statistics answers `null` with a note that names `analyze()`.

Tests: `test/query-plan.test.js` covers the estimates, the scan, the range and the closed handle; `test/cli-maintain.test.js` runs the real binary through a due run, a held-back run, `--vacuum`, a bad `--every`, a readonly file and the usage text; `test/import-formats.test.js` covers every format, the CSV round trip, each refusal and the policies.

The schema is still version 3.

## 0.32.3

One defect in error reporting and one limit that was never written down, both found by a third pass over the published 0.32.2.

### Fixed

- A write that failed at the driver threw the driver's own error instead of a `QeedError`. With a file-size ceiling, `set()` failed at the third write with a raw `SqliteError` carrying `SQLITE_IOERR_WRITE`, and `instanceof QeedError` was false; `delete()` failed the same way. The failure happened at `COMMIT`, and the transaction manager rethrew it untranslated, so the `translateError` mapping the plain statement paths already used never saw it. The commit, release and rollback paths now translate too, so the caller gets `QEED_IO` (or `QEED_DISK_FULL`, `QEED_BUSY`, `QEED_CORRUPT` and the rest of the same table) with the message the README already told them to expect.
- `close()` drops the handle's prepared statements before it closes the file instead of after, so nothing of ours holds them once the file is shut.

### Documented

- Prepared statements are freed by the garbage collector: better-sqlite3 13 has no `finalize()`, so their memory returns when a collection runs and the event loop gets a turn. A process that opens and closes a handle per unit of work and never yields between cycles grows until it does. Measured here: 300 open/close cycles in one synchronous loop raised RSS by about 50MB and 600 by about 80MB, with no plateau; with a turn of the loop between cycles a cold process still rose about 29MB over the first 300 and about 5MB over the next, settling near 120MB. close() drops the statement set before the file closes, so the handle's own references never outlive it. The README says so and says to reuse a handle where possible. Nothing is leaked in the sense of being unreachable; nothing is given back either while the loop runs hot.

Tests: `test/io-errors.test.js` runs a child process under `ulimit -f 240`, asserts the failure is a `QeedError` with `QEED_IO`, that no key was left behind by the failed write, that `delete` reports the same code, and that the file opens and takes a write afterwards. `test/close-memory.test.js` runs 300 open/close cycles in a child with `--expose-gc`, asserting the yielding loop stays within 12MB and that the loop that does not yield is covered by the README.

The schema is still version 3.

## 0.32.2

Two ways around the 0.32.0 fixes, found by an independent check of the published 0.32.1, and one rule that was never written down.

### Fixed

- `repair({ readonly: true })` refused on a handle opened with `{ readonly: true }`, because `repair()` asserted the handle was writable before it read `options.readonly`. The report-only pass is exactly what you want on the handle you open to inspect a damaged file, and it was the one handle that could not run it. The writable assertion is skipped for the preview and the real pass still refuses with `QEED_READONLY`.
- A sharded `rebalance` only asked its own shards for leases, so a lease held on a target file it was about to write into was invisible: two source shards, one target opened elsewhere with a lease on it, and `rebalance([target], { overwrite: true })` was accepted. The check now reads the target files too, and refuses with `QEED_LOCK` naming the leases it found.

### Changed

- The mixed-length refusal in `nearest` names the prefix that holds the odd vector, so a refusal caused by a nested prefix says which store is at fault instead of leaving the caller to guess.

### Documented

- A prefix must not be a prefix of another prefix on the same namespace. A stored key is the prefix followed by the key with no separator, so a store at `v` also reads the rows of a store at `ve` under truncated names. The README and the API page say so, with the prefixes to use instead. The layout is unchanged: a separator would be a format change and this release does not make one.

Tests: a readonly handle previews a repair, writes nothing, and still refuses the real pass; a lease on a target file blocks the rebalance into it and the same rebalance succeeds once it is released; and the mixed-length refusal names the prefix.

The schema is still version 3.

## 0.32.1

One defect in 0.32.0, found in review before the release had a chance to age.

### Fixed

- The vector store's own bookkeeping was read back as data. `vecdims:<prefix>` and `vecindex:<prefix>` sit in the caller's namespace, and a store whose prefix happened to be a prefix of those names counted them: `vectors({ prefix: 'v' }).count()` answered 3 for two vectors. Worse, a prefix of `vecdims:` broke search outright: `vectors({ prefix: 've' }).nearest(...)` read `vecdims:ve` as a stored vector with no dimensions and refused with a mixed-length error, so `nearest` and indexed search were dead for the prefixes `v`, `ve`, `vec`, `vecd` and the same on the index side. Both names are now reserved key prefixes in the namespace: every scan, `count()`, `buildIndex()` and indexed search skips a key under them, and a vector key that would land on one is refused with `QEED_VALIDATION` naming the reserved prefix, so a caller cannot shadow the bookkeeping on purpose or by accident. The layout is unchanged: no migration, no new namespace.

Tests cover the prefixes `v`, `ve`, `vec`, `vecd`, `vecdims` and `vecindex`, each with two vectors and each asserting `count()`, `nearest()` by scan, `buildIndex()`, `nearest()` through the index, `indexStats()` and `remove()`; one more asserts a key of `ecdims:v` or `ecindex:v` is refused.

The schema is still version 3.

## 0.32.0

Eight defects in 0.31.2 and one behaviour change. Two are in `Qeed.restoreTo`, one of which replayed a stale write-ahead log onto the restored file; two are in `repair`; one lets a rebalance drop a lease; one leaves the sharded query's window unvalidated; one lets the worker run an inherited property; one lets `liveQuery` take a source that can never change. The behaviour change is a vector store refusing a second dimension.

### Fixed

- `restoreTo` removes the target's `-wal` and `-shm` before it moves the restored copy into place, and checkpoints the staging copy to a single file first. Before, a target left with a `-wal` by a crashed process kept those frames, so reopening replayed writes the restore was meant to undo: a database with keys `a`, `b`, `c` restored from a snapshot holding only `a` came back with all three, and an `integrity_check` said it was fine. WAL frames are page-level, so replaying another database's frames is a corruption path rather than a stale row. `db.restore()` already did this, which is why only the static path was wrong.
- A dry run on a file that is not a Qeed database refuses with `QEED_BACKUP` instead of letting a `SqliteError` escape: `restoreTo(junk, target, { dryRun: true })` raised `SQLITE_NOTADB`, and an empty file raised `no such table: qeed`, while the non-dry-run call already answered `QEED_BACKUP`. The preview now checks `sqlite_master` the way `backupReport` and `Backup.inspect` do.

- `repair({ readonly: true })` writes nothing. It ran the full pass and deleted the rows it called broken, which makes a readonly repair worse than no option at all. It is now a report-only pass: the same checks, the same shape of result with `readonly: true`, every count that would have changed at zero, and `wouldQuarantine`, `wouldRemove` and `wouldClearMeta` carrying what the real pass would do.
- `repair` clears a row's `meta` when it is not valid JSON, counts it in `metaCleared`, and keeps the value. Before, `verify` reported the broken meta and `repair` did nothing about it, so the file stayed broken after a repair that said it was done. The meta is not the data, so the row stays.
- A sharded `rebalance` refuses with `QEED_LOCK`, naming the locks it found, while any shard holds a live lease. A lease is taken on a shard, not on a key, so a reorganisation silently dropped it: the holder kept working against a lease that no longer existed and another process could take the same name. Refusing is the decision here, rather than carrying the lease to a new shard.
- A sharded query validates `limit` and `offset` like the builder does, raising `QEED_VALIDATION` for a negative, fractional or non-numeric value. Before, `sharded.query().limit(-5)` clamped to zero and `offset(-3)` to zero and answered as if the caller had asked for that. The 0.31.2 note that a bad value raises `QEED_VALIDATION` on both the instance and the sharded query was not true for these two, which is what this fixes.
- The worker refuses an operation that is not its own: `invoke('constructor')` and any other inherited property answered with a function instead of `QEED_UNSUPPORTED`. The allowlist is now `Object.hasOwn`.
- `liveQuery` refuses a source that is neither a function nor an object with a `get()` method, with `QEED_VALIDATION`. A plain object was accepted and never changed, so the listener could not fire and nothing said why.

### Changed

- A vector store holds one dimension per prefix. The first write records the length and a later write of a different length is refused with `QEED_VALIDATION` naming both, instead of being stored. Before, `set('bad', [1, 2])` into a 3-dimension store was accepted, and from then on `nearest` raised a mixed-length error, `buildIndex` reported `dims: 3` over `vectors: 2` with `count()` at 3, and an indexed search raised `QEED_INDEX_STALE` with no way back short of deleting the row. Refusing the write is the fix; `nearest` still refuses a store that already holds mixed lengths, and `skipMismatched: true` still serves one that does, but a fresh sequence can no longer produce one. A different length needs a different prefix. This reaches the memory facade, which stores whatever its embedder returns: an embedder that changes dimension between calls now raises `QEED_VALIDATION` on `remember` rather than corrupting the store.

Tests cover the crash-left `-wal` case end to end, a file restored by both paths agreeing on the same keys, and the dry run against an empty file and a file that is not a database. The rest are in `test/audit-032.test.js`: a readonly repair writing nothing while the file stays broken and the quarantine table stays empty, a repair clearing the meta and keeping the value, a rebalance refusing on a live lease and moving keys, TTL and meta once it is released, the sharded window refusing four bad values and accepting zero, and a real worker refusing five inherited properties.

The schema is still version 3.

## 0.31.2

### Changed

- A sharded query and `rebalance` raise `QEED_INVALID_VALUE` for an undeclared option key or a non-object, the same code every instance method raises for the same mistake. A bad value, such as a negative `limit`, still raises `QEED_VALIDATION` on both. `QEED_QUERY` is unchanged: it names a shard-specific failure.

### Fixed

- `setIf` is typed with the options it accepts rather than `Qeed.SetOptions`, which carried `previous` that the method never read. `ensure` and `merge` were the same shape and are narrowed too.

### Added

- The types check now reads a parameter list by balancing parentheses and understands a generic method, so a signature with a function-typed parameter before `options` is no longer invisible: that was 23 of the 106 methods, including `setIf`, `withLock`, `watch`, `liveQuery` and `derive`. A mutation on `setIf` is now reported where before it was skipped.

The schema is still version 3.

## 0.31.1

Three regressions from 0.31.0's accept side, and the sharded facade's own hole.

### Fixed

- `copy`, `rename`, `move` and `crdt` declare `namespace` again. The table was wrong, not the call: each reads it through the namespace helper, `TransferOptions` extends `ReadOptions` in the types, and the API page promises `{ namespace }` on every method that takes options, so `db.copy('a', 'b', { namespace: 'ns2' })` compiled and then refused.
- The HTTP server builds a per-op options object, so an op only receives the keys it declares: `inc` and `dec` get `ttl`, `push`, `merge` and `setIf` get `ttl`, and `pull` gets none. Before, a defined `ttl` or `meta` on any op reached the method and, once the keys were checked, answered 400 where 0.30.1 answered 200.

### Changed

- The types no longer advertise keys the table refuses: `count`, `acquireLock`, `copy`, `move`, `rename`, `inc`, `setIf` and `iterate` name exactly what their method accepts, and the sharded query and the audit log's `verify` have their own named option types because they are different surfaces with the same method name. A test reads `types/index.d.ts`, expands each options type through its `extends` chain, and fails if an advertised key is not in the table; it proves itself by advertising a key in a mutated copy of the source and requiring the check to report it.
- A sharded query honours `limit` and `offset` from its options, applying the window to the merged result after the sort rather than to each shard: `store.query({ limit: 1 })` used to be accepted and ignored, returning every row. It also refuses a key it does not declare and a non-object.
- `rebalance` refuses a key it does not declare and a non-object, so a misspelled `overwrite` no longer silently takes the non-overwriting path.

Recorded, not changed: the sharded `purgeLocks()` takes no options while the instance method takes a window, and the sharded facade has no `prometheus`, `containerLimits` or `scope`.

The schema is still version 3.

## 0.31.0

F7's second half: every method that takes an options argument now refuses a key it does not declare.

### Changed

- The 78 methods that pass their options object on to a helper, a manager or another method now declare the keys they accept, so a misspelled key is refused with `QEED_INVALID_VALUE` naming the method and the key instead of being ignored. `db.get('k', { ns: 'x' })`, `db.mget(['k'], { namespac: 'x' })`, `db.queue('jobs', { leas: 5 })` and the rest of the surface are refused; before, each answered as if the option had been passed. A method inherits the keys of what it forwards to: `src/core/options-table.js` records the target for each, and a test re-reads that target's source, so the table cannot claim a key nothing reads.
- Three forwarding paths changed so a valid call keeps working now that the keys are checked: `withLock` strips its own `wait` before passing the rest to `acquireLock`, `mset` strips its own `chunkSize` before passing the rest to `set`, and the HTTP server no longer sends `ttl: undefined` and `meta: undefined` on every counter and list operation.
- `Qeed.reopen` reads `reopenAttempts`, `reopenWait` and `reopenBudget` from its own options before falling back to the handle's, which is what it already did through the merged settings object.

### Notes

- `mset` and `mget` are forwarding methods, which is not obvious from their names: `mset` inherits the write keys because it performs one `set` per entry, and `mget` inherits `namespace` because every read goes through the same scoping helper. Both are listed with their targets in `src/core/options-table.js` and pinned by a test.

The table covers all 106 methods that take an options argument.

The schema is still version 3.

## 0.30.1

### Changed

- `Qeed.containerLimits` declares `root` and refuses anything else, including a non-object: `containerLimits({ rooot: '/tmp/cg' })` and `containerLimits(42)` both used to answer `{ source: 'none' }`, which sizes a cache for the host instead of the container and defeats the reason the call exists. The correct key still reads the tree.
- The source walker now sees a signature without a default (`options)` as well as `options = {})`), which is how `containerLimits` stayed outside both lists. A test appends a method of that shape to the source string and requires the walker to find it.

The table covers 29 of the 107 methods that take an options argument; the other 78 are pending because they pass their options object on to another method and inherit that method's keys.

The schema is still version 3.

## 0.30.0

Four things from the audit of the declared-key table, one of them data-destroying.

### Changed

- `Qeed.restoreTo` and `db.iterate` are in the declared-key table, so a misspelled option is refused instead of dropped: `restoreTo(src, target, { overwrite: true, dryrun: true })` used to perform the restore, because the misspelled `dryRun` was ignored and the call fell through to the real thing, replacing the target and returning a handle instead of the preview. It now refuses with `QEED_INVALID_VALUE` naming `dryrun`. `iterate({ limitt: 1 })` used to yield everything for the same reason.
- The static methods that take options, `Qeed.restoreTo`, `Qeed.shape` and `Qeed.reopen`, refuse a non-object in that position with `QEED_INVALID_VALUE`, the way the instance methods have since 0.26.0. That claim was instance-only before.

### Fixed

- The source walker in the tests could not see `static`, `async` or generator methods, so a method of any of those shapes could take options without the guard and the suite stayed green. It sees all four shapes now, and a test proves it by feeding the walker a plain, a static, an async and a generator method and requiring it to find each one.
- A declared key that its method never reads passed the table before. A test now checks both directions for every declared method: each declared key is read by the body, and each key the body reads is declared.

The table covers 28 of the 106 methods that take an options argument; the other 78 are listed as pending, because they pass their options object on to another method and inherit that method's keys.

The schema is still version 3.

## 0.29.0

F7's second half, first of two patches: the methods that read their own option keys.

### Changed

- Twenty-six methods now refuse an option key they do not declare, with `QEED_INVALID_VALUE` naming the method and the key: `adaptCache`, `backupRotating`, `branch`, `changes`, `derivedKeys`, `expiring`, `exportCSV`, `flushMetrics`, `growthProjection`, `hotKeys`, `import`, `liveQuery`, `maintenanceDue`, `mergeBranch`, `prometheus`, `purgeLocks`, `record`, `runMaintenance`, `statsHistory`, `storedMetrics`, `tombstones`, `unresolvedReferences`, `vacuum`, `warmCache`, `watch` and `watchShared`. Before, `db.changes({ since: 0, limitt: 5 })` answered the default page with no complaint.

### Still to come

- The seventy-six methods that pass their options object on to another method are not in the table yet, so an unknown key there is still ignored. They inherit their target's keys, which has to be written by hand per target; `src/core/options-table.js` lists them in `PENDING`, and a test fails if a method declares options and appears in neither list.

The schema is still version 3.

## 0.28.0

The hostile suite now covers the subpaths, and the four things it caught are fixed here.

### Changed

- `flags.kill()` and `flags.restore()` refuse a flag name that has no definition, with `QEED_VALIDATION` like `enabled()` already did, instead of answering `true` for a flag nobody defined.
- The graphql `list` and `count` resolvers refuse a `prefix` that is not a string, instead of ignoring it and answering as if no filter was given. An empty string still means no filter.
- `prometheus()` refuses a `prefix` that is not a metric name, instead of interpolating it into the metric names: `prefix: 42` used to emit `42_keys`. An empty prefix still drops the prefix, as before.
- Route handlers accept a `null` request, the way they already accepted no argument and an empty object, instead of throwing `TypeError` on `request.params`.

### Added

- `test/attack-subpaths.test.js`: 82 distinct hostile cases across flags, redis, graphql, routes, collections, metrics, mmap, container limits, references, derived keys, time travel and TTL. Eleven of them fail on 0.27.0.

The schema is still version 3.

## 0.27.0

Three fixes, all of the same kind: an argument the code never read.

### Changed

- `vectors.nearest` accepts `limit` as a name for `k`, and a count of `0` returns an empty list. Before, `limit` was not read at all, so `nearest(v, { limit: 0 })` answered the default ten rows and a caller asking for none got some.
- `nearest` refuses a store that holds vectors of two different lengths with `QEED_VALIDATION` naming both, instead of skipping the ones that do not match and returning a short list with no signal. `skipMismatched: true` keeps the old comparison, and the memory facade passes it, because it stores whatever length its embedder returns.
- `purgeLocks` honours `olderThanMs`, and `windowMs` as its older name, by purging leases that expired at least that long ago. Before, the option was validated and then ignored, so every call purged everything expired and a negative value refused nothing.

The schema is still version 3.

## 0.26.0

Two fixes. The second is half of F7, and the half that is missing is named at the end.

### Changed

- A non-object in the options position is refused with `QEED_INVALID_VALUE` naming the method, instead of being read as "no options". The constructor is one of those positions: `new Qeed(file, [])`, a string or a number now throws `InvalidValueError` with `QEED_INVALID_VALUE` where it used to throw `ValidationError` with `QEED_VALIDATION`, so catch `QeedError` or the new class there rather than the old one. `null` and `undefined` still mean no options. `db.revert('h', -1)`, `db.keys(-1)`, `db.at(Date.now(), -1)` and the rest of the surface used to accept it: `revert('h', -1)` returned `true` and reverted to the newest version, so a caller who passed the wrong argument was told the call succeeded. The guard covers all 102 methods that declare an options argument, and a test walks the source so a new method that forgets it fails the suite.

### Fixed

- `db.metrics.histogram` refuses a bad name or bucket list with `ValidationError` (`QEED_VALIDATION`) instead of a plain `Error` with no code, so a caller can branch on it like every other refusal.

### Still to come

- F7's other half, refusing an option key a method does not declare, is not in this release. The generated per-method table rejected valid calls, because option keys read inside private helpers and forwarded to managers are not visible to the extraction, so shipping it would have refused working code. The type position is enforced now; the declared-key table needs the forwarding rules written by hand rather than derived.

The schema is still version 3.

## 0.25.1

One fix, for a side effect of the lock added in 0.25.0.

### Fixed

- A failed `restore()` on a `:memory:` handle created a `:memory:.locks` directory in the working directory, because the lock ran before the handle's own "there is no file" check. The lock is skipped when there is no file.

## 0.25.0

One fix, from the audit of the 0.24.0 lock.

### Changed

- A holder whose process exists but cannot be signalled, which is how another user's process answers `kill(pid, 0)`, now counts as alive. Before, `EPERM` was read as dead, so a root-owned service holding the file was invisible to an unprivileged `restore()`, which then replaced the file and dropped that process's writes: the exact case the lock exists for, in the deployment most likely to hit it. Where the pid can be signalled but no start time can be read, the process counts as alive; where neither is possible, the holder file's own `openedAt` and mtime decide, and a holder unverifiable for more than a day stops blocking so it cannot wedge the file forever. A holder naming a long-lived pid can still block a restore, which is the accepted side of the trade: the same write access could destroy the database outright.

Reads are not identity-checked: a handle kept open across a restore can serve values from the replaced file.

The schema is still version 3.

## 0.24.0

Nine fixes from the same audit, none of them a schema change.

### Changed

- `restore()` now refuses with `QEED_RESTORE_IN_USE` while another process holds the same file open, not only another handle in this process. Before, a second process could keep writing across a restore, exit 0, and lose every one of its writes: silent data loss. Each handle registers a sidecar file under `<file>.locks/` with its pid and process start time, restore checks those and takes an exclusive marker, and a holder whose pid is gone, is another user's, or whose start time does not match is treated as stale so a killed process cannot block a later restore. Where `/proc` is unavailable the pid check is all there is.
- A handle whose file was replaced behind it refuses the next write with `QEED_FILE_REPLACED` rather than writing to the file nobody reads. The dev and inode recorded at open are compared before each write.
- `queue.list()` refuses an unknown state with `QEED_VALIDATION`, naming the states it accepts, instead of answering an empty array, which was indistinguishable from a queue that has nothing waiting.
- `purgeLocks()` refuses a negative `windowMs`, which used to purge every expired lock by arithmetic rather than on purpose.
- A CRDT `exportTo()` that cannot write the file now refuses with `QEED_WRITE` carrying the underlying message, instead of the bare `Error` the file system raised.
- `where('value', …)` and `where('value.n', …)` refuse with `QEED_QUERY` naming the field to pass instead; the old form matched no rows on every value, so a filter written that way looked like an empty result.
- The HTTP server refuses a `limit` outside 1 to 10000 on `/v1/keys` and `/v1/changes` with a 400, rather than passing it through.

### Added

- The sharded store has `count()`, which sums the shards and agrees with `query().count()`.

### Fixed

- Eighteen methods read a property off their options argument without accepting `null`: `ensure`, `statsHistory`, `flushMetrics`, `derivedKeys`, `changes`, `revert`, `at`, `exportCSV`, `prometheus`, `sampleStats`, `growthProjection`, `tombstones`, `sizeHistogram`, `storedMetrics`, `maintenanceDue`, `bulkLoad`, `branch` and `mergeBranch` all take `null` as `{}` now. Seven of those eighteen were not in the audit's list and turned up when the public surface was swept for the same shape.

The hostile and fuzz suite still covers the core rather than the four subpaths; that is unchanged from 0.23.0.

The schema is still version 3.

## 0.23.0

An independent audit of the whole package found thirteen defects. Twelve are fixed here, each with a test that fails on the code before it; the thirteenth is a design change and moves to 0.24.0.

- `restore()` refuses with `QEED_RESTORE_IN_USE` while another handle on the same file is open in the process, because the replace detaches the file under it and its writes would report success and be lost. A handle in another process is not detected.
- `match()` answers `null` for malformed percent-encoding instead of throwing, and route handlers tolerate a missing request or `query`, answering 400 for a missing key.
- A collection's `keys()` and `all()` stay in the collection's namespace whatever the caller passes.
- `null` where an options object is optional is treated as `{}` across the public methods, and a `null` value is still a value.
- redis `incr`/`incrby` refuse a stored non-integer; graphql treats `prefix: ''` as no filter; flags refuse a non-boolean default.
- Search snippets are HTML-escaped before the `<mark>` tags go in, so stored content cannot execute in a consumer.
- `where()` accepts numeric path segments, matching `sort()` and `select()`.
- Keys must be well-formed Unicode: a lone surrogate is refused rather than coming back as U+FFFD. A search query's 32-term cap is documented.
- The abstract-level backend refuses Buffer keys with a clear error, and its README says keys are strings only and why.
- The express-session README says a multi-process deployment must open the handle with `cacheConsistency: 'file'`.

The hostile and fuzz suite covers the core, not the four subpaths added in 0.20.0 and 0.21.0; that is still true and is being addressed next.

The schema is still version 3.

## 0.22.0

Four small things, none of them a schema change and none adding a dependency.

- `mmapSize` sets SQLite's `mmap_size` in bytes, off by default as SQLite ships it, and `db.mmap()` reports what was requested, what the platform granted and whether mapping is active.
- `Qeed.containerLimits()` reads cgroup v2 `memory.max` and `cpu.max`, falls back to cgroup v1, and reports `source: 'none'` when it finds neither. When a memory limit is present and the caller did not choose them, `cacheEntries` and `sqliteCacheSize` are derived from it (one entry per megabyte, bounded to 100-10,000; half as many pages). An explicit option always wins.
- `db.collection(name, { shape })` is a typed view over one namespace: `get`, `set`, `has`, `delete`, `keys`, `all`, `count`, with an optional shape or validate function checked before every write. Same storage, no second model.
- `flushMetrics()` writes a metrics snapshot into the `metrics` namespace, and `metricsStore: true` also flushes on close. One write per flush rather than per increment, so counters since the last flush are lost if the process dies.
- A `PUT` with a `null` body stores `null` and answers 201, and a test now pins that: null is an ordinary value here, not a missing one.

The hostile and fuzz suite covers the core, not the four subpaths added in 0.20.0 and 0.21.0 (`flags`, `redis`, `graphql`, `routes`); those are covered by their own unit tests only.

The schema is still version 3.

## 0.21.0

Two more subpaths, both helpers over this package's own API and neither adding a dependency.

- `@na3san/qeed/graphql` exports `createResolvers(db, { namespace })`: a resolver map for `Query.get`, `Query.list`, `Query.count`, `Mutation.set` and `Mutation.delete`, with the namespace taken from `context.namespace` when it is there, a missing key answering `null` rather than an error, and bad arguments throwing so GraphQL reports a field error. One key or one prefix per read; no batching and no DataLoader.
- `@na3san/qeed/routes` exports `createRoutes(db, { resource, basePath, namespace })`: four routes for one resource (`GET`, `GET /:key`, `PUT /:key`, `DELETE /:key`), handlers taking `{ params, query, body }` and returning `{ status, body }`, and a `match(method, path)` that returns the handler and its parameters or null. A description of handlers rather than a framework: no dependency on Express, Fastify or anything else.

The schema is still version 3.

## 0.20.0

Two additions, both subpaths: feature flags and a Redis-style facade.

- `@na3san/qeed/flags` exports `createFlags(db, { namespace, environment })`: `define`, `read`, `forget`, `names`, `kill`, `restore`, `killed`, `enabled(name, subject)`, `all` and `onChange`. A flag has a default, per-environment overrides, and a percentage rollout bucketed by a stable hash of the subject, so a subject always lands the same way; a kill switch beats the override and the default; `enabled` on an undefined flag throws rather than answering false. Definitions are ordinary keys in the `flags` namespace, so they survive a reopen and `onChange` rides the store's own events. No new dependency, and the main entry point is unchanged.

- `@na3san/qeed/redis` (new subpath) exports `createRedisFacade(db, { namespace })`: `get`, `set`, `setex`, `del`, `exists`, `mset`, `mget`, `incr`, `decr`, `incrby`, `decrby`, `expire`, `persist`, `ttl`, `keys`, `scan`, `dbsize`, `flushdb` and `ping`, with Redis' answers (a string `OK`, an integer count, `null` for a missing key, TTLs in seconds). A facade over the store, not a Redis server: no wire protocol, and not a drop-in for a redis client. No new dependency.

The schema is still version 3.

## 0.19.0

Two additions about what a key points at, neither changing an existing call.

- `setReferences(key, targets)`, `references(key)`, `referencedBy(key)` and `unresolvedReferences()` record which keys a key depends on, read that back, list what points at a key, and list references whose target is gone. They live in `qeed_meta`, so nothing appears in `keys()` or `stats()`, they survive a reopen and travel with a backup, and there is no schema change. `referencedBy` scans the reference entries rather than an index.
- `delete(key, { cascade: true })` removes the key and, transitively, everything that references it, returning `{ removed, keys }`. A visited set stops a cycle instead of looping. A plain delete still leaves children behind, which `unresolvedReferences()` will show. Either way a delete removes the deleted key's own reference entries, so a key that does not exist is never reported as an owner.

- `related(key, { type })` resolves a relation to its targets' values, marking the ones that are gone, and `setReferences`/`references`/`referencedBy` take a `type` so one key can hold several relations. A cascade delete follows every type. It is a typed edge between keys, not a join across hops.
- `derive(target, sources, compute)`, `derived(target)`, `refreshDerived`, `derivedKeys` and `removeDerived` keep a value computed from other keys. `derived()` re-reads the sources and recomputes only when one of them changed, so it does not return a stale cache; `compute` must be synchronous. A derived key lives in `qeed_meta`: it does not appear in `keys()` or `stats()` and never shadows a real key.

The schema is still version 3.

## 0.18.0

Types only. No runtime change, and no existing call behaves differently.

- `chunkSize` was declared on `SetOptions`, which `set()` also takes, so `db.set('a', 1, { chunkSize: 5 })` compiled and did nothing. It now lives on a separate `MsetOptions` that extends `SetOptions`, and only the `mset` declarations take it. A declaration that promises an option the method ignores is the same defect as a missing declaration, just quieter.

The schema is still version 3.

## 0.17.1

0.17.0 shipped `mset(entries, { chunkSize })` without declaring the option, so a TypeScript caller could not pass it: TS2353 on `chunkSize`, while the runtime took it and both were described as taking it. `SetOptions` declares it now, and `mset` accepts an array that mixes pairs and records, which the runtime has always accepted and the declarations refused.

Two sentences were wider than the code and now match it:

- `expiring()` with no window lists up to `limit`, which defaults to 100, rather than every key with an expiry.
- The slow-operation record was described as `{ op, durationMs, at }` in prose while the options table and the code had carried `traceId` since 0.16.0. Both say `{ op, durationMs, at, traceId }` now.

The schema is still version 3, and every signature is the same as 0.17.0.

## 0.17.0

Two additions, neither changing an existing call.

- `expiring({ withinMs, limit, namespace })` lists the keys that have a ttl, soonest first, as `{ key, namespace, expiresAt, inMs }`. With no window it lists every key that has an expiry; with one it lists only what expires inside it. A key that has already passed its expiry is not listed, because it is gone.
- `mset(entries, { chunkSize })` commits every N entries in its own transaction, which bounds the memory and the write-ahead log a large load holds at once. The trade is stated with the option: a chunked write is not atomic, so a failure part way through leaves the chunks before it committed. Without `chunkSize` the write is atomic, as before.

The 0.16.0 notes said `adaptCache` "doubles a full cache". That is only true when the floor allows it: with the default floor a cache of 4 goes to 16. What it does is grow or shrink toward the target within `minEntries` and `maxEntries`, and the floor is what decides the size.

The schema is still version 3.

## 0.16.0

Three additions, none of them changing an existing call.

- `withTrace(id, callback)` sets a trace id for everything inside the callback: spans and slow-operation records carry it, nested traces take over until they end, and a callback that throws still pops it. A trace is a context, not an operation, so it does not appear as a span of its own.
- `adaptCache({ targetHitRate, minEntries, maxEntries })` compares the hit rate with the target and doubles a full cache or halves a mostly empty one, reporting `{ from, to, hitRate, entries, changed, reason }`. It is one adjustment the caller triggers, not a background autotuner.
- `statementCacheEntries` sets how many prepared statements are kept, and `statementCache()` reports `{ limit, size, hits, misses, evictions, hitRate }` for the cache that was previously a fixed hundred with no way to see it.

Three corrections in the same release, all found by checking the published package rather than the tree:

- A negative cache hit raised `cache.negativeHits` but was also counted in `stats().cache.misses`, so the two surfaces disagreed about whether it was a miss and the reported hit rate fell because of it. The negative check now runs before the cache read, so a cached miss is not counted as a miss anywhere. A test pins the three counters against each other.
- A negative window is off by default, `0`.
- The `0.3.0` section described nine subsections that shipped in 0.4.0, not 0.3.0, because an unreleased block was merged into it after the fact. It is restored to what tag v0.3.0 actually carried. Nothing about 0.3.0 changed; the record of it did.

The schema is still version 3.

## 0.15.0

Two additions to the cache, neither changing an existing call.

- `warmCache({ prefix, limit, namespace })` reads keys into the read cache before traffic arrives and reports `{ warmed, skipped, keys }`, where `skipped` counts keys that vanished between the listing and the read rather than expired ones, which never reach the list.
- `negativeCacheMs` caches a miss for that many milliseconds, answered from memory and counted as `cache.negativeHits`. A write to the key clears its entry, `refresh()` clears them all when the file changed underneath, and the window bounds how long another process's write can stay invisible. Off unless set.

The schema is still version 3.

## 0.14.0

Three additions and two fixes. None of them changes a call that already worked.

- `inc(key, amount, { min, max })` and `dec` clamp the result and return what was stored, so a caller reading the return value never sees a number the database does not hold. The clamp runs before the safe-integer check, so a bounded counter cannot produce an out-of-range value at all, where an unbounded one refuses.
- `tempStore` sets SQLite's `temp_store` to `default`, `file` or `memory`, which decides where a temporary table or a sort lives. It is a pragma with a name, not a policy: the library does not pick for you.
- `now` is also the clock `query().deadline()` measures against, not only TTL, expiry, the timestamps a write records and the expiry filter. That means a frozen injected clock disables the deadline - a two-millisecond deadline returns everything, because no time passes - which is usually what a test that controls time wants, and is stated here so it is not found by surprise.
- `src/query/builder.js` built its clock as `options.now` or a fallback that called itself, so a builder constructed without one would recurse until the stack died. Nothing in the library reached it, because the one place a builder is constructed always passes a clock, but the next caller would have inherited it. The fallback is `Date.now`.

The schema is still version 3.

## 0.13.0

Two additions, neither changing an existing call.

- `clockGuard` and `clockToleranceMs` notice when the clock steps backwards past the tolerance: `'report'` (the default) counts `clock.skew` and emits a `clockSkew` event, `'strict'` also refuses the operation, `'off'` says nothing. It matters because a key that expired should not come back to life because a machine woke from sleep.
- `now: () => number` is the clock the handle reads for TTL, expiry, the timestamps it writes and the expiry filter in the query builder. It defaults to `Date.now`, and a test can pass a counter and move time without waiting. Durations that measure work - the metrics timings, the slow operation log - still read the real clock, because they are about elapsed time rather than about what time it is.

The schema is still version 3.

## 0.12.0

Two additions to restore, and the declarations that 0.11.0 was missing. Neither addition changes an existing call.

### Restore, before you commit to it

- `restoreTo(source, target, { dryRun: true })` returns a preview - integrity, key count, namespaces, schema version, whether the target exists and would be replaced - and writes nothing at all. The source is checked for the preview, so a backup that would fail the restore fails the dry run.
- `restoreTo(source, target, { remap: { old: 'new' } })` rewrites namespaces on the restored copy after the integrity check and before it is moved into place, touching the restored file and never the backup, including the history and audit tables where they exist.

### The declarations 0.11.0 was missing

0.11.0 shipped `deadline()` and `plan()` without declaring them, so a TypeScript consumer could not call either - TS2339 on both, while the runtime took them. Six methods the builder has had for longer were undeclared too: `map`, `groupBy`, `distinct`, `countDistinct`, `explain` and `toSQL`.

All of them are declared now, and a test reads the methods off `class QueryBuilder` in `src/query/builder.js` and fails if one is missing from the declarations. It joins the two that already exist: one compares the options the constructor accepts against `QeedOptions`, and one fails when the declarations refer to a `Qeed` member that is not there.

The schema is still version 3.

## 0.11.0

Three additions to the query surface, none of them changing an existing call.

- `query().deadline(ms)` bounds the work a query does after SQLite hands rows back, with `QEED_QUERY` and `{ reason: 'deadline' }`. It cannot interrupt a single SQLite call, because the API is synchronous.
- `query().plan()` returns the plan SQLite chose with the values it would bind. `estimate` is `null`: SQLite does not publish a row estimate, so the estimate stays `null` rather than showing a number the library cannot stand behind.
- `saveQuery(name, spec)` stores a named query in `qeed_meta`, `runSavedQuery(name)` replays it, and `savedQueries()` and `deleteQuery(name)` manage them. The spec is the serialisable part of the builder, and anything else is refused at save time rather than dropped. A named query survives a reopen and travels with a backup, because it lives in the file; a read-only handle can run one but not write one.

The schema is still version 3.

## 0.10.0

Two additions and two fixes. Neither addition changes an existing call.

- `growthProjection({ horizonMs })` projects stored bytes forward from the `sampleStats()` history by a least-squares line, with the assumption in the answer itself: a projection from N samples, linear, not a promise. Fewer than two samples, or samples that share a timestamp, return `null` and a note rather than a guess.
- `metrics.histogram(name, buckets)` keeps a distribution - cumulative bucket counts, a sum and a count - and `prometheus()` prints it as a real Prometheus histogram (`_bucket`, `_sum`, `_count`, `+Inf` equal to the count) rather than as gauges, so a scraper can compute quantiles. The library does not put a unit in the name because it does not know what is being measured; the caller does. `reset()` clears histograms with the counters.
- `db.metrics` was missing from the shipped types entirely, along with every member of it. It is declared now, with a `HistogramSnapshot` interface. That was a pre-existing gap, not something this release introduced.
- `htmlReport()` wrote a file on a read-only handle while `supportBundle()` refused, so the rule that both need a writable handle was half true. It refuses with `QEED_READONLY` now, and the test covers both writers on a read-only handle.

One thing to know about `prometheus()`: the stored sizes and the counters are always there, but the operation timing series only appear once the caller records them through `db.metrics.observe()` or `db.metrics.time()`. The library itself never calls either.

The schema is still version 3.

## 0.9.0

Four additions, none of them changing an existing call.

- `supportBundle(path)` writes one JSON file with the version, runtime, resolved options (functions and the encryption key replaced), stats, metrics, WAL, health checks and the slow logs, counts only - no key names, no values. `htmlReport(path)` writes the same facts as one self-contained page with no scripts and no external references. Neither carries an absolute path unless asked, and both honour `allowPaths`.
- `onSpan` is called after every public method call with `{ name, op, startedAt, endedAt, durationMs, error }`, which is what a tracer needs to build a span. No span ids, parent context or sampling: those belong to the tracer, and a library that invented them would be wrong about the caller's trace.
- `prometheus({ prefix })` renders the counters, timings and stored sizes as Prometheus text exposition. Every name it prints is one the handle already records. Everything is a gauge, including the counters, because `metrics.reset()` can zero them mid-process and a monotonic counter would then be wrong; durations carry `_milliseconds` in the name.

The schema is still version 3.

## 0.8.0

Six additions, none of them changing an existing call.

- `runMaintenance({ vacuum })` runs `optimize()` or `vacuum()` and records when it ran, how often and which task in `qeed_meta`; `maintenanceDue({ everyMs })` reads that record. Nothing runs on a timer: the caller owns the trigger, and the record in the file is what lets every process share one schedule.
- `sampleStats()` keeps a snapshot of the counters and `statsHistory({ limit })` reads the last 100 back, so a service that already runs on a timer can see a trend without a second store. In memory, per handle, no timer of its own.
- `wal()` reports the journal mode, page size and count, the automatic checkpoint threshold, `walBytes` (how far the main file lags), and the checkpoints this handle ran itself.
- `slowOpMs` times every public method call on the handle and keeps the ones at or past the threshold in `slowOps()` as `{ op, durationMs, at }`, where `op` is the method the caller used - so a `bulkLoad` is one record, not one per inner `set`. Off by default. The existing `slowQueryMs` still covers builder runs only.
- `crdt().conflicts({ doc })` reports the register writes a merge discarded: the winner and every other replica's last write per field, with the clocks that decided it. It cannot tell a concurrent write from an older one - there are no vector clocks - and `compact()` removes the evidence, so the report is empty after a compaction.
- `openRecord: true` records every open of the file in `qeed_meta`: a count, the first and last open, and the pid, package version and Node version that did it. `openRecord()` reads it back from any handle, so a service can answer "was this file opened since the last deploy" without a log. It is opt-in, because recording it turns opening a read-mostly file into a write.

The schema is still version 3.

## 0.7.1

0.7.0 shipped declarations that do not compile, and three sentences that claim more than the code does. Both are fixed here.

### The types

`find()` referred to `Qeed.FilterSpec`, which the namespace never declared, and `filter()` and `orFilter()` were not on `QueryBuilder` at all. The dangling reference alone broke every TypeScript consumer of 0.7.0, not only the ones calling `find()`: `import Qeed = require('@na3san/qeed')` failed with TS2694 before any call. `FilterSpec` is declared, both builder methods are declared, and a new test reads `types/index.d.ts` and fails if it refers to a `Qeed` member the namespace does not declare, or if a static it names does not exist. The suite does not run `tsc`, so this test is the guard that catches the class of error, not a substitute for compiling.

### The import refusal

An `import` stopped by the write budget came back as `{ reason: 'policy' }`, because the policy check and the budget charge shared one catch. The budget refusal now reports `{ reason: 'budget' }` with the line number, and the policy refusal keeps `{ reason: 'policy' }`.

### What 0.7.0 said that it should not have

- "charges every write": deletes and `clear()` are not charged, so they slip past a budget. What is charged is what goes through the write funnels, which is `set`, `mset`, `bulkLoad`, `seed` and `import`. The README row now says so.
- "with `QEED_WRITE` and `{ reason: 'budget' }`" for every entry point: true after the fix above, not before it.
- "`$or` and `$and` composing groups": `$and` branches nest, `$or` does not - a `$or` inside a `$or` throws `QEED_QUERY`.

The schema is still version 3, and every signature is the same as 0.7.0.


## 0.7.0

Three additions, none of them changing an existing call, plus a test that keeps the version strings honest.

### A query as an object

`query().filter(spec)` and `find(spec, options?)` take a plain object: a scalar is `eq`, an array is `in`, `null` is `isNull`, and an object names its operator (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `like`, `in`, `between`, `isNull`), with `$or` and `$and` composing groups. Fields written before `$or` are ANDed with the group, so an object that reads like a filter narrows rather than widens.

### Bounding writes

- `writeBudget: { writes, perMs }` charges every write and refuses once the window is spent, with `QEED_WRITE` and `{ reason: 'budget' }`. It is charged at the same funnels as the key policy, so `mset`, `bulkLoad`, `seed` and `import` are covered rather than `set` alone, and a refused batch writes nothing. `writeBudget()` reports `{ writes, perMs, used, remaining, resetAt }`, and the window slides.
- `allowPaths: [dirs]` confines the files a handle writes: `dump`, `export`, `exportCSV`, `exportSchema`, `backup` and `backupRotating` outside those directories are refused with `{ reason: 'path' }`. Both sides are resolved before the comparison, so a sibling directory that shares a name prefix does not pass.

### Tests

The suite now fails when the version strings go stale: it checks the version the `health()` example prints, the deprecation note's release, any sentence calling a version "this release", and `package-lock.json` against `package.json`. It caught the lock file still naming 0.4.1 while the package was at 0.6.1.

The schema is still version 3.

## 0.6.1

The 0.6.0 package printed `version: '0.5.2'` in the `health()` example and named 0.5.2 in the deprecation note. 0.5.2 was tagged and withdrawn before publication, so the package named a version that does not exist. Both strings now say 0.6.1, checked against what `health()` returns.

Nothing else changed: no runtime code moved, the schema is still version 3, and every signature is the same as 0.6.0.

## 0.6.0

Three reports over what is already stored, two ways to refuse a write, and the shipped types catching up with four options the runtime already accepted. None of them changes an existing call: every signature that works in 0.5.1 behaves the same in 0.6.0.

### Reports over what is stored

- `topPrefixes({ depth, delimiter, limit })` groups the live keys of a namespace by their first segments and returns `{ prefix, keys, bytes }` per group, largest first.
- `sizeHistogram({ buckets })` counts live keys into byte buckets with an overflow bucket, so one oversized value is visible instead of averaged away.
- `hotKeys({ limit })` returns the most read keys with their access counts, from the cache's own counters: keys that are in the cache, in this process, and nothing when the cache is off.

### Refusing a write

- `allowKeys` is a list of glob patterns a written key must match; anything else throws `QEED_WRITE` with `{ reason: 'policy' }`.
- `keyPolicy(key, { namespace })` is the function form: return `true` to allow, or a string to refuse the write with that message.

The check runs at every write entry point, `import` and `bulkLoad` included, so a refused batch writes nothing. It does not filter reads or deletes: a policy decides what may be written, not what may be read.

### Types

`busyRetries`, `busyRetryBudget`, `maxNamespaceBytes` and `debug` were accepted by the constructor but missing from `QeedOptions`, so a TypeScript consumer passing any of them got TS2353. All four are declared now, and a test compares the option set the constructor gates on against the declarations in `types/index.d.ts` and fails if the two disagree in either direction.

The schema is still version 3.

## 0.5.1

`slowQueryMs` was missing from `QeedOptions` in the shipped types, so a TypeScript consumer writing `new Qeed(file, { slowQueryMs: 5 })` got TS2353 while the runtime accepted it. The declaration now matches the option the code reads.

Nothing else changed: no runtime code moved, the schema is still version 3, and every signature is the same as 0.5.0.

## 0.5.0

Five additions. None of them changes an existing call: every signature that works in 0.4.1 behaves the same in 0.5.0, and the two that alter behaviour are opt-in and off by default.

- `set(key, value, { previous: true })` returns `previous`: the value the write replaced, decoded, or `undefined` when the key was absent or had expired. The decode is the cost, which is why it is opt-in; `mset` does not offer it.
- `slidingTtl` makes `get` and `getRaw` extend the expiry of the key they read, so a session lives a window from its last read rather than its last write. Off by default; a read-only handle never slides, a key without an expiry is left alone, and the other reads do not slide, because a scan should not write.
- `listeners()` reports the listener count per event, the watchers and the internal taps; `eventCounts()` counts every emission since the handle opened, listened to or not.
- `closeOnExit()` closes the handle on `SIGINT`, `SIGTERM` and `exit`, then lets the signal do what it would have done, and returns a function that unregisters the handlers.
- `slowQueryMs` turns the query hook into a log without a listener. A builder run at or past the threshold is counted as `slowQuery`, emitted as a `slowQuery` event, and kept in `slowQueries()` with its SQL, namespaces, row count and duration, up to the last 100; `clearSlowQueries()` empties it and returns how many it dropped.

The schema is still version 3.

## 0.4.1

A docs-truth release, and one small fix to go with it. The published site had ten sentences that were no longer true of the code - no `qeed init`, no encryption, two processes losing increments, a test count from an earlier year among them - and every one of them now says what the library actually does. `QEED_DEBUG=1` is read by the constructor, so the sentence in this README about the debug channel is true without calling `optionsFromEnv()` first.

Nothing else changed: the schema is still version 3, every signature is the same as 0.4.0, and the file format did not move.

## 0.4.0

Every call that worked in 0.3.0 keeps its signature. Four defects an audit found before release are fixed, and each fix refuses something that 0.3.0 let through, so read the last section here before you upgrade: nothing that was correct stops working, but four silent wrongs now throw.

### The schema did not change

The schema is still version 3, the version branch tombstones introduced in 0.3.0. A 0.3.0 file opens in 0.4.0 with no migration, and a 0.4.0 file opens in 0.3.0, because the file format is the same one. That is deliberate: 0.4.0 adds calls, not a new shape on disk.

### Handing code a smaller handle

`db.scope({ namespace, prefix, readonly })` returns a handle that reaches one namespace, one key prefix, or reads only. A key outside the boundary throws `QEED_SCOPE` rather than answering `undefined`, a write on a read-only handle throws `QEED_READONLY`, and `mset`, `bulkLoad` and `seed` check every key before writing anything. The boundary holds at every entry point, including `mget`, a per-entry `options.namespace`, and a `query()` whose `prefix()` or `namespaces()` would widen it. It is a boundary for code, not a sandbox: whoever holds the parent handle still has it.

### Keys you can build and check in one place

- `Qeed.keyTemplate(pattern, types)` builds a key from typed values and parses one back, with `int`, `uuid`, `date`, `string` and `RegExp` segments.
- `Qeed.shape({ name: 'string', age: 'int?' })` writes a validator from type names, with `?` for optional, `|null` for nullable, nested shapes and validator functions wherever a name is not enough.

### Filling a database on purpose

- `seed(fixtures, { overwrite })` writes several namespaces in one transaction, from an object of namespace to key/value pairs or from rows that need `meta` or a `ttl`. Running it twice with `overwrite: false` changes nothing, which is what makes it safe on every boot.
- `migrate(name, fn)` runs a migration once, records it in the reserved `qeed_migrations` namespace in the same transaction, and can be retried after a failure; `migrations()` lists what has run.

### Seeing what a handle did

- `debug: true`, or `QEED_DEBUG=1`, emits a `debug` event for export, import, backup, transaction rollback and close.
- `Qeed.deprecate(name, message)` warns once on stderr, counts every use, and can be silenced with `QEED_SUPPRESS_DEPRECATIONS=1`.
- `assertNoWrite(fn)` throws `QEED_UNEXPECTED_WRITE` if a function that should only read writes instead. It is a test helper: it watches this process and does not undo the write.

### A project to start from

`qeed init <directory>` writes a runnable project: a store module, a command line front end, a test, a README and a `.gitignore`. It refuses a non-empty directory without `--force`, and never overwrites a file that already exists: an existing `package.json` or `README.md` is kept and reported as kept.

### Benchmarks are a method, not a table

`bench/report.mjs` runs a preset several times and reports the median, minimum and maximum per scenario with the machine it ran on, and `bench/method.md` states the protocol. No table of figures ships with the package, because a number from one machine says nothing about another. The bench also had a measurement bug: it rounded a duration before dividing, so fast scenarios reported inflated throughput. Each scenario now times its own call.

### Documentation that is tested

Every JavaScript snippet in the reference runs in the suite, the error catalogue is checked against every `QEED_*` code the library can throw in both directions, and the example project under `examples/projects` is copied elsewhere and run there.

### What the pre-release audit found

Four defects, all of them silent wrongs rather than crashes:

- A scoped handle leaked five ways: `mget` never checked its keys, a per-entry `options.namespace` in `mset`, `bulkLoad` or `seed` was honoured, and `query()` on a scoped handle accepted a `prefix()` or `namespaces()` that widened it. All five now throw `QEED_SCOPE`, and a read-only scope can use `mget`, which it previously refused.
- `import` wrote rows straight to the store without running the key schema or the value schema, although both were said to validate. It validates now, inside the import transaction, so a bad row refuses the whole import and names the line.
- `qeed init --force` overwrote an existing `package.json` and `README.md`. It now keeps them and says so. A target that is a file, or a `src/` that is a file or a symlink out of the directory, is refused before anything is written.
- `migrate` with an `async` function wrote after its transaction had closed, so the writes survived a migration that was never recorded. An async function is refused before it runs.

Ten tests cover these, one per entry point, and each one fails on 0.3.0 code.

## 0.3.0 - 2026-12-21

### A 0.3.0 file cannot be opened by 0.2.0

The schema moved to version 3 for the branch tombstones, so a file written by 0.3.0 is refused by 0.2.0 with `QEED_SCHEMA`. Nothing in 0.2.0's data is lost and 0.3.0 opens a 0.2.0 file and migrates it in place, but the upgrade is one-way: copy the file before opening it with 0.3.0 if you may need to go back.

### Property tests

- `test/property.test.js` states seven properties and checks them over generated inputs with a seeded generator and a shrinker that reports a smaller failing case: round trip, `mset` against sequential writes, delete, `inc`, query against a JavaScript predicate, export and import, and namespace isolation.

### Benchmark presets

- `bench/bench.js` takes `--preset smoke|read-heavy|write-heavy|mixed|scan`, `--list`, `--json` and `--keys`, and each preset names the scenarios it runs. The suite runs the smoke preset and checks that a preset does not run scenarios it does not list.

### Typed keys

- `defineKeySchema('user/:id/:field', { id: 'int' })` types the segments of a key. `int`, `uuid`, `date`, `string` and `RegExp` are supported, a key that does not match the shape passes untouched, and every write path enforces it with `QEED_INVALID_KEY`. `removeKeySchema` and `keySchemas` manage the set.

### An example project to copy

- `examples/projects/notes-api` is a small HTTP notes service on Qeed: a store, a `node:http` server and its own tests. The suite copies it elsewhere, links it to the checkout and runs those tests, so the example cannot drift from the library.

### Every snippet is tested

- `test/readme.test.js` runs every JavaScript snippet in the reference, in order, against a real handle in a temporary directory. Fragments and examples that need a port, another process or a prepared directory are fenced `js no-run` and skipped.

### An event recorder

- `db.record({ max, types })` keeps the last events in a bounded in-memory buffer with `entries()`, `counts()`, `clear()` and `stop()`, so a misbehaving handle can be inspected without writing listeners first. Events still reach every `on` listener; a recorder is an extra tap, not a replacement.

### Bracketed condition groups

- `whereGroup(build)` and `orWhereGroup(build)` add a bracketed group, and groups nest, so `(a OR b) AND (c OR d)` is writable. Inside a group: `where`, `whereMeta`, `orWhere`, `whereGroup`, `orWhereGroup`. Values are still bound, and `where`/`orWhere` behave exactly as they did.

### Prepared queries and a query hook

- `prepareQuery(build)` builds a query once and runs it with new values, reusing the compiled statement while the shape stays the same. `preparedStatements()` reports how many are cached, and the cache is capped at 100.
- `onQuery` is called after every builder query with the SQL, bound values, row count and duration. A hook that throws is counted and emitted as `hookError` instead of failing the query.

### A ceiling that fits the file

- `maxFileBytes` below the size the database already occupies is refused at open with `ValidationError` naming the floor, instead of leaving a new file unopenable with `QEED_OPEN` reason `unknown`. The budget is applied after the schema is created, so a fresh file can be given a ceiling of exactly its own size.

### A ceiling on the database file

- `maxFileBytes` caps how large the database file can grow, enforced by SQLite's `max_page_count` so it covers every write path. A refused write reports `QEED_DISK_FULL` with `reason: 'file-size'`. `db.fileBudget()` reports the limit and what is left.
- A transaction that SQLite has already rolled back now reports the error that caused it. Before this, a full disk or a hit budget inside a transaction surfaced as "could not be rolled back" and hid the real reason.

### Bulk loading

- `bulkLoad(entries, options)` fills a database in one transaction with one upsert per row, skipping the read-then-write `set` does. `overwrite: false` keeps existing keys. It falls back to the exact `set` path, reported as `mode: 'set'`, when per-namespace byte budgets or history are on.

### HAVING on grouped queries

- `groupBy(field, { aggregate, having })` aggregates a numeric field per group and filters groups on `count`, `sum`, `avg`, `min` or `max`. `minCount` still works, and calling `groupBy` without the new options returns exactly what it did before.

### A checked export file

- `export` now ends the NDJSON with a footer carrying the row count and the SHA-256 of the rows. `import` verifies it when present, refuses a mismatch with `QEED_INTEGRITY` before committing anything, and still accepts an older file with no footer, reporting `verified: false`.

### Plugin registration

- `db.use({ name, install(store) })` runs `install` once with the handle, chains, refuses a duplicate name with `QEED_EXISTS`, and does not register a plugin that throws. `plugins()` lists what is installed.

### A byte budget per namespace

- `maxNamespaceBytes` refuses a write that would take one namespace past the budget, with `QEED_WRITE` and `reason: 'budget'`. It counts stored value bytes, so overwriting a key costs the replacement rather than the sum, and a refused batch leaves nothing behind.

### Busy retry policy

- `busyRetries` (default `0`) and `busyRetryBudget` (default 2000 ms) make a write wait out a lock another process holds instead of failing on the first collision. The retry covers the transaction start, which is where the lock is taken, and it never retries an error that is not `SQLITE_BUSY`/`SQLITE_LOCKED`.

### Import merge policies

- `import(path, { policy })` takes `'skip'` (keep what is here), `'overwrite'` (take the file's row) or `'newer'` (take it only when its `updatedAt` is newer than the stored row). `{ overwrite: false }` still means `'skip'`.

### Opening a file another process holds

- Opening a database waits out `SQLITE_BUSY` from the pragmas and the schema migration for up to two seconds instead of failing on the first collision, so two processes opening one file at the same moment both get a handle. A file that stays locked still fails with `QEED_BUSY`.
- A worker whose open fails now posts the coded error back instead of dying during module load, so `ready()` rejects with `QEED_OPEN` instead of staying pending and hanging the caller.

### Storage hygiene

- `delete(key, { secure: true })` overwrites the stored bytes before removing the row.
- `db.cache.clearPrefix(prefix, { namespace })` drops one key family from the cache and leaves the rest.
- `stats().cache.namespaces` reports hits, misses and hit rate per namespace.
- `stats({ redact: true })` reports the file's base name instead of its path.

### Branch tombstones

A delete made inside a branch used to vanish, so a merge could not tell it from a key that never existed.

- `delete` writes a tombstone row into `qeed_tombstones`, and writing the key again clears it. `tombstones()` lists them.
- `mergeBranch` applies the branch's tombstones to the live file, and a live write newer than the delete wins and is reported as a conflict.
- `dump` carries the tombstones, so a rebuilt file knows what was deleted.
- The schema is version 3; a version 2 file migrates on open.

### Observability and integrity

Six gaps that made a running store harder to look at than it needed to be.

- `stats().space` reports `pageSize`, `pages`, `freePages` and `fragmentation`; `stats().errors` counts failures by code per handle.
- `health()` answers a supervisor in one call: a quick check, the key count, and `ok: false` instead of a throw.
- `quickCheck: true` runs the quick check at open, so a damaged file fails where it is opened.
- `walAutocheckpoint` sets the WAL checkpoint interval.
- `vacuum({ incremental: true })` frees the freelist without rewriting, and refuses a file without `auto_vacuum`.
- A corrupt file reports `QEED_CORRUPT` at open instead of `QEED_OPEN`, and `stats()` on a damaged file raises a coded error instead of a raw `SqliteError`.
- Every error code is listed with its meaning and the HTTP status the server answers with.
- `getRaw(key)` returns the stored bytes with their type and codec and no decoding, which is what a caller needs to stream a blob or to see what a compressed or sealed row actually holds.

### Bounded blocking

A call that waits for a lock or for a busy file can no longer stall the calling thread for minutes.

- `Qeed.reopen` takes `reopenBudget` (default 5000 ms). When the file stays busy for the whole budget it throws `QEED_BUSY` with `reason: 'budget'` instead of sleeping through every remaining attempt, so the worst case is the budget rather than `reopenAttempts` times `reopenWait`.
- `withLock` caps `wait` at 60000 ms and refuses a larger value with `ValidationError`, because that wait blocks the calling thread.
- CI runs the suite under `timeout 600`, so a test process that never exits fails the job in ten minutes and the log names the test it stopped at.

### Convenience pack

The small calls that were still hand-written on top of `set` and `delete`.

- `rename`, `copy` and `move` carry a value with its ttl and meta in one transaction.
- `touch`, `expire` and `persist` change an expiry without rewriting the value.
- `deleteMany` and `deletePrefix` remove lists and key families in one transaction.
- `setPath` writes a dotted path and returns the new object.
- `swap` exchanges two values in one transaction.
- `inspect` returns one key's type, value, meta, timestamps and remaining ttl.
- `forEach` is a synchronous loop over entries.

### Query builder

Aggregates, grouping, more filters, cursors and bulk writes on the builder.

- `aggregate`, `sum`, `avg`, `min`, `max`, `groupBy`, `distinct` and `countDistinct` on the builder.
- `whereType`, `whereMeta`, `whereText` and `whereBetween`, the last taking `Date` bounds.
- `contains`, `startsWith`, `endsWith` and `has` operators, with the LIKE pattern escaped.
- `after(key)` keyset cursor, `namespaces([...])`, `map`, `each`, `sample`, `explain` and `sort().nulls()`.
- `updateAll(patchOrFn)` and `deleteAll()` over every matched row in one transaction.
- Array-index projection such as `select('tags.0')`.

### Counting, paging and meta

- `count({ prefix, match })` counts live keys, expired rows excluded.
- `page({ after, limit, reverse })` walks a namespace with a key cursor and returns `{ entries, cursor, hasMore }`.
- `reverse` and `match` (glob) on `keys`, `values` and `entries`.
- `stat(key)` reports type, stored bytes, meta bytes, timestamps and the remaining ttl.
- `getMeta` and `setMeta` read and write meta without rewriting the value by hand.

### Operations

- `advice()` reports free pages and recommends a vacuum or a sweep.
- `backupReport(path)` describes the contents of a backup copy.
- `SQLITE_FULL` now surfaces as `QEED_DISK_FULL`, and an io error as `QEED_IO`.

### Exports and reopen

- `exportCSV`, `dump` (a rebuildable SQL script) and `exportSchema`.
- `Qeed.reopen(handle, options)` reopens the same file after a restore, retrying on `QEED_BUSY`.

### Followers, restore and environment

- `refresh()` re-reads a follower after another process wrote the file.
- `Qeed.restoreTo(source, target)` restores into a new file and returns a handle on it.
- `Qeed.optionsFromEnv()` builds options from `QEED_*` variables; nothing is read automatically.

### Fixed
- Every generated column reference is qualified with `qeed.`, because `json_each` carries its own `key`, `value` and `type` columns.

### Phase 5 to 17: CRDT, cluster, memory, branches, shards, vectors

Phase 5 of the build: a CRDT layer for replicated documents. Additive only; every 0.2.0 call keeps its signature and behaviour.

### Added

- `db.crdt({ replicaId, namespace })`: a replicated document layer over the same file. Per-field hybrid logical clocks, an OR-Set for set fields, RGA for ordered lists, and a documented conflict policy (`set` is last-writer-wins, `add`/`remove` is an OR-Set, `insert`/`deleteAt` is RGA ordered by clock).
- `replica.doc(name)` with `set`, `get`, `add`, `remove`, `insert`, `deleteAt`, `list`, `value`, `ops`.
- `replica.applyOps`, `replica.exportOps`, `replica.ops`, `replica.sync(peer)`, `replica.state`, `replica.sequence`, `replica.documents`, `replica.size` for exchanging deltas and reading the merged state.
- `db.vectors().buildIndex({ lists })`, `indexStats()`, `dropIndex()` and `nearest(..., { index: true, nprobe })`: an optional approximate index over the vectors (deterministic k-means, cosine centroids, list probing) with stale detection that refuses rather than answering from an out-of-date index. The default stays the exact scan. 12 tests.
- `Qeed.sharded().rebalance(files, { overwrite, verify })`: copies every key, in every namespace, into a new shard set at its new hash home, with an optional read-back verification and a refusal to write into a target that already holds data. It never deletes from the source. 6 tests.
- `Qeed.sharded()` gained `query()` (one query across every shard, merged in key order, with `sort`, global `limit`/`offset`, `count`) and the lock surface (`acquireLock`, `releaseLock`, `renewLock`, `withLock`, `locks`, `purgeLocks`) routed by the lock name so every process agrees on the shard that holds it. 10 tests, 8 attack cases and 10 fuzz seeds. Cross-shard transactions are still missing and the README says so.
- `db.mergeBranch(name, { strategy, dryRun })`: merges a branch back by last write per key (`newest`), by filling gaps (`ours`) or by taking the branch wholesale (`branch`), with a report of what was added, updated, kept, skipped and conflicted. Deletions are not propagated and the report says so. 11 tests, 16 attack cases and 10 fuzz seeds.
- `db.cluster(name, { nodeId, lease })`: single-writer coordination over one file - a lease based leader, a monotonic term used as a fence, and an append-only log written in the same transaction as the change. `join`, `heartbeat`, `leave`, `members`, `leader`, `campaign`, `renew`, `resign`, `isLeader`, `fence`, `write`, `log`, `lastIndex`, `appliedIndex`, `exportLog`, `applyLog`, `status`.
- `ClusterError` (`QEED_CLUSTER`) and `NotLeaderError` (`QEED_NOT_LEADER`), exported on `Qeed.errors`.
- `db.memory(name, { dedupe })`: a cosine threshold that folds a near duplicate into the memory it matches (higher importance wins, metadata merged, creation time kept) instead of storing a second copy. 6 tests.
- `db.memory(name, { embedder, ttl, maxItems, halfLife, rerank, lexicalWeight, semanticWeight })`: an agent memory over `db.vectors()` - text stored with a vector, `remember`, `recall` (full text and vector rankings fused, then reranked), `forget`, `prune`, `list`, `get`, `stats`. The embedding provider is pluggable and nothing calls the network; the bundled `hashingEmbedder` is lexical, not semantic.
- 16 tests in `test/memory.test.js`, 52 new attack cases in `test/hostile.test.js` and 30 new fuzz cases in `test/fuzz.test.js` for the memory surface.
- 19 tests in `test/cluster.test.js`, 49 new attack cases in `test/hostile.test.js` and 60 new fuzz cases in `test/fuzz.test.js` for the cluster surface.
- The cluster is coordination between handles on one file: no transport, no quorum across machines, no log compaction. 
- `replica.exportTo(file, { append })` and `replica.applyFrom(file)`: a file transport for CRDT deltas (NDJSON with a versioned header), for a shared folder or a synced drive. Malformed lines are counted, a file from another version is refused, and nothing is assumed about who moves the file. 9 tests.
- `replica.compact({ doc })`: rewrites the CRDT log as a minimal equivalent operation set (superseded registers, suppressed set adds and orphaned deleted inserts go; every delete and remove stays), so the log no longer grows with the edit history. 8 tests in `test/crdt.test.js`, 8 attack cases and 15 fuzz seeds for compaction.
- 17 tests in `test/crdt.test.js`, including opposite-order convergence and a 100-seed randomised convergence test over three replicas.
- 74 new attack cases in `test/hostile.test.js` and 120 new fuzz cases in `test/fuzz.test.js` for the CRDT surface.

### Notes

- There is no transport. `exportOps()` and `sync()` hand you the deltas; sending them anywhere is the caller's job. The operation log is not compacted, so a sync costs the whole history.
- Two replicas must not share a `replicaId`.

## 0.2.0

A larger release: writes are now atomic across processes, and the store gained history, compression, encryption, full text search, locks, validation, integrity checking and a change log. Every existing method keeps its signature.

**Schema version 2.** A 0.1.1 file migrates in place the first time a writable handle opens it. The new tables (`qeed_history`, `qeed_change`, `qeed_audit`, `qeed_locks`, `qeed_quarantine`, `qeed_fts`) and the new `codec` column are created then. A read-only handle on an unmigrated file still opens and reads; it just cannot use the new features. A 0.1.1 release refuses a 0.2.0 file, because its schema version is newer than it understands.

### Tests

- 1,165 distinct hostile and fuzz cases: `test/hostile.test.js` (365 attack cases) and `test/fuzz.test.js` (800 seeded fuzz cases), plus `npm run test:hostile`.

### Changed

- `inc`, `dec`, `push`, `pull`, `merge`, `update`, `ensure` and `set` take SQLite's write lock for the whole read-modify-write, so concurrent writers in separate processes no longer lose updates. Previously the counter was read-modify-write inside one process only.
- A transaction that cannot take the write lock now reports `QEED_BUSY` instead of `QEED_TRANSACTION`, so a busy file is distinguishable from a failed callback.
- `stats().cache` reports `bytes` and `maxBytes` as well as entries.
- `set` keeps reporting `created` from the handle's view of the row, as before; the write itself is an upsert either way.

### Added

- A `qeed` command line tool (`bin/qeed.js`) with get, set, delete, inc, dec, push, pull, keys, entries, stats, search, query, history, revert, changes, export, import, backup, restore, verify, repair and audit, `--json` output and distinct exit codes.
- `QeedWorker`, exported as `@na3san/qeed/worker`: a promise based handle on a database in a worker thread, with the same errors and the same cross-process rules.
- `db.listen({ port, host, token })`: an HTTP API on `node:http` with bearer auth, a body size cap, loopback by default and a refusal to bind publicly without a token.
- `watchShared(pattern, listener)`: follows the change log so another process's writes are seen.
- `liveQuery(source, listener)`: re-runs a query or function when the data behind it changes, with deep equality before calling back, and an optional change log poll.
- `db.queue(name)`: a job queue with priorities, delays, leases, exponential or fixed backoff with jitter, five field cron schedules, `process()`, `stats()`, `retryFailed()`.
- `Qeed.sharded(files)`: key routing across several files by FNV-1a hash, with `mget`/`mset`/`keys` merged across shards.
- `db.branch(name)`, `db.branches()`, `db.checkout(name)`, `db.dropBranch(name)`: named copies of the file, verified, with restore.
- `db.backupRotating(directory, { keep })`: timestamped backups with old copies pruned.
- `db.vectors()`: `set`, `get`, `remove`, `nearest` over Float32 vectors, brute force cosine or euclidean, no index.
- `setIf(key, expected, value)` compare-and-set, with `Qeed.MISSING` for "must not exist" and predicate support.
- `mget`, `mset`, `batch`, `many`: batched reads in one query, batched writes in one transaction.
- `iterate()` async iterator over a namespace, in pages, forwards or backwards, with prefix and limit.
- Named locks: `acquireLock`, `releaseLock`, `renewLock`, `locks`, `purgeLocks`, `withLock`. Leases expire, so a dead holder cannot block the others.
- `history(key)`, `revert(key)`, `at(timestamp)` behind the `history` option, with `historyMaxVersions`.
- `compression: 'auto'` plus a per-write `compress` flag, recorded in the new `codec` column.
- `encryptionKey`: AES-256-GCM per value, random IV, scrypt for passphrases, salt stored in `qeed_meta`.
- `fts: true` plus `search(text)` on an FTS5 index with bm25 ranking and snippets, and `rebuildSearchIndex()`.
- `defineSchema`, `removeSchema`, `validate` and `Qeed.validators` for runtime value validation on every write path.
- `verify()` and `repair()`, including quarantine of unreadable rows and search index rebuild.
- `createMetaIndex`, `dropMetaIndex`, `indexes()` for expression indexes on meta fields.
- `changeLog: true` with `changes({ since })` and `changeSequence()`, so another process can follow along.
- `audit: true` with a SHA-256 hash chain: `audit.list`, `audit.verify`, `audit.assertIntact`.
- `cacheMaxBytes` byte budget for the read cache, and `cacheConsistency: 'file'` to drop the cache when another connection commits.
- `maxKeys` per-namespace eviction of the least recently written keys, with an `evict` event.
- `preset: 'fast' | 'balanced' | 'durable'` pragma presets; explicit options still win.
- New error classes and codes: `DecryptionError` (`QEED_DECRYPT`), `LockError` (`QEED_LOCK`), `SearchError` (`QEED_SEARCH`), `IntegrityError` (`QEED_INTEGRITY`), `ServerError` (`QEED_SERVER`), `QueueError` (`QEED_QUEUE`).
- The query builder refuses field filters, sorts and projections on a handle that stores compressed or encrypted values, instead of silently missing rows.

## 0.1.1

- **Minimum Node.js is now 22.** Node 18 and Node 20 are end of life, so `engines.node` is `>=22`.
- **The driver moved to `better-sqlite3` 13.x** (`^13.2.0`, was `^11.10.0`). That brings SQLite 3.54.1 and the N-API build, where one prebuilt binary works across Node versions.
- The public API is unchanged: no signature, option, event or error code changed, and existing database files open as they did.
- CI runs the suite on Node 22 and 24.

## 0.1.0

Initial release.
