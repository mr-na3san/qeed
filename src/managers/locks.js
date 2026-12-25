'use strict';

const crypto = require('node:crypto');
const { LockError, ValidationError } = require('../core/errors');

const MAX_NAME = 256;
const MAX_TTL = 24 * 60 * 60 * 1000;

function validateName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_NAME) {
    throw new ValidationError(`Lock name must be a non-empty string of at most ${MAX_NAME} characters`);
  }
  if (name.includes('\u0000')) throw new ValidationError('Lock name must not contain NUL characters');
  return name;
}

function validateTtl(ttl) {
  if (ttl === undefined || ttl === null) return 30_000;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_TTL) {
    throw new ValidationError(`Lock ttl must be an integer between 1 and ${MAX_TTL} milliseconds`);
  }
  return ttl;
}

class Locks {
  constructor(database, options) {
    this.database = database;
    this.enabled = options.locks !== false;
  }

  get available() {
    return this.database.features.locks === true;
  }

  #assert() {
    if (!this.available) throw new LockError('This database has no lock table; open it writable once to migrate it');
  }

  acquire(name, options = {}) {
    this.#assert();
    validateName(name);
    const ttl = validateTtl(options.ttl);
    const owner = options.owner === undefined || options.owner === null ? null : String(options.owner).slice(0, 256);
    const token = crypto.randomUUID();
    const now = Date.now();
    const expiresAt = now + ttl;
    const info = this.database.guard(() => this.database.statements.lockAcquire.run(name, token, owner, expiresAt, now));
    if (info.changes === 0) return null;
    return { name, token, owner, expiresAt, acquiredAt: now };
  }

  release(name, token) {
    this.#assert();
    validateName(name);
    if (typeof token !== 'string' || token.length === 0) throw new LockError('releaseLock needs the token returned by acquireLock');
    const info = this.database.guard(() => this.database.statements.lockRelease.run(name, token));
    return info.changes > 0;
  }

  renew(name, token, ttl) {
    this.#assert();
    validateName(name);
    const lifetime = validateTtl(ttl);
    if (typeof token !== 'string' || token.length === 0) throw new LockError('renewLock needs the token returned by acquireLock');
    const expiresAt = Date.now() + lifetime;
    const info = this.database.guard(() => this.database.statements.lockRenew.run(expiresAt, name, token));
    return info.changes > 0 ? { name, token, expiresAt } : null;
  }

  get(name) {
    this.#assert();
    validateName(name);
    const row = this.database.guard(() => this.database.statements.lockGet.get(name));
    if (!row || row.expires_at <= Date.now()) return null;
    return { name: row.name, token: row.token, owner: row.owner, expiresAt: row.expires_at, acquiredAt: row.acquired_at };
  }

  list() {
    this.#assert();
    const now = Date.now();
    return this.database.guard(() => this.database.statements.lockList.all())
      .filter((row) => row.expires_at > now)
      .map((row) => ({ name: row.name, owner: row.owner, expiresAt: row.expires_at, acquiredAt: row.acquired_at }));
  }

  purge(cutoff = Date.now()) {
    this.#assert();
    return this.database.guard(() => this.database.statements.lockPurge.run(cutoff)).changes;
  }
}

module.exports = { Locks, validateName, validateTtl };
