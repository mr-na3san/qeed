# @na3san/qeed-express-session

An `express-session` store backed by [Qeed](https://www.npmjs.com/package/@na3san/qeed). Sessions live in the same SQLite file as the rest of the application's data, expire through the store's own TTL rather than a sweeper the application runs, and survive a restart because they are rows, not memory.

```js
const session = require('express-session');
const Qeed = require('@na3san/qeed');
const { QeedSessionStore } = require('@na3san/qeed-express-session');

const db = new Qeed('app.sqlite');

app.use(session({
  store: new QeedSessionStore({ db, ttlMs: 24 * 60 * 60 * 1000 }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false
}));
```

## Changes

**0.1.10** - documentation and packaging only, no code change. The peer section now states what the manifest declares, `@na3san/qeed >=1.0.0 <2.0.0`, instead of the old 0.x range. The package ships its own TypeScript declarations and the MIT licence file.

**0.1.9** - `all()` and `clear()` page through the namespace instead of stopping at a fixed ceiling. The page size is the `pageSize` option, 10,000 by default.

**0.1.8** - a real express-session `Session` is stored again. The store copies the session into a plain object and keeps the cookie expiry, instead of handing the store a class instance it refuses.

- **0.1.4** — two limits written down rather than changed, both found by attacking 0.1.3. `length()` and `all()` count and return everything in the store's namespace, not only keys carrying the session prefix, so pointing the store at a namespace also used for something else makes both numbers larger than the session count; and `clear()` reads at most 1,000,000 keys before it stops, so a store holding more sessions than that keeps the rest. Neither is a code change: the namespace is the store's own by contract, and a loop that pages would delete a session written during the clear. No code change.
- **0.1.3** — the Qeed peer range is `>=0.22.0 <1.0.0`, so a Qeed release no longer breaks installation of this package. Tested against Qeed 0.23.0. No code change.
- **0.1.1** — the link to Qeed points at the published package rather than a path that does not exist once the package is installed from npm. No code change.

## What it does

| Method | Behaviour |
| --- | --- |
| `get(sid, callback)` | The session, or `null` when it is not there or has expired. |
| `set(sid, session, callback)` | Writes the session with a TTL taken from `session.cookie.expires`, or from `ttlMs` when the cookie has no expiry. An already expired cookie deletes the row and stores nothing. |
| `touch(sid, session, callback)` | Extends the TTL from the cookie without rewriting the session. A session that is no longer there is left alone, which is what `express-session` expects. |
| `destroy(sid, callback)` | Deletes the session. Deleting one that is not there succeeds. |
| `length(callback)` | How many keys the store's namespace holds, which is the session count when nothing else writes there. |
| `clear(callback)` | Deletes every session in this store's namespace, and nothing else in the file. |
| `all(callback)` | Every key in the store's namespace, for debugging, up to 1,000,000. |

Options: `db` (required, an open Qeed handle), `namespace` (default `sessions`), `prefix` (default `sess:`), `ttlMs` (default 24 hours, minimum 1000).

## What it does not do, and what to know

- **Single process by default, and a second process sees stale sessions unless the option is set.** The handle passed in has its own read cache, and with the default `cacheConsistency: 'process'` a session this process has already read is served from that cache, so another process's write is invisible to it until it re-reads from the file. A multi-process deployment must open the handle with `cacheConsistency: 'file'`:

  ```js
  const db = new Qeed('app.sqlite', { cacheConsistency: 'file' });
  ```

  Without it, two processes can both hold a session, one logs out, and the other keeps serving it. This package does not set the option: the handle belongs to the caller and other code shares it. Either way it is a file rather than a server: a container with an ephemeral disk loses sessions when it is replaced, and a network filesystem is not a supported home for the file.
- **One namespace, and the store treats it as its own.** Every session lives under `namespace`, keyed `prefix + sid`, and `length()`/`all()`/`clear()` work on the namespace rather than on the prefix: a store pointed at a namespace also used for something else counts those keys, returns them, and takes them with it on a clear. Give it a namespace of its own. `clear()` reads at most 1,000,000 keys in one pass, so a store holding more sessions than that keeps the rest until the next clear. Point it at its own namespace.
- **A failed write is reported, not swallowed.** If the store cannot write, `set` calls back with the error and `express-session` decides what to do; the session is not stored. A failed `get` calls back with the error rather than answering "no session", so a database problem does not look like a logout.
- **Sessions are stored as encoded values, not JSON strings that can be read directly.** Qeed encodes them; read them back through the store or through `db.get(key, { namespace })`.
- **No session id regeneration, no cookie handling, no signing.** That is `express-session`'s job; this package is only the store.
- **TTL, not a sweep.** Expiry is enforced by Qeed's own sweep, so an expired session stops being returned even before its row is removed.

## Peer dependencies

`express-session >= 1.17` and `@na3san/qeed >=1.0.0 <2.0.0`. The floor is `1.0.0`, the first stable Qeed, because that is the API this store uses (`expiring`, `count`, `touch` with a namespace, `entries`), and the range stops before `2.0.0` because Qeed's 1.x promise is what this package relies on.

What that range means, honestly: this package is tested against the Qeed release it shipped with, and it uses only documented API. Any 1.x above the floor is expected to work, and the pairing that was actually tested is named in this README's release line. If a Qeed minor ever changed one of those methods, that would be a break in Qeed's own promise rather than something this range hides.

## TypeScript

The package ships its own declarations in `index.d.ts`, so no `@types` package of its own is needed. `QeedSessionStore` extends the `Store` type from `express-session`, which means TypeScript users need `@types/express-session` installed: it is what types `express-session` itself, so a TypeScript project using the middleware already has it. With it, the store drops into `session({ store })` with no cast.

## Tests

```
npm install
npm test
```

The tests drive the store's methods directly with callbacks: no server, no listening port, and no `express` app. They use `express-session` only to assert that the class is a real `Store`. The suite is deliberately separate from the Qeed repository's own `npm test`, which runs only `test/*.test.js` at the repo root.

## Publishing

This package and Qeed publish independently, and neither release can drag the other in.

- **Qeed** is published from the repository root. Its `files` list is `src`, `bin`, `types`, `README.md`, `CHANGELOG.md` and `LICENSE`, so `packages/` is not in its tarball, and the root `package.json` declares no workspaces. `npm publish` at the root therefore publishes Qeed and only Qeed.
- **This package** is published from its own directory, with `npm publish` run inside `packages/express-session`. Nothing at the root refers to it, so a Qeed release does not touch it and its release does not touch Qeed.
- Version them separately: a change here needs a bump here, and a Qeed release that keeps the same store API needs nothing here.
