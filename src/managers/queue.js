'use strict';

const crypto = require('node:crypto');
const { QueueError, ValidationError } = require('../core/errors');

const FIELD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MAX_BATCH = 500;

function validateName(name, what) {
  if (typeof name !== 'string' || !FIELD_PATTERN.test(name)) {
    throw new ValidationError(`${what} must be 1-64 characters of letters, digits, dot, colon, underscore or hyphen`);
  }
  return name;
}

function parseCronField(text, min, max, name) {
  const values = new Set();
  for (const part of text.split(',')) {
    const stepMatch = /^(\*|\d+(?:-\d+)?)\/(\d+)$/.exec(part);
    const rangeMatch = /^(\d+)-(\d+)$/.exec(part);
    const singleMatch = /^(\d+)$/.exec(part);
    if (part === '*') {
      for (let value = min; value <= max; value += 1) values.add(value);
      continue;
    }
    if (stepMatch) {
      const step = Number(stepMatch[2]);
      if (!Number.isInteger(step) || step < 1) throw new QueueError(`Cron ${name} step must be a positive integer`);
      let from = min;
      let to = max;
      if (stepMatch[1] !== '*') {
        const bounds = stepMatch[1].split('-').map(Number);
        from = bounds[0];
        to = bounds.length > 1 ? bounds[1] : max;
      }
      for (let value = from; value <= to; value += step) values.add(value);
      continue;
    }
    if (rangeMatch) {
      const from = Number(rangeMatch[1]);
      const to = Number(rangeMatch[2]);
      if (from > to) throw new QueueError(`Cron ${name} range ${part} is backwards`);
      for (let value = from; value <= to; value += 1) values.add(value);
      continue;
    }
    if (singleMatch) {
      values.add(Number(singleMatch[1]));
      continue;
    }
    throw new QueueError(`Cron ${name} field "${part}" is not understood`);
  }
  for (const value of values) {
    if (value < min || value > max) throw new QueueError(`Cron ${name} value ${value} is outside ${min}-${max}`);
  }
  return values;
}

function parseCron(expression) {
  if (typeof expression !== 'string') throw new QueueError('Cron expression must be a string');
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new QueueError('Cron expression needs five fields: minute hour day month weekday');
  return {
    minutes: parseCronField(parts[0], 0, 59, 'minute'),
    hours: parseCronField(parts[1], 0, 23, 'hour'),
    days: parseCronField(parts[2], 1, 31, 'day'),
    months: parseCronField(parts[3], 1, 12, 'month'),
    weekdays: parseCronField(parts[4], 0, 6, 'weekday')
  };
}

function nextCronTime(parsed, from) {
  const start = new Date(from);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const limit = 366 * 24 * 60 * 5;
  for (let step = 0; step < limit; step += 1) {
    const candidate = new Date(start.getTime() + step * 60_000);
    if (!parsed.months.has(candidate.getMonth() + 1)) continue;
    if (!parsed.days.has(candidate.getDate())) continue;
    if (!parsed.weekdays.has(candidate.getDay())) continue;
    if (!parsed.hours.has(candidate.getHours())) continue;
    if (!parsed.minutes.has(candidate.getMinutes())) continue;
    return candidate.getTime();
  }
  throw new QueueError('Cron expression never matches within five years');
}

function backoffDelay(attempts, policy) {
  const base = policy.delay;
  let delay = policy.type === 'fixed' ? base : base * policy.factor ** Math.max(0, attempts - 1);
  delay = Math.min(delay, policy.maxDelay);
  if (policy.jitter > 0) {
    const spread = delay * policy.jitter;
    delay += (Math.random() * 2 - 1) * spread;
  }
  return Math.max(0, Math.round(delay));
}

class Queue {
  constructor(store, name, options = {}) {
    this.store = store;
    this.name = validateName(name, 'Queue name');
    this.namespace = validateName(options.namespace === undefined ? store.namespace : options.namespace, 'Queue namespace');
    this.prefix = `queue:${this.name}:`;
    this.jobPrefix = `${this.prefix}job:`;
    this.cronPrefix = `${this.prefix}cron:`;
    this.lease = options.lease === undefined ? 60_000 : options.lease;
    if (!Number.isInteger(this.lease) || this.lease < 100) throw new ValidationError('lease must be an integer of at least 100 milliseconds');
    this.policy = {
      type: options.backoff === 'fixed' ? 'fixed' : 'exponential',
      delay: options.delay === undefined ? 1000 : options.delay,
      factor: options.factor === undefined ? 2 : options.factor,
      maxDelay: options.maxDelay === undefined ? 60_000 : options.maxDelay,
      jitter: options.jitter === undefined ? 0.2 : options.jitter
    };
  }

  #key(id) {
    return `${this.jobPrefix}${id}`;
  }

  #nextId() {
    return this.store.inc(`${this.prefix}seq`, 1, { namespace: this.namespace });
  }

  #all(prefix) {
    const page = 10_000;
    const rows = [];
    for (let offset = 0; ; offset += page) {
      const chunk = this.store._rawEntries({ namespace: this.namespace, prefix, limit: page, offset });
      rows.push(...chunk);
      if (chunk.length < page) break;
    }
    return rows;
  }

  add(payload, options = {}) {
    const now = Date.now();

    const id = options.id === undefined
      ? `${String(this.#nextId()).padStart(12, '0')}-${crypto.randomBytes(4).toString('hex')}`
      : validateName(String(options.id), 'Job id');
    const priority = options.priority === undefined ? 0 : options.priority;
    if (typeof priority !== 'number' || !Number.isFinite(priority)) throw new ValidationError('priority must be a finite number');
    const maxAttempts = options.maxAttempts === undefined ? 5 : options.maxAttempts;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new ValidationError('maxAttempts must be a positive integer');
    const delay = options.delay === undefined ? 0 : options.delay;
    if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) throw new ValidationError('delay must be a non-negative number');
    const runAt = now + delay;
    const job = {
      id,
      name: this.name,
      payload,
      priority,
      attempts: 0,
      maxAttempts,
      state: 'pending',
      runAt,
      leaseUntil: null,
      worker: null,
      lastError: null,
      createdAt: now,
      updatedAt: now
    };
    this.store.set(this.#key(id), job, { namespace: this.namespace, ttl: options.ttl });
    return { id, runAt, priority };
  }

  claim(options = {}) {
    const worker = options.worker === undefined ? `${process.pid}` : String(options.worker).slice(0, 64);
    const now = Date.now();
    return this.store.transaction(() => {
      const rows = this.store.query({ namespace: this.namespace })
        .prefix(this.jobPrefix)
        .sort('priority', 'desc')
        .sort('runAt', 'asc')
        .limit(MAX_BATCH)
        .get();
      for (const row of rows) {
        const job = row.value;
        if (job === null || typeof job !== 'object') continue;
        const due = job.state === 'pending' && job.runAt <= now;
        const abandoned = job.state === 'active' && typeof job.leaseUntil === 'number' && job.leaseUntil <= now;
        if (!due && !abandoned) continue;
        const claimed = {
          ...job,
          state: 'active',
          attempts: job.attempts + (abandoned ? 0 : 1),
          leaseUntil: now + this.lease,
          worker,
          updatedAt: now
        };
        this.store.set(row.key, claimed, { namespace: this.namespace });
        return claimed;
      }
      return null;
    });
  }

  complete(id) {
    const key = this.#key(validateName(String(id), 'Job id'));
    return this.store.delete(key, { namespace: this.namespace });
  }

  fail(id, error) {
    const key = this.#key(validateName(String(id), 'Job id'));
    const job = this.store.get(key, { namespace: this.namespace });
    if (!job) throw new QueueError(`No job with id "${id}"`);
    const now = Date.now();
    const message = error instanceof Error ? error.message : String(error === undefined ? 'failed' : error);
    if (job.attempts >= job.maxAttempts) {
      const failed = { ...job, state: 'failed', lastError: message.slice(0, 2000), leaseUntil: null, updatedAt: now };
      this.store.set(key, failed, { namespace: this.namespace });
      return { state: 'failed', attempts: failed.attempts, runAt: null };
    }
    const runAt = now + backoffDelay(job.attempts, this.policy);
    const retried = { ...job, state: 'pending', runAt, lastError: message.slice(0, 2000), leaseUntil: null, updatedAt: now };
    this.store.set(key, retried, { namespace: this.namespace });
    return { state: 'pending', attempts: retried.attempts, runAt };
  }

  release(id, options = {}) {
    const key = this.#key(validateName(String(id), 'Job id'));
    const job = this.store.get(key, { namespace: this.namespace });
    if (!job) return false;
    const now = Date.now();
    const attempts = options.refund === true ? Math.max(0, job.attempts - 1) : job.attempts;
    this.store.set(key, { ...job, attempts, state: 'pending', runAt: now, leaseUntil: null, updatedAt: now }, { namespace: this.namespace });
    return true;
  }

  process(handler, options = {}) {
    if (typeof handler !== 'function') throw new ValidationError('process needs a handler function');
    const max = options.max === undefined ? Infinity : options.max;
    const counts = { done: 0, failed: 0, retried: 0 };

    const attempted = new Set();
    let processed = 0;
    while (processed < max) {
      const job = this.claim(options);
      if (job === null) break;
      if (attempted.has(job.id)) {
        this.release(job.id, { refund: true });
        break;
      }
      attempted.add(job.id);
      processed += 1;
      try {
        handler(job);
        this.complete(job.id);
        counts.done += 1;
      } catch (error) {
        const state = this.fail(job.id, error);
        if (state.state === 'failed') counts.failed += 1;
        else counts.retried += 1;
      }
    }
    return counts;
  }

  stats() {
    const now = Date.now();
    const counts = { pending: 0, active: 0, failed: 0, due: 0, cron: 0 };
    for (const [key, job] of this.#all(this.jobPrefix)) {
      if (job === null || typeof job !== 'object') continue;
      if (job.state === 'pending') {
        counts.pending += 1;
        if (job.runAt <= now) counts.due += 1;
      } else if (job.state === 'active') {
        counts.active += 1;
      } else if (job.state === 'failed') {
        counts.failed += 1;
      }
    }
    counts.cron = this.#all(this.cronPrefix).length;
    return counts;
  }

  list(options = {}) {
    const limit = options.limit === undefined ? 100 : options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new ValidationError('limit must be an integer between 1 and 10000');
    const builder = this.store.query({ namespace: this.namespace }).prefix(this.jobPrefix).limit(limit);
    if (options.state !== undefined) {
      const states = ['pending', 'active', 'done', 'failed', 'dead'];
      if (typeof options.state !== 'string' || !states.includes(options.state)) {
        throw new ValidationError(`queue.list state must be one of ${states.join(', ')}`);
      }
      builder.where('state', options.state);
    }
    return builder.get().map((row) => row.value);
  }

  remove(id) {
    return this.store.delete(this.#key(validateName(String(id), 'Job id')), { namespace: this.namespace });
  }

  retryFailed(options = {}) {
    const limit = options.limit === undefined ? 100 : options.limit;
    let reset = 0;
    for (const job of this.list({ state: 'failed', limit })) {
      this.store.set(this.#key(job.id), { ...job, state: 'pending', attempts: 0, runAt: Date.now(), lastError: null, updatedAt: Date.now() }, { namespace: this.namespace });
      reset += 1;
    }
    return reset;
  }

  cron(expression, payload, options = {}) {
    const parsed = parseCron(expression);
    const id = options.id === undefined ? `cron-${crypto.randomBytes(6).toString('hex')}` : validateName(String(options.id), 'Schedule id');
    const nextRunAt = nextCronTime(parsed, Date.now());
    this.store.set(`${this.cronPrefix}${id}`, {
      id,
      expression,
      payload,
      priority: options.priority === undefined ? 0 : options.priority,
      nextRunAt,
      createdAt: Date.now()
    }, { namespace: this.namespace });
    return { id, nextRunAt };
  }

  tick(now = Date.now()) {
    let created = 0;
    for (const [key, schedule] of this.#all(this.cronPrefix)) {
      if (schedule === null || typeof schedule !== 'object') continue;
      if (schedule.nextRunAt > now) continue;
      this.add(schedule.payload, { priority: schedule.priority });
      const parsed = parseCron(schedule.expression);
      this.store.set(key, { ...schedule, nextRunAt: nextCronTime(parsed, Math.max(schedule.nextRunAt, now)) }, { namespace: this.namespace });
      created += 1;
    }
    return created;
  }

  schedules() {
    return this.#all(this.cronPrefix).map((entry) => entry[1]);
  }

  unschedule(id) {
    return this.store.delete(`${this.cronPrefix}${validateName(String(id), 'Schedule id')}`, { namespace: this.namespace });
  }
}

module.exports = { Queue, parseCron, nextCronTime, backoffDelay };
