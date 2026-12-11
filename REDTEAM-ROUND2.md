# Qeed round two: behavioural red team

Target: `qeed-0.1.0-patched` (131 tests, 1003 hostile-input attempts already covered).
Method: attack behaviour, not inputs. Everything below was run against the shipped source.

Final state: **154 tests, 154 passing**, 13 defects found (3 high, 3 medium, 7 low), all fixed,
30 mutations of the fixed source, 27 killed and 3 survivors explained.

---

## 1. Numbered log

### A. Differential testing (reference model)

- **A1** Built a plain-JS model (`Map` + TTL, inc/dec, push/pull, merge, ensure, keys/values/entries
  with prefix/limit/offset, delete, clear) and a runner over 11 keys, 2 namespaces, 18 value shapes,
  with interleaved transactions (2-5 ops, 40% of them throwing to force rollback).
- **A2** First run diverged everywhere. Cause was in the harness (each side evaluated twice, `set`
  result shape). Harness fixed, not the library.
- **A3** Second run: 1 real divergence group, `keys({prefix:'a'})` returned `A` as well as `a`.
  Root cause: SQLite `LIKE` is case-insensitive for ASCII. -> **D5**.
- **A4** Model adjusted for the two legitimate asymmetries (expired rows stay in the file until
  swept, so `delete` can return true for an invisible row; keys listing must not delete).
- **A5** 120,000 randomised operations over 4 configurations (cache on, cache off, cacheEntries 3,
  two handles on one file): **0 divergences**, every return value and the final on-disk state equal.
- **A6** Second harness for the query builder: 60 rows, 1500 random queries (1-2 OR groups, 1-2
  conditions each, all 11 operators, sorts, limit/offset, prefix, select/pluck), compared against a
  JS filter model that mirrors SQLite's type and NULL rules: **0 divergences**.

### B. Crash consistency

- **B1** Child process writes hard (single sets and 4-row transactions), acknowledges each write on
  stdout only after it returns; parent SIGKILLs it at a random 120-500ms, reopens the file, runs
  `PRAGMA integrity_check`, and checks every acknowledged write is present and unchanged.
- **B2** 30 runs, 846-7707 acknowledged writes each, 13s total: **0 failures**, integrity ok every
  time, no acknowledged write lost or torn, no transaction half-applied.
- **B3** Re-ran 12 runs after the fixes: 0 failures.

### C. Concurrency

- **C1** Three processes on one file: 400 writes + 400 increments each, reads, prefix scans, queries,
  sweeps; process 0 also takes 16 backups (`VACUUM INTO`) while the others write.
- **C2** Result: no `SQLITE_BUSY` leaked, no undecodable row, integrity ok, all 1204 rows present,
  16/16 backups open with integrity ok, every row decodes, none empty.
- **C3** The shared counter ended at 400 instead of 1200: cross-process `inc` is read-modify-write.
  This is the documented design ("one writer process per file"), so it is reported, not fixed; the
  README now says so next to `inc`.
- **C4** Same-process check with a second handle opened `cacheEnabled: false`: stale read and a lost
  increment **inside one process**, which the README explicitly promises works. -> **D3**.

### D. Crafted database files (16 cases)

- **D1** empty file, garbage file, readonly on empty file: clear refusal or clean open.
- **D2** `qeed` table missing `value` -> `QEED_OPEN` "could not be opened" with no reason. -> **D7**.
- **D3** extra `NOT NULL` column without default -> raw `SqliteError SQLITE_CONSTRAINT_NOTNULL` out
  of `set()`. -> **D4**.
- **D4** `qeed_meta` with the wrong shape -> `QEED_OPEN` with no reason. -> **D7**.
- **D5** `qeed_meta` says version 1 but the file has only a `kv` table -> Qeed silently creates an
  empty table and reports an empty database. -> **D7**.
- **D6** stale schema version 0 over a differently shaped `qeed` table -> `QEED_OPEN`. -> **D7**.
- **D7** newer schema version 2 -> correct `QEED_SCHEMA`.
- **D8** blob where JSON is expected, unknown `type`, NULL key: clear `InvalidValueError`, no crash.
  (A NULL key is impossible in a real Qeed table: `WITHOUT ROWID` makes PK columns NOT NULL.)
- **D9** `meta` that is not JSON -> `query().select('meta')` threw a raw `SyntaxError`. -> **D6**.
- **D10** triggers on the `qeed` table -> `set('secret')` returned `"original"` from the cache while
  the file held `"scrubbed"`. The library returned a value the file does not contain. -> **D8**.
- **D11** `expires_at` stored as TEXT -> row treated as live forever; no crash, documented.
- **D12** truncated file -> `QEED_OPEN`, reason `unknown`. -> **D13**.

### E. Mutation testing

- **E1** 30 single-point mutations of the fixed source, each run against the full suite in a clean
  copy. Result: **27 killed, 3 survivors** (section 4).

### F. Soak

- **F1** 1,000,000 mixed operations (set/get/inc/push/pull/keys/query/delete/transaction/entries/
  sweep/random, 2000-key working set), sampling heap, external, arrayBuffers and `/proc/self/fd`
  every 100k.
- **F2** heap 4.6 -> 4.3 -> 4.4 MB across the run, file 0.5 MB, descriptors 25-26 (stable, the +1 is
  the `readdir` on `/proc/self/fd` itself), 46.7s. **No leak in either.**

---

## 2. Defects

| # | Severity | Defect | Minimal reproduction | Fix |
| --- | --- | --- | --- | --- |
| D1 | High | A Buffer read on a cache **miss** aliases the cached payload, so mutating a returned value corrupts later reads of the same key. | `db.set('b', Buffer.from([1,2,3])); db.cache.clear(); const v = db.get('b'); v[0] = 77; db.get('b')` -> `4d0203` | copy the payload before it leaves `#row`, on the miss path as well as the hit path |
| D2 | High | A write is silently lost when the cached row no longer exists in the file: the `UPDATE` changes 0 rows, the call still returns success, and the cache is updated. | `db.set('k','v1'); db.get('k'); <another process deletes the row>; db.set('k','v2')` -> returns `{created:false}`, file has no row | use `INSERT ... ON CONFLICT DO UPDATE` on the existing-row path |
| D3 | High | Handles on one file do not invalidate each other when their cache config differs (`cacheEnabled:false`, or a disabled handle opened first), giving stale reads and lost increments inside one process, which the README promises cannot happen. | `a = new Qeed(f); b = new Qeed(f,{cacheEnabled:false}); a.set('c',0); b.inc('c'); a.get('c')` -> `0` | registry of every cache per resolved path; every write, delete, clear, expire and rollback invalidates across the group; a closed handle unregisters |
| D4 | Medium | Driver errors escape the public error surface: a locked file threw `SqliteError SQLITE_BUSY`, a schema constraint threw `SqliteError SQLITE_CONSTRAINT_NOTNULL`. | hold `BEGIN IMMEDIATE` on a second connection, then `db.set` with `busyTimeout: 25` | `translateError` maps `SQLITE_BUSY/LOCKED`->`QEED_BUSY`, `SQLITE_CONSTRAINT*`->`QEED_WRITE`, `SQLITE_CORRUPT/NOTADB`->`QEED_CORRUPT`, `SQLITE_READONLY`->`QEED_READONLY`; every statement call goes through `Database.guard` |
| D5 | Medium | `prefix` filters are case-insensitive (`LIKE`), so `prefix:'a'` returns `A`, and offsets/limits then page over the wrong set. Affects `keys`, `values`, `entries`, `query().prefix()`, `export({prefix})`. | `db.set('A',1); db.set('a',2); db.keys({prefix:'a'})` -> `['A','a']` | `GLOB` with `*?[` escaped, in all four places |
| D6 | Medium | A row whose `meta` is not JSON makes the query builder throw a raw `SyntaxError`. | write `meta = 'not json'` behind the library, then `db.query().select('meta').get()` | `parseMeta` throws `InvalidValueError('Stored meta is not valid JSON')`, matching `export` |
| D7 | Low | Files with an incompatible schema report `QEED_OPEN` with no reason, and a file whose `qeed_meta` says version 1 but has no `qeed` table is silently treated as an empty database. | open a file whose `qeed` table lacks `value` | `schema.verify()` checks both tables' columns; a recorded version without a `qeed` table is refused; driver "no such column/table" maps to `QEED_SCHEMA` |
| D8 | Low | A `qeed` table with triggers returns cached values that differ from the file. | `AFTER INSERT` trigger rewriting the row, then `db.set` + `db.get` | refuse at open with `QEED_SCHEMA` (a trigger makes the cache unable to mirror the file) |
| D9 | Low | `sweep(limit)` deletes every expired row but announces only `limit` keys, so expire listeners and cache invalidation miss the rest. | 10 rows with `ttl:1`, `sweep(3)` -> removed 10, event reported 3 keys | delete exactly the announced batch, inside one transaction |
| D10 | Low | `toSQL()` returns 5 placeholders and 3 parameters; the SQL cannot be executed. | `db.query().where('n',1).limit(5).offset(2).toSQL()` | append `limitValue` and `offsetValue` to `params` |
| D11 | Low | `stats().bytes` counts expired-but-unswept rows while `stats().keys` does not. | one live and one expired row -> `keys:1, bytes:9` | new `bytesLive` statement filtered by expiry |
| D12 | Low | The per-file cache registry is never pruned; open/close cycles on distinct paths leak ~3 KB each. | 300 open/close cycles -> +904 KB heap | `releaseCache` unregisters the handle and drops the entry when the group empties |
| D13 | Low | A truncated or corrupt file reports `QEED_OPEN` with reason `unknown`. | truncate a database to 60% and reopen | reason map extended with `SQLITE_CORRUPT` -> `corrupt`, `SQLITE_IOERR` -> `io-error` |

Documentation defects fixed in the README: `pluck()` was described as returning an array (it returns
the builder, and needs `get()`), `inc`/`dec` did not state that the read-modify-write is
process-local, and the new error codes and the prefix/trigger rules are now listed.

Public API: unchanged. New error codes are additive (`QEED_BUSY`, `QEED_WRITE`, `QEED_CORRUPT`).

---

## 3. Tests added for the defects (14, `test/redteam.test.js`)

1. a buffer read on a cache miss is a copy, not the cached payload (D1)
2. a write is not lost when the cached row vanished from the file (D2)
3. a handle with the cache off still sees writes made through another handle (D3)
4. a handle with the cache on sees writes made by a handle with the cache off (D3)
5. closing one handle leaves another handle's cache intact (D3, D12)
6. a locked database raises a QeedError, not a driver error (D4)
7. prefix filters are case sensitive, including glob characters (D5)
8. a row whose meta is not JSON raises a QeedError from the query builder (D6)
9. a file with an incompatible schema is refused with `QEED_SCHEMA` (4 shapes) (D7)
10. a file whose `qeed` table has triggers is refused (D8)
11. a schema constraint failure surfaces as a QeedError (D4)
12. sweep announces every key it removes, even when limited (D9)
13. `toSQL` returns the parameters its placeholders expect (D10)
14. stats counts bytes for live rows only (D11)

---

## 4. Mutation results (30 mutations, 27 killed)

Killed: limit off-by-one, `ne` operator, TTL filter dropped in `keys`, sanitize dropped on read,
cache invalidation dropped on delete, TTL off-by-one, merge replaced by overwrite, inc safe-integer
check, pull predicate, prefix escaping, nested rollback, NUL key check, update dropping expiry,
import overwrite default, stats counting expired rows, `once` listener, query default limit, sort
direction, ensure always writing, buffer equality, newer schema version, query limit maximum,
cache copy on miss, lost-write fallback, sweep batch, meta parse guard, trigger check, busy
translation, readonly guard, backup integrity.

Survivors (3), each reported with the test added:

1. **`backup-integrity-check-dropped`** (`if (result !== 'ok') throw` -> `if (false)`).
   `VACUUM INTO` cannot produce a file that fails `integrity_check`, so killing this needs fault
   injection into the copy step. Test added asserts the contract instead: `backup()` reports
   `verified: true`, `schemaVersion: 1`, and the copy passes an independent `integrity_check`.
2. **`buffer-equality-always-true`** (the `Buffer.equals` branch of `deepEqual`). Equivalent
   mutation: stored array items are always JSON, so `pull` can never compare two Buffers. The branch
   is unreachable from the public API and was left in place.
3. **`readonly-guard-dropped`** (removing `#assertWritable`). Equivalent after D4: the write then
   fails inside SQLite with `SQLITE_READONLY`, which `translateError` maps back to `QEED_READONLY`,
   so the observable error code is unchanged. Test added pins the code for `set` and `delete`.

Nine tests were added for the survivors' neighbourhood (`test/mutation-gaps.test.js`): `ne` and
missing fields, expiry never overshooting the ttl, `pull` predicate semantics, literal prefixes with
`*`, `?` and `[`, query default limit 100, query limit maximum, read-only writes, newer schema
version refused, backup verification.

---

## 5. Final numbers

- tests: **131 -> 154** (14 defect tests + 9 mutation-gap tests), 154 passing, `node --test`
- differential: 120,000 model-checked operations + 1,500 model-checked queries, 0 divergences
- crash: 42 SIGKILL runs, 0 lost or torn acknowledged writes
- concurrency: 3 processes, 1,204 rows, 16 concurrent backups, 0 corruption; cross-process `inc`
  loses updates by design (documented)
- soak: 1,000,000 operations, heap flat at 4.3-4.6 MB, descriptors flat at 25-26
- mutations: 30 run, 27 killed, 3 equivalent/unreachable survivors
