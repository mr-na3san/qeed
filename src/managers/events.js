'use strict';

const { ValidationError } = require('../core/errors');

const MAX_PATTERN_LENGTH = 1024;

function matchGlob(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p;
      p += 1;
      mark = t;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
}

class Events {
  constructor() {
    this.listeners = new Map();
    this.watchers = new Set();
    this.taps = new Set();
    this.emitting = new Set();
    this.counts = new Map();
  }

  on(event, listener) {
    if (typeof event !== 'string' || event.length === 0) throw new ValidationError('Event name must be a non-empty string');
    if (typeof listener !== 'function') throw new ValidationError('Listener must be a function');
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push({ listener, once: false });
    return this;
  }

  once(event, listener) {
    if (typeof event !== 'string' || event.length === 0) throw new ValidationError('Event name must be a non-empty string');
    if (typeof listener !== 'function') throw new ValidationError('Listener must be a function');
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push({ listener, once: true });
    return this;
  }

  off(event, listener) {
    const entries = this.listeners.get(event);
    if (!entries) return this;
    if (listener === undefined) {
      this.listeners.delete(event);
      return this;
    }
    const kept = entries.filter((entry) => entry.listener !== listener);
    if (kept.length === 0) this.listeners.delete(event);
    else this.listeners.set(event, kept);
    return this;
  }

  tap(listener) {
    if (typeof listener !== 'function') throw new ValidationError('tap needs a function');
    this.taps.add(listener);
    return () => this.taps.delete(listener);
  }

  emit(event, payload) {
    this.counts.set(event, (this.counts.get(event) || 0) + 1);
    for (const tap of this.taps) {
      try {
        tap(event, payload);
      } catch (error) {
        this.reportListenerError(error, event);
      }
    }
    const entries = this.listeners.get(event);
    if (entries && entries.length > 0) {
      const snapshot = entries.slice();
      for (const entry of snapshot) {
        if (entry.once) this.off(event, entry.listener);
        try {
          entry.listener(payload);
        } catch (error) {
          this.reportListenerError(error, event);
        }
      }
    }
    if (this.watchers.size > 0 && (event === 'set' || event === 'delete')) {
      for (const watcher of Array.from(this.watchers)) {
        if (!matchGlob(watcher.pattern, payload.key)) continue;
        if (watcher.namespace && watcher.namespace !== payload.namespace) continue;
        try {
          watcher.listener(payload);
        } catch (error) {
          this.reportListenerError(error, event);
        }
      }
    }
    return true;
  }

  reportListenerError(error, event) {
    if (event === 'error' || this.emitting.has('error')) return;
    const handlers = this.listeners.get('error');
    if (!handlers || handlers.length === 0) return;
    this.emitting.add('error');
    try {
      for (const entry of handlers.slice()) {
        try {
          entry.listener(error);
        } catch {

        }
      }
    } finally {
      this.emitting.delete('error');
    }
  }

  watch(pattern, listener, options = {}) {
    if (typeof pattern !== 'string' || pattern.length === 0) throw new ValidationError('Watch pattern must be a non-empty string');
    if (pattern.length > MAX_PATTERN_LENGTH) {
      throw new ValidationError(`Watch pattern exceeds the maximum length of ${MAX_PATTERN_LENGTH} characters`);
    }
    if (typeof listener !== 'function') throw new ValidationError('Watch listener must be a function');
    const watcher = { pattern, listener, namespace: options.namespace || null };
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  summary() {
    const events = {};
    let total = 0;
    for (const [name, entries] of this.listeners) {
      if (entries.length === 0) continue;
      events[name] = entries.length;
      total += entries.length;
    }
    return { events, total, watchers: this.watchers.size, taps: this.taps.size };
  }

  countsByEvent() {
    return Object.fromEntries(this.counts);
  }

  removeAll() {
    this.listeners.clear();
    this.watchers.clear();
  }
}

module.exports = { Events, matchGlob };
