'use strict';

const crypto = require('node:crypto');
const { ValidationError, IntegrityError } = require('../core/errors');

const GENESIS = '0'.repeat(64);

function digest(prev, ts, op, namespace, key) {
  return crypto.createHash('sha256').update(`${prev}\n${ts}\n${op}\n${namespace}\n${key}`, 'utf8').digest('hex');
}

class Audit {
  constructor(database, options) {
    this.database = database;
    this.enabled = options.audit === true;
  }

  get available() {
    return this.enabled && this.database.features.audit === true;
  }

  record(op, namespace, key, now) {
    if (!this.available) return null;
    const statements = this.database.statements;
    const last = statements.auditLast.get();
    const prev = last ? last.hash : GENESIS;
    const hash = digest(prev, now, op, namespace, key);
    const info = statements.auditInsert.run(now, op, namespace, key, hash, prev);
    return { seq: Number(info.lastInsertRowid), hash, prev };
  }

  count() {
    if (!this.database.features.audit) return 0;
    return this.database.guard(() => this.database.statements.auditCount.get()).count;
  }

  list(limit = 100) {
    if (!this.database.features.audit) throw new ValidationError('This database has no audit log table');
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) {
      throw new ValidationError('audit limit must be an integer between 1 and 10000');
    }
    return this.database.guard(() => this.database.statements.auditAll.all(limit)).map((row) => ({
      seq: row.seq,
      ts: row.ts,
      op: row.op,
      namespace: row.namespace,
      key: row.key,
      hash: row.hash,
      prev: row.prev
    }));
  }

  verify({ from = 0, limit = 0 } = {}) {
    if (!this.database.features.audit) throw new ValidationError('This database has no audit log table');
    const statements = this.database.statements;
    let prev = GENESIS;
    let checked = 0;
    let cursor = 0;
    if (from > 0) {
      const anchor = this.database.db
        .prepare('SELECT hash FROM qeed_audit WHERE seq < ? ORDER BY seq DESC LIMIT 1')
        .get(from);
      prev = anchor ? anchor.hash : GENESIS;
    }
    const pageSize = 500;
    for (;;) {
      const rows = this.database.guard(() => statements.auditRange.all(from > 0 ? Math.max(from - 1, cursor) : cursor, pageSize));
      if (rows.length === 0) break;
      for (const row of rows) {
        const expected = digest(prev, row.ts, row.op, row.namespace, row.key);
        if (row.prev !== prev || row.hash !== expected) {
          return {
            ok: false,
            checked,
            brokenAt: row.seq,
            reason: row.prev !== prev ? 'chain' : 'hash'
          };
        }
        prev = row.hash;
        checked += 1;
        cursor = row.seq;
        if (limit > 0 && checked >= limit) return { ok: true, checked, brokenAt: null, reason: null };
      }
      if (rows.length < pageSize) break;
    }
    return { ok: true, checked, brokenAt: null, reason: null };
  }

  assertIntact(options) {
    const result = this.verify(options);
    if (!result.ok) {
      throw new IntegrityError('The audit log hash chain is broken', { brokenAt: result.brokenAt, reason: result.reason });
    }
    return result;
  }
}

module.exports = { Audit, GENESIS, digest };
