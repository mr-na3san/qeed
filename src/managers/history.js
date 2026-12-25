'use strict';

const { ValidationError } = require('../core/errors');

class History {
  constructor(database, options, decode) {
    this.database = database;
    this.maxVersions = options.historyMaxVersions;
    this.decode = decode;
  }

  get enabled() {
    return this.database.features.history === true;
  }

  record(namespace, key, row, op, now) {
    if (!this.enabled) return;
    const statements = this.database.statements;
    const next = statements.historyMax.get(namespace, key).seq + 1;
    statements.historyInsert.run(
      namespace,
      key,
      next,
      row ? row.payload : null,
      row ? row.type : 'json',
      row ? row.codec ?? null : null,
      row ? row.meta ?? null : null,
      row ? row.expiresAt ?? null : null,
      op,
      now
    );
    if (this.maxVersions > 0 && next >= this.maxVersions) {
      statements.historyPrune.run(namespace, key, next - this.maxVersions + 1);
    }
  }

  list(namespace, key, limit = 20) {
    if (!this.enabled) throw new ValidationError('History is not available in this database');
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new ValidationError('history limit must be an integer between 1 and 1000');
    }
    return this.database.guard(() => this.database.statements.historyList.all(namespace, key, limit))
      .map((row) => this.#view(row));
  }

  get(namespace, key, seq) {
    if (!this.enabled) throw new ValidationError('History is not available in this database');
    if (!Number.isInteger(seq) || seq < 1) throw new ValidationError('history seq must be a positive integer');
    const row = this.database.guard(() => this.database.statements.historyGet.get(namespace, key, seq));
    return row ? this.#view(row) : undefined;
  }

  at(namespace, key, timestamp) {
    if (!this.enabled) throw new ValidationError('History is not available in this database');
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      throw new ValidationError('history timestamp must be epoch milliseconds');
    }
    const row = this.database.guard(() => this.database.statements.historyAt.get(namespace, key, timestamp));
    return row ? this.#view(row) : undefined;
  }

  keysAt(namespace, timestamp) {
    if (!this.enabled) throw new ValidationError('History is not available in this database');
    return this.database.guard(() => this.database.statements.historyKeysAt.all(namespace, timestamp)).map((row) => row.key);
  }

  count(namespace) {
    if (!this.enabled) return 0;
    return this.database.guard(() => this.database.statements.historyCount.get(namespace)).count;
  }

  clearKey(namespace, key) {
    if (!this.enabled) return 0;
    return this.database.guard(() => this.database.statements.historyDeleteKey.run(namespace, key)).changes;
  }

  #view(row) {
    let value = undefined;
    if (row.value !== null && row.value !== undefined) {
      value = this.decode(row.type, row.codec, row.value);
    }
    let meta = null;
    if (row.meta !== null && row.meta !== undefined) {
      try {
        meta = JSON.parse(row.meta);
      } catch {
        meta = null;
      }
    }
    return {
      seq: row.seq,
      value,
      op: row.op,
      meta,
      expiresAt: row.expires_at ?? null,
      recordedAt: row.recorded_at
    };
  }
}

module.exports = { History };
