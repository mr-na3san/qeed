'use strict';

const { ValidationError } = require('../core/errors');

const DEFAULT_BUCKETS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];

class Metrics {
  constructor() {
    this.startedAt = Date.now();
    this.counters = new Map();
    this.timings = new Map();
    this.histogramData = new Map();
  }

  histogram(name, buckets = DEFAULT_BUCKETS) {
    if (typeof name !== 'string' || name.trim() === '') throw new ValidationError('histogram needs a name');
    if (!Array.isArray(buckets) || buckets.length === 0) throw new ValidationError('histogram buckets must be a non-empty array');
    const bounds = [...buckets].map(Number);
    for (const bound of bounds) {
      if (!Number.isFinite(bound)) throw new ValidationError('histogram buckets must be numbers');
    }
    bounds.sort((a, b) => a - b);
    if (!this.histogramData.has(name)) {
      this.histogramData.set(name, { buckets: bounds, counts: bounds.map(() => 0), sum: 0, count: 0 });
    }
    const record = this.histogramData.get(name);
    return {
      observe: (value) => {
        if (!Number.isFinite(value)) return record;
        record.sum += value;
        record.count += 1;
        for (let index = 0; index < record.buckets.length; index += 1) {
          if (value <= record.buckets[index]) record.counts[index] += 1;
        }
        return record;
      },
      snapshot: () => Metrics.snapshotHistogram(record)
    };
  }

  static snapshotHistogram(record) {
    return {
      buckets: record.buckets.map((bound, index) => ({ le: bound, count: record.counts[index] })),
      sum: Number(record.sum.toFixed(3)),
      count: record.count
    };
  }

  histograms() {
    const out = {};
    for (const [name, record] of this.histogramData) out[name] = Metrics.snapshotHistogram(record);
    return out;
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
    return { startedAt: this.startedAt, uptimeMs: Date.now() - this.startedAt, counters, timings, histograms: this.histograms() };
  }

  reset() {
    this.startedAt = Date.now();
    this.counters.clear();
    this.timings.clear();
    this.histogramData.clear();
    return this;
  }
}

const PROMETHEUS_NAME = /[^a-zA-Z0-9_:]/g;

const sanitizeName = (name) => String(name).replace(PROMETHEUS_NAME, '_');
const escapeLabel = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

function formatPrometheus(samples, options = {}) {
  const prefix = options.prefix === undefined ? 'qeed' : String(options.prefix);
  const groups = new Map();
  for (const sample of samples) {
    const full = (value) => sanitizeName(prefix === '' ? value : `${prefix}_${value}`);
    const family = full(sample.family === undefined ? sample.name : sample.family);
    const name = full(sample.name);
    if (!groups.has(family)) groups.set(family, { help: sample.help, type: sample.type, rows: [] });
    const group = groups.get(family);
    const labels = sample.labels && Object.keys(sample.labels).length > 0
      ? Object.entries(sample.labels).map(([key, value]) => `${sanitizeName(key)}="${escapeLabel(value)}"`).join(',')
      : null;
    group.rows.push(`${name}${labels === null ? '' : `{${labels}}`} ${sample.value}`);
  }
  const lines = [];
  for (const [name, group] of groups) {
    if (group.help) lines.push(`# HELP ${name} ${group.help}`);
    lines.push(`# TYPE ${name} ${group.type}`);
    for (const row of group.rows) lines.push(row);
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { Metrics, formatPrometheus };
