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

The store implements the Keyv 6 storage contract: `get`, `getMany`, `set`, `setMany`, `delete`, `deleteMany`, `has`, `clear`, `iterator` and `disconnect`, plus a `capabilities` getter that declares the absolute `expires` timestamp Keyv 6 passes on `set`. Keyv keeps the adapter rather than bridging it, so a write goes straight to Qeed.

The constructor takes `{ db, namespace, ttl }`:

| option | default | what it does |
| --- | --- | --- |
| `db` | none, required | a Qeed handle owned by the caller. The adapter never opens or closes it. |
| `namespace` | `'keyv'` | the Qeed namespace the cache lives in, so a cache and the rest of an application can share one file without sharing keys. |
| `ttl` | none | a default time to live in milliseconds, used when a `set` carries no expiry. |

`createStore(options)` is the same thing as a function, for a codebase that prefers one.

## What is stored, and what is not

A value is stored as the value itself: an object, an array, a string, a number or a Buffer, in Qeed's own encoding. There is no serialization envelope, so a cache written by one process is readable by another, and the values are visible to `qeed get` on the command line.

Keys are strings and are stored as they are: the namespace is Qeed's, not a prefix glued onto the key. An empty key is refused with a `TypeError` rather than stored under a name nothing can look up.

A ttl becomes Qeed's `ttl`, so expiry is enforced by the file rather than by a timer in the process, and a key that expired is gone for every process that opens it.

## The honest limits

- Every `get` is a SQLite read and every `set` is a transaction. That is fast for a cache that fits the page cache and slower than Keyv's in-memory map for a hot loop; pair it with `cacheEntries` if reads dominate.
- There is no `Keyv` serialization or compression layer of its own: use Qeed's `compression: 'auto'` or `encryptionKey` on the handle, which apply to everything in the file rather than to this namespace alone.
- `iterator()` reads the namespace through Qeed's `entries()`, which walks it in key order. It is not a snapshot: a write made during iteration may or may not appear.

## Changes

**0.1.5** - the store keeps the namespace it was constructed with, so Keyv setting `store.namespace` no longer moves two stores into one namespace. An `expires` already in the past deletes the key instead of writing a row that never expires.

**0.1.4** - `setMany` takes the entry objects Keyv 6 sends as well as `[key, value]` pairs, honours each entry's expiry and writes in one transaction. Before, every `setMany` threw inside Keyv and nothing was stored.

## Tests

```bash
npm test
```

The suite runs against the real `keyv` package: the adapter is kept rather than bridged, values round trip, a ttl expires, `has`/`delete`/`deleteMany`/`getMany`/`setMany`/`iterator`/`clear` behave, two namespaces over one handle stay apart, a value survives a reopen, and a store without a handle or with an empty key is refused.
