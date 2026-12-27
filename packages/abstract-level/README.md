# @na3san/qeed-abstract-level

An [`abstract-level`](https://github.com/Level/abstract-level) backend for [Qeed](https://www.npmjs.com/package/@na3san/qeed). It gives anything written against the Level API a file-backed, synchronous home: one SQLite file, no server, and a `getSync` that is genuinely synchronous rather than a promise pretending.

```js
const { QeedLevel } = require('@na3san/qeed-abstract-level');

const db = new QeedLevel('app.sqlite');
await db.open();

await db.put('user:1', '{"id":1}');
await db.get('user:1');
for await (const [key, value] of db.iterator({ gte: 'user:', lt: 'user;' })) {
  // ...
}
```

## What it does

- `get`, `getMany`, `has`, `put`, `del`, `batch`, `clear`, `iterator`, `keys`, `values`, `sublevel`, `open` and `close` come from `abstract-level`; this package implements the storage hooks behind them.
- `getSync` and the other synchronous entry points that `abstract-level` 3.x actually exposes work, because Qeed is synchronous. There is no `hasSync` in 3.x, so there is none here either.
- A `batch` runs in one Qeed transaction, so a batch that throws leaves nothing behind.
- A sublevel is a prefix over the same namespace, so `sublevel('users')` and its parent share one store.
- A key lives under `namespace` (default `level`), so a Level store and application keys can share the file without colliding.

Options: `db` (an open Qeed handle; when given, the level does not close it), `namespace` (default `level`), `pageSize` (default 10,000, how many keys a paging pass reads at a time), plus the usual `abstract-level` options.

## What it does not do, and what to know

- **Keys are strings only.** A Buffer key is refused with a `TypeError` rather than encoded silently: the store holds text keys, and choosing an encoding silently would make two different Buffers collide or a round-trip change the key. Encode a Buffer yourself (`key.toString('hex')`, base64, whatever suits) and the key is a string like any other.
- **Values are strings or Buffers.** The encodings are `utf8` and `buffer`; an object stored with the default encoding is stringified by JavaScript, not by this package. `JSON.stringify` on the way in and `JSON.parse` on the way out is the caller's job, or pass `valueEncoding: 'json'` once a json encoding is registered with `abstract-level`.
- **An iterator is a snapshot of keys taken when it is created**, filtered for the range and reversed in memory. A write that lands while an iterator is open is not in that iteration, which is stricter than Level's snapshot semantics and cheaper than holding a read transaction for the life of a cursor.
- **`clear(options)` honours the range it is given**, and empties the whole namespace only when it is given no range. Other namespaces are untouched either way. Clearing a sublevel clears that sublevel's keys and leaves the parent's alone, because a sublevel clear arrives as a prefix range.
- **Not a distributed store.** One process writes, several may read, and the file is a file: a network filesystem is not a supported home for it.
- **No key ordering tricks.** Order is Qeed's byte order over the encoded keys, which is what the Level contract asks for. Ranges and `seek()` compare the UTF-8 bytes of the keys, not JavaScript's UTF-16 code units, so a key above U+FFFF sorts where the store actually puts it. There is no seekable cursor underneath: an iterator materialises its keys when it is created, and `seek()` moves a position within that snapshot rather than skipping work.

## Changes

**0.1.12** - `pageSize` now applies whether the level opens the handle or is given one. It was set only inside `_open`'s own-handle branch, so passing `db` left it undefined and every paging pass fell back to Qeed's default page size instead of the documented 10,000; the option is read in the constructor as well now.

**0.1.11** - documentation and packaging only, no code change. The peer section now states what the manifest declares, `@na3san/qeed >=1.0.0 <2.0.0`, instead of the old 0.x range, and the development notes drop `--legacy-peer-deps` because a plain install resolves. The package ships its own TypeScript declarations and the MIT licence file.

**0.1.10** - iteration and `clear()` page through the whole namespace instead of stopping at a fixed ceiling, so `clear()` cannot report success with rows still in the file. The page size is the `pageSize` option, 10,000 by default.

**0.1.9** - six fixes found by attacking the published build. The manifest now declares the encoding the store keeps, so a Buffer value is refused with a clear error instead of coming back as the wrong type. Range filters let `gte` and `lte` win over `gt` and `lt`. `clear()` deletes no more than the limit it is given, counting from the end when the range is reversed. `seek()` inside a limited iterator moves over the whole range instead of the first page. `createIfMissing: false` refuses to create the file.

- **0.1.5** — the manifest says `seek: true`, which is what the adapter implements and what `supports.seek` already reported; abstract-level hardcodes that flag, so the manifest was telling a different story from the behaviour. No code change beyond the manifest.
- **0.1.4** — four fixes, all found by attacking 0.1.3. `clear()` ignored the range it was handed and emptied the namespace, which also meant `sublevel('users').clear()` deleted the parent's keys; it now deletes only the keys in the range, and a sublevel clear arrives as a prefix range. Range filters compared UTF-16 code units while the store iterates in UTF-8 byte order, so a key above U+FFFF fell on the wrong side of a bound; both now compare bytes. The manifest declared `snapshots: {}` and `seek: true` with nothing behind either: snapshots are now declared false, and `seek()` is implemented on the key, value and entry iterators, including the reverse case. `batch` is declared, because `_batch` was already implemented and the manifest never said so. Tested against the Qeed 0.32.0 in this repository: 17 tests, green.
- **0.1.3** — tested against Qeed 0.23.0, and the Qeed peer range widened to `>=0.22.0 <1.0.0`. A Buffer key is refused with a `TypeError` and the README says keys are strings only and why, instead of implying a set of encodings the backend does not implement.

- **0.1.1** — `getMany` returns the values for the keys that exist instead of `undefined` for every key, and the README no longer claims a `hasSync` that `abstract-level` 3.x does not have. The link to Qeed points at the published package.

## Peer dependencies

`abstract-level ^3.1.1` and `@na3san/qeed >=1.0.0 <2.0.0`. The floor is `1.0.0`, the first stable Qeed, because that is the API this backend uses, and the range stops before `2.0.0` because Qeed's 1.x promise is what this package relies on.

What that range means, honestly: this package is tested against the Qeed release it shipped with, and it uses only documented API. Any 1.x above the floor is expected to work, and the pairing that was actually tested is named in this README's release line. If a Qeed minor ever changed one of those methods, that would be a break in Qeed's own promise rather than something this range hides.

**This targets `abstract-level` 3.x.** The hooks it implements are the 3.x ones (`_open`, `_get`, `_put`, `_del`, `_batch`, `_clear`, `_iterator`, plus the synchronous `_getSync`). `abstract-level` 2.x has a different hook shape and is not claimed or tested here: on 2.x this package does not apply, and a 2.x backend would be a separate implementation rather than a compatibility shim.

## TypeScript

The package ships its own declarations in `index.d.ts`, so no `@types` package is needed. `QeedLevel` is declared as an `AbstractLevel<string, string, string | Buffer>` with `QeedLevelOptions`, which is what the store keeps: text keys, and string or Buffer values.

## Development

The tests drive the level directly with promises: no server and no `abstract-level` test suite vendored in.

```
npm install
npm test
```

`@na3san/qeed` is a peer dependency and a dev dependency here, so a plain `npm install` resolves it from the registry: no `--legacy-peer-deps` and no local link are needed. To test against a checkout of Qeed instead, link it yourself:

```
npm install
ln -s ../../ node_modules/@na3san/qeed
npm test
```

The suite is separate from the Qeed repository's own `npm test`, which runs only `test/*.test.js` at the repo root.

## Publishing

Qeed and this package publish independently.

- **Qeed** publishes from the repository root. Its `files` list is `src`, `bin`, `types`, `README.md`, `CHANGELOG.md` and `LICENSE`, and the root declares no workspaces, so `packages/` is not in its tarball and a root publish ships Qeed only.
- **This package** publishes from `packages/abstract-level`. Nothing at the root refers to it, so neither release drags the other in.
