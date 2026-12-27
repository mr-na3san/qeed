# @na3san/qeed-keyv

A [Keyv](https://github.com/jaredwray/keyv) store backed by [Qeed](https://github.com/mr-na3san/qeed), so a cache lives in the same SQLite file as the rest of an application and survives a restart.

```bash
npm install @na3san/qeed-keyv keyv @na3san/qeed
```

```js
import { Keyv } from 'keyv';
import Qeed from '@na3san/qeed';
import { QeedKeyvStore } from '@na3san/qeed-keyv';

const db = new Qeed('app.sqlite');
const keyv = new Keyv({ store: new QeedKeyvStore({ db }) });

await keyv.set('user:1', { name: 'Ada' }, 60_000);
await keyv.get('user:1');
await keyv.delete('user:1');
```

## What it is

The store implements `get`, `getMany`, `set`, `setMany`, `delete`, `deleteMany`, `has`, `clear`, `iterator` and `disconnect`. Keyv 6 wraps it in its own bridge and prefixes every key with the Keyv namespace, so two Keyv instances can share one store and one Qeed namespace without touching each other's keys.

The constructor takes `{ db, namespace, ttl }`:

| option | default | what it does |
| --- | --- | --- |
| `db` | none, required | a Qeed handle owned by the caller. The adapter never opens or closes it. |
| `namespace` | `'keyv'` | the Qeed namespace the cache lives in, so a cache and the rest of an application can share one file without sharing keys. It follows Qeed's own rule (1-64 characters of letters, digits, dot, colon, underscore or hyphen, starting with a letter or digit) and is checked in the constructor, which throws the same `ValidationError` Qeed would. It also cannot contain `::`, the separator Keyv uses to prefix keys, because `a` and `a::b` would then overlap and a clear of one would take the other's rows. A namespace with `::` in it that otherwise fits the rule, such as `a::b`, is refused at construction with a `TypeError`; one that breaks the rule as well, such as `::` alone, gets the `ValidationError` first. |
| `ttl` | none | a default time to live in milliseconds, used when a `set` carries no expiry. |

`createStore(options)` is the same thing as a function, for a codebase that prefers one.

## What is stored, and what is not

Keyv serializes the value before it reaches the store, so what Qeed holds is Keyv's own encoding of it, readable by any other Keyv over the same store.

A key reaches the store already prefixed with the Keyv namespace, for example `session::user:1`, inside the Qeed namespace the store was constructed with. Two Keyv instances over one store therefore keep their keys apart, and `clear()` on one removes only its own. An empty key is refused with a `TypeError` rather than stored under a name nothing can look up.

A ttl becomes Qeed's `ttl`, so expiry is enforced by the file rather than by a timer in the process, and a key that expired is gone for every process that opens it. The store reads the number it is given two ways: below `1e12` it is a relative duration in milliseconds, which is what Keyv's bridge sends, and at or above `1e12` it is an absolute timestamp in Unix milliseconds. A value in between, meaning at or above `1e12` but before 2020, is refused with a `RangeError` rather than read as an expiry that has already passed: it is the one band where a relative duration and a real timestamp cannot be told apart, and dropping the write would hide the mistake. A ttl that has genuinely passed still deletes the key.

## The honest limits

- Every `get` is a SQLite read and every `set` is a transaction. That is fast for a cache that fits the page cache and slower than Keyv's in-memory map for a hot loop; pair it with `cacheEntries` if reads dominate.
- There is no `Keyv` serialization or compression layer of its own: use Qeed's `compression: 'auto'` or `encryptionKey` on the handle, which apply to everything in the file rather than to this namespace alone.
- `iterator()` walks the store's Qeed namespace through `entries()`, in key order, and Keyv filters the prefix it cares about. It is not a snapshot: a write made during iteration may or may not appear.
- A `Keyv` created without a namespace sends no prefix, so it reads and clears the whole Qeed namespace the store was built on, including keys another namespaced `Keyv` over the same store wrote. That is Keyv's rule for an unnamed instance, not a property of this store: give every `Keyv` a namespace when more than one shares a store.

## Changes

**0.1.7** - `setMany` now answers one boolean per entry, which is what Keyv's storage adapter contract asks for, instead of a single `true`. Each entry that was written, or deleted because its expiry had already passed, reports `true`. No other behaviour changed.

**0.1.6** - packaging only, no code change. The package ships its own TypeScript declarations and the MIT licence file, and the manifest points at the declarations through `types` and the `exports` map.

**0.1.5** - the store no longer declares a `capabilities` getter, so Keyv 6 bridges it and prefixes keys per Keyv namespace: two Keyv instances over one store keep their own keys, and `clear()` on one leaves the other's alone. Expiry works through both shapes, the relative ttl Keyv's bridge sends and an absolute timestamp, and `setMany` reads the per-entry `ttl` Keyv sends so a batch with a ttl leaves no rows behind after the sweeper runs. A namespace containing `::` is refused, and a ttl that falls between the relative range and a real timestamp is a `RangeError` instead of a silent no-op. An `expires` already in the past deletes the key instead of writing a row that never expires.

**0.1.4** - `setMany` takes the entry objects Keyv 6 sends as well as `[key, value]` pairs, honours each entry's expiry and writes in one transaction. Before, every `setMany` threw inside Keyv and nothing was stored.

## TypeScript

The package ships its own declarations in `index.d.ts`, so no `@types` package is needed. `QeedKeyvStore` is declared with the methods it implements and the `[key, value]` or `{ key, value, ttl }` entries `setMany` accepts.

## Tests

```bash
npm test
```

The suite runs against the real `keyv` package: the store is bridged, values round trip, a ttl expires and the row is gone after `runMaintenance()` for both `set` and `setMany`, `has`/`delete`/`deleteMany`/`getMany`/`setMany`/`iterator`/`clear` behave, two stores and two Keyv namespaces over one handle stay apart, `clear()` on one namespace leaves the other's keys, a namespace qeed would refuse, a namespace with the separator and a ttl in the ambiguous band are refused, a value survives a reopen, and a store without a handle or with an empty key is refused.
