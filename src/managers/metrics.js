'use strict';

class Metrics {
  constructor() {
    this.startedAt = Date.now();
    this.counters = new Map();
    this.timings = new Map();
  }

  increment(name, by = 1) {
    this.counters.set(name, (this.counters.get(name) || 0) + by);
    return this;
  }

  observe(name, durationMs) {
    if (!Number.isFinite(durationMs)) return this;
    const current = this.timings.get(name) || { count: 0, totalMs: 0, minMs: Infinity, maxMs: 0 };
    current.count += 1;
    current.totalMs += durationMs;
    current.minMs = Math.min(current.minMs, durationMs);
    current.maxMs = Math.max(current.maxMs, durationMs);
    this.timings.set(name, current);
    return this;
  }

  time(name) {
    const started = process.hrtime.bigint();
    return () => this.observe(name, Number(process.hrtime.bigint() - started) / 1e6);
  }

  get(name) {
    return this.counters.get(name) || 0;
  }

  snapshot() {
    const counters = {};
    for (const [name, value] of this.counters) counters[name] = value;
    const timings = {};
    for (const [name, value] of this.timings) {
      timings[name] = {
        count: value.count,
        totalMs: Number(value.totalMs.toFixed(3)),
        avgMs: Number((value.totalMs / value.count).toFixed(3)),
        minMs: Number(value.minMs.toFixed(3)),
        maxMs: Number(value.maxMs.toFixed(3))
      };
    }
    return { startedAt: this.startedAt, uptimeMs: Date.now() - this.startedAt, counters, timings };
  }

  reset() {
    this.startedAt = Date.now();
    this.counters.clear();
    this.timings.clear();
    return this;
  }
}

module.exports = { Metrics };
