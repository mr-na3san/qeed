# Changelog

## 0.1.1

- **Minimum Node.js is now 22.** Node 18 and Node 20 are end of life, so `engines.node` is `>=22`.
- **The driver moved to `better-sqlite3` 13.x** (`^13.2.0`, was `^11.10.0`). That brings SQLite 3.54.1 and the N-API build, where one prebuilt binary works across Node versions.
- The public API is unchanged: no signature, option, event or error code changed, and existing database files open as they did.
- Benchmark figures in the README were re-measured on the new driver.
- CI runs the suite on Node 22 and 24.

## 0.1.0

Initial release.
