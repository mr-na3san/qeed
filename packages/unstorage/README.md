# @na3san/qeed-unstorage

An [unstorage](https://github.com/unjs/unstorage) driver backed by [Qeed](https://github.com/mr-na3san/qeed), so a key-value store in one SQLite file is one `createStorage` away.

```bash
npm install @na3san/qeed-unstorage unstorage @na3san/qeed
```

npm's `latest` tag for `unstorage` is `2.0.0-beta.0`. The driver imports nothing from `unstorage`, so it runs on both 1.x and 2.x, and the peer range accepts both: that install line produces a working package whichever of the two it resolves.

```js
import { createStorage } from 'unstorage';
import Qeed from '@na3san/qeed';
import qeedDriver from '@na3san/qeed-unstorage';

const db = new Qeed('app.sqlite');
const storage = createStorage({ driver: qeedDriver({ db }) });

await storage.setItem('user:1', { name: 'Ada' });
await storage.getItem('user:1');
```

## What it is

The driver implements the unstorage driver contract: `hasItem`, `getItem`, `getItemRaw`, `setItem`, `setItemRaw`, `removeItem`, `getKeys`, `getMeta`, `clear` and `dispose`, plus `getInstance()` returning the handle. It is a plain driver factory, the shape `defineDriver` returns, so unstorage accepts it anywhere a built-in driver goes, including inside `mount()`, on both 1.x and 2.x.

The options are:

| option | default | what it does |
| --- | --- | --- |
| `db` | none, required | a Qeed handle owned by the caller. The driver never opens or closes it. |
| `namespace` | `'unstorage'` | the Qeed namespace the storage lives in, so two mounts can share one file and stay apart. |
| `ttl` | none | a time to live in seconds, applied to every write, the unit unstorage uses. |

## What is stored, and what is not

An item is stored as the value itself: an object, an array, a string, a number or a Buffer, in Qeed's own encoding. `getItem` returns what `setItem` was given, without a serialization step of the driver's own, and `getMeta` reports the remaining ttl of a key that has one.

A ttl is enforced by the file rather than by a timer in the process, so a key that expired is gone for every process that opens it, and `qeed get` on the command line shows the same values the driver returns.

## The honest limits

- Every read is a SQLite read and every write is a transaction. That is fast for a cache that fits the page cache and slower than an in-memory map in a hot loop; `cacheEntries` on the handle is the knob for reads that dominate.
- `getKeys()` returns the keys of the namespace in key order, read in one query. It is not a snapshot: a write made during iteration may or may not appear.
- The driver does not implement unstorage's watch support, so `storage.watch()` reports changes through unstorage's own polling rather than from the file.

## Changes

**0.1.8** - the driver no longer imports `defineDriver` from `unstorage`. unstorage 2 dropped that export, so on 2.0.0-beta.0, which is what npm's `latest` tag installs, the import failed at load time with `does not provide an export named 'defineDriver'`. The factory is now a plain function, which both versions accept, and the peer range is `^1.0.0 || >=2.0.0-beta.0`. The suite runs against unstorage 1.17.6 and 2.0.0-beta.0.

**0.1.7** - packaging only, no code change. The package ships its own TypeScript declarations and the MIT licence file, and the manifest points at the declarations through `types` and the `exports` map.

**0.1.6** - the ttl is read and reported in seconds, the unit unstorage uses in every driver and in its own types. A `ttl: 3600` now means an hour instead of 3.6 seconds, `getMeta` answers seconds, and the per-call ttl reaches the write.

## TypeScript

The package ships its own declarations in `index.d.ts`, so no `@types` package is needed. The default export is typed as a driver factory over `QeedUnstorageOptions`, with the handle as its instance type.

## Tests

```bash
npm test
```

The suite runs against the real `unstorage` package: the driver is accepted, items round trip, `hasItem`/`removeItem`/`getKeys` behave, a base prefix narrows what the storage sees, `clear` empties the namespace, `getMeta` reports a ttl, a value survives a reopen, two namespaces over one handle stay apart, and a driver without a handle is refused.
