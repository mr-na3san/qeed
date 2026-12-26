'use strict';

const { Store } = require('express-session');

const DEFAULT_PREFIX = 'sess:';

function createStore(options = {}) {
  return new QeedSessionStore(options);
}

function cookieData(cookie) {
  if (cookie === null || typeof cookie !== 'object') return cookie;
  const data = cookie.data !== null && typeof cookie.data === 'object' ? { ...cookie.data } : { ...cookie };
  const expires = cookie.expires;
  if (expires instanceof Date) data.expires = expires.toISOString();
  else if (expires !== undefined && expires !== null) data.expires = expires;
  delete data._expires;
  return data;
}

function toStorable(session) {
  if (session === null || typeof session !== 'object') throw new TypeError('A session must be an object');
  const copy = {};
  for (const key of Object.keys(session)) {
    copy[key] = key === 'cookie' ? cookieData(session.cookie) : session[key];
  }
  return JSON.parse(JSON.stringify(copy));
}

class QeedSessionStore extends Store {
  constructor(options = {}) {
    super();
    const db = options.db;
    if (db === null || typeof db !== 'object' || typeof db.get !== 'function' || typeof db.set !== 'function') {
      throw new TypeError('QeedSessionStore needs a Qeed handle as options.db');
    }
    this.db = db;
    this.namespace = options.namespace === undefined ? 'sessions' : String(options.namespace);
    this.prefix = options.prefix === undefined ? DEFAULT_PREFIX : String(options.prefix);
    this.ttlMs = options.ttlMs === undefined ? 24 * 60 * 60 * 1000 : Number(options.ttlMs);
    this.pageSize = Number.isInteger(options.pageSize) && options.pageSize > 0 ? options.pageSize : 10_000;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 1000) {
      throw new TypeError('ttlMs must be a whole number of milliseconds, at least 1000');
    }
  }

  #key(sid) {
    if (typeof sid !== 'string' || sid.length === 0) throw new TypeError('A session id must be a non-empty string');
    return `${this.prefix}${sid}`;
  }

  #expiryOf(session) {
    const expires = session && session.cookie && session.cookie.expires;
    if (expires === undefined || expires === null) return this.ttlMs;
    const at = expires instanceof Date ? expires.getTime() : new Date(expires).getTime();
    if (!Number.isFinite(at)) return this.ttlMs;
    return Math.max(0, at - Date.now());
  }

  get(sid, callback) {
    let key;
    try {
      key = this.#key(sid);
    } catch (error) {
      callback(error);
      return;
    }
    try {
      const found = this.db.get(key, { namespace: this.namespace });
      callback(null, found === undefined ? null : found);
    } catch (error) {
      callback(error);
    }
  }

  set(sid, session, callback) {
    const done = typeof callback === 'function' ? callback : () => {};
    let key;
    try {
      key = this.#key(sid);
      const ttl = this.#expiryOf(session);
      if (ttl <= 0) {
        this.db.delete(key, { namespace: this.namespace });
        done(null);
        return;
      }
      this.db.set(key, toStorable(session), { namespace: this.namespace, ttl });
      done(null);
    } catch (error) {
      done(error);
    }
  }

  touch(sid, session, callback) {
    const done = typeof callback === 'function' ? callback : () => {};
    try {
      const key = this.#key(sid);
      const ttl = this.#expiryOf(session);
      if (ttl <= 0) {
        this.db.delete(key, { namespace: this.namespace });
        done(null);
        return;
      }
      if (!this.db.touch(key, ttl, { namespace: this.namespace })) {
        done(null);
        return;
      }
      done(null);
    } catch (error) {
      done(error);
    }
  }

  destroy(sid, callback) {
    const done = typeof callback === 'function' ? callback : () => {};
    try {
      this.db.delete(this.#key(sid), { namespace: this.namespace });
      done(null);
    } catch (error) {
      done(error);
    }
  }

  length(callback) {
    try {
      callback(null, this.db.count({ namespace: this.namespace }));
    } catch (error) {
      callback(error);
    }
  }

  clear(callback) {
    const done = typeof callback === 'function' ? callback : () => {};
    try {
      for (const key of this.#allKeys()) {
        this.db.delete(key, { namespace: this.namespace });
      }
      done(null);
    } catch (error) {
      done(error);
    }
  }

  all(callback) {
    try {
      callback(null, this.#allEntries().map(([, session]) => session));
    } catch (error) {
      callback(error);
    }
  }

  #pages() {
    const rows = [];
    let after = null;
    for (;;) {
      const options = { namespace: this.namespace, limit: this.pageSize };
      if (after !== null) options.after = after;
      const page = this.db.page(options);
      for (const [key, value] of page.entries) rows.push([key, value]);
      if (page.hasMore !== true || page.cursor === null) break;
      after = page.cursor;
    }
    return rows;
  }

  #allKeys() {
    return this.#pages().map(([key]) => key);
  }

  #allEntries() {
    return this.#pages();
  }
}

module.exports = { QeedSessionStore, createStore };
module.exports.default = QeedSessionStore;
