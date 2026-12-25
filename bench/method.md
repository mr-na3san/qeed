# How to measure Qeed

A benchmark is only useful if someone else can run it. This is the method behind `bench/bench.js` and `bench/report.mjs`, written so a reader can reproduce a number, disagree with it, or replace it with one from their own machine.

## What is measured

Each scenario is a tight loop over one database file in a temporary directory, timed with `process.hrtime.bigint()` around the loop only. The value is a fixed object of about 200 bytes with a nested profile, an array and a string; the keys are `user:<n>`. A scenario reports the operation count, the milliseconds and the derived ops/s, and nothing is extrapolated.

The scenarios are: `set` one by one, `set` inside one transaction, `bulkLoad`, `get` on sequential keys, `get` on scattered uncached keys, `has`, a query with a filter and a limit, a count with two filters, a sort with a projection, a prefix count, a full key scan, and an export to NDJSON.

## What is not measured

- No concurrency. One process, one thread, one connection.
- No mixed read and write workload. Each scenario runs alone on a warm file.
- No disk latency model. The temporary directory may be a tmpfs, an SSD or a network mount, and the report says which machine, not which disk.
- No comparison against another store. A fair comparison needs the other store's own benchmark, on the same machine, with the same value shape, and that is a different piece of work.
- No percentile latencies. The script reports throughput of a loop, not a distribution of individual operation times.

## The protocol

1. Use a machine you are willing to describe. The report records the CPU model, core count, memory, platform, kernel and Node version for exactly this reason.
2. Close everything else. A shared CI runner, a laptop on battery saver and a machine running a build all produce numbers that are true and useless.
3. Run at least five repeats: `node bench/report.mjs --preset mixed --repeats 5`.
4. Report the median. The script writes the median, the minimum and the maximum per scenario; the median is the number to quote, and the spread is the honest caveat.
5. Say which preset, how many keys and how many repeats. `--preset smoke` at 1,000 keys and `--preset scan` at 200,000 are different questions.
6. Never compare across machines, SQLite builds or load. If you need a comparison, run both on one machine, one after the other, with the same protocol.

## Reading the output

`bench/report.mjs` prints a table and writes a JSON file with this shape:

```json
{
  "preset": "mixed",
  "repeats": 5,
  "generatedAt": "2026-01-01T00:00:00.000Z",
  "machine": { "platform": "linux", "release": "...", "arch": "x64", "cpu": "...", "cores": 8, "memoryBytes": 0, "node": "v22.24.0" },
  "scenarios": [{ "name": "set (one by one)", "runs": 5, "medianOpsPerSecond": 0, "minOpsPerSecond": 0, "maxOpsPerSecond": 0 }]
}
```

A scenario whose `runs` is lower than `repeats` means one run did not produce that scenario, which is a bug in the harness worth reporting rather than a number to keep.

## Why this method exists at all

The first version of this benchmark reported throughput from a duration it had already rounded to one decimal place, so any scenario that finished in under a tenth of a millisecond divided by a number that had become zero and printed an inflated ops/s. The README published those numbers. Nobody was lying; the measurement was simply wrong, and it was wrong in the direction that flatters the project, which is the direction a benchmark is least likely to be questioned on. The fix is in this script and in `bench/bench.js`: each scenario times its own call and the rate uses the unrounded duration. That incident is the argument for the policy below, not a footnote to it.

## Why there are no numbers in this repository

A published table invites a comparison between two machines that were never measured the same way. The method and the script are what travel; the numbers belong to whoever runs them.
