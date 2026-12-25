'use strict';

const { ValidationError, IntegrityError, DecryptionError } = require('../core/errors');
const { deserialize } = require('../core/serializer');
const { isKnown } = require('../core/codec');
const { SCHEMA_VERSION } = require('../core/schema');

const MAX_PROBLEMS = 1000;

class Integrity {
  constructor(store) {
    this.store = store;
    this.database = store.database;
  }

  decodeValue(type, bytes) {
    if (type !== 'jsonb') return deserialize(type, bytes);
    const text = this.store.codec.jsonbText(bytes);
    if (text === null) throw new ValidationError('Stored value is not valid JSONB');
    return deserialize('json', Buffer.from(text, 'utf8'));
  }

  verify(options = {}) {
    const started = Date.now();
    const deep = options.deep !== false;
    const checks = [];
    const problems = [];
    const db = this.database.db;

    const integrity = db.pragma('integrity_check');
    const integrityValue = Array.isArray(integrity) ? integrity[0]?.integrity_check : integrity;
    const integrityOk = integrityValue === 'ok';
    checks.push({ name: 'sqlite.integrity_check', ok: integrityOk, detail: integrityOk ? 'ok' : String(integrityValue) });
    if (!integrityOk) problems.push({ type: 'integrity', namespace: null, key: null, detail: String(integrityValue) });

    const schemaVersion = this.database.schemaVersion;
    checks.push({ name: 'schema.version', ok: schemaVersion === SCHEMA_VERSION, detail: `version ${schemaVersion}` });

    const rowCount = this.database.statements.countAll.get().count;
    checks.push({ name: 'rows.count', ok: true, detail: `${rowCount} rows` });

    if (deep) {
      const columns = this.database.features.codec
        ? 'namespace, key, value, type, codec, meta, expires_at, created_at, updated_at'
        : 'namespace, key, value, type, NULL AS codec, meta, expires_at, created_at, updated_at';
      const rows = db.prepare(`SELECT ${columns} FROM qeed`).all();
      let unreadable = 0;
      let badMeta = 0;
      for (const row of rows) {
        if (!isKnown(row.codec)) {
          unreadable += 1;
          if (problems.length < MAX_PROBLEMS) {
            problems.push({ type: 'codec', namespace: row.namespace, key: row.key, detail: `unknown codec "${row.codec}"` });
          }
          continue;
        }
        try {
          const bytes = this.store.codec.decode(row.codec, row.value);
          this.decodeValue(row.type, bytes);
        } catch (error) {
          unreadable += 1;
          if (problems.length < MAX_PROBLEMS) {
            problems.push({
              type: error instanceof DecryptionError ? 'decrypt' : 'value',
              namespace: row.namespace,
              key: row.key,
              detail: error.message
            });
          }
        }
        if (row.meta !== null && row.meta !== undefined) {
          try {
            JSON.parse(row.meta);
          } catch {
            badMeta += 1;
            if (problems.length < MAX_PROBLEMS) {
              problems.push({ type: 'meta', namespace: row.namespace, key: row.key, detail: 'meta is not valid JSON' });
            }
          }
        }
      }
      checks.push({ name: 'rows.readable', ok: unreadable === 0, detail: `${unreadable} unreadable of ${rows.length}` });
      checks.push({ name: 'rows.meta', ok: badMeta === 0, detail: `${badMeta} rows with broken meta` });
    }

    const expired = this.database.statements.countExpired.get(Date.now()).count;
    checks.push({ name: 'rows.expired', ok: true, detail: `${expired} expired rows waiting for the sweeper` });

    if (this.database.features.fts) {
      const indexed = this.database.statements.ftsCount.get().count;
      checks.push({ name: 'search.indexed', ok: true, detail: `${indexed} rows in the full text index` });
    }

    if (this.database.features.audit) {
      const entries = this.database.statements.auditCount.get().count;
      if (entries > 0) {
        const audit = this.store.audit.verify();
        checks.push({ name: 'audit.chain', ok: audit.ok, detail: audit.ok ? `${audit.checked} entries verified` : `broken at ${audit.brokenAt}` });
        if (!audit.ok) {
          problems.push({ type: 'audit', namespace: null, key: null, detail: `hash chain broken at seq ${audit.brokenAt}` });
        }
      } else {
        checks.push({ name: 'audit.chain', ok: true, detail: 'no entries' });
      }
    }

    if (this.database.features.quarantine) {
      const quarantined = this.database.statements.quarantineCount.get().count;
      checks.push({ name: 'quarantine', ok: true, detail: `${quarantined} rows set aside` });
    }

    return {
      ok: checks.every((check) => check.ok),
      checks,
      problems,
      schemaVersion,
      keys: rowCount,
      bytes: this.database.statements.bytesAll.get().bytes,
      durationMs: Date.now() - started
    };
  }

  repair(options = {}) {
    const started = Date.now();
    const quarantine = options.quarantine !== false;
    const force = options.force === true;
    if (this.database.options.readonly && options.readonly !== true) throw new IntegrityError('Repair needs a writable handle');
    const db = this.database.db;
    const statements = this.database.statements;
    const columns = this.database.features.codec
      ? 'namespace, key, value, type, codec, meta, expires_at, created_at, updated_at'
      : 'namespace, key, value, type, NULL AS codec, meta, expires_at, created_at, updated_at';
    const rows = db.prepare(`SELECT ${columns} FROM qeed`).all();
    const broken = [];
    for (const row of rows) {
      if (!isKnown(row.codec)) {
        broken.push({ row, reason: 'unknown-codec' });
        continue;
      }
      try {
        const bytes = this.store.codec.decode(row.codec, row.value);
        this.decodeValue(row.type, bytes);
      } catch (error) {
        if (error instanceof DecryptionError && this.store.codec.encrypts && !force) {
          throw new IntegrityError('Rows cannot be decrypted with this key; repair would discard them', { reason: 'wrong-key' });
        }
        broken.push({ row, reason: error instanceof DecryptionError ? 'decrypt' : 'value' });
      }
    }
    const brokenMeta = [];
    for (const row of rows) {
      if (row.meta === null || row.meta === undefined) continue;
      try {
        JSON.parse(row.meta);
      } catch (error) {
        brokenMeta.push(row);
      }
    }
    if (options.readonly === true) {
      return {
        readonly: true,
        quarantined: 0,
        removed: 0,
        wouldQuarantine: broken.filter((entry) => quarantine && statements.quarantineInsert).length,
        wouldRemove: broken.length,
        metaCleared: 0,
        wouldClearMeta: brokenMeta.length,
        rebuiltSearch: 0,
        vacuumed: false,
        durationMs: Date.now() - started
      };
    }
    let removed = 0;
    let setAside = 0;
    let metaCleared = 0;
    const now = Date.now();
    const clearMeta = db.prepare('UPDATE qeed SET meta = NULL WHERE namespace = ? AND key = ?');
    const apply = db.transaction(() => {
      for (const { row, reason } of broken) {
        if (quarantine && statements.quarantineInsert) {
          statements.quarantineInsert.run(row.namespace, row.key, row.value, reason, now);
          setAside += 1;
        }
        removed += statements.deleteRow.run(row.namespace, row.key).changes;
        if (this.database.features.fts) statements.ftsDelete.run(row.namespace, row.key);
      }
      for (const row of brokenMeta) {
        metaCleared += clearMeta.run(row.namespace, row.key).changes;
      }
    });
    this.database.guard(apply);
    let rebuilt = 0;
    if (options.rebuildSearch === true && this.database.features.fts) {
      statements.ftsClear.run();
      for (const row of db.prepare(`SELECT ${columns} FROM qeed`).all()) {
        if (row.type !== 'json' && row.type !== 'jsonb') continue;
        if (row.codec !== null && row.codec !== undefined && String(row.codec).includes('aes')) continue;
        try {
          const value = this.decodeValue(row.type, this.store.codec.decode(row.codec, row.value));
          statements.ftsInsert.run(row.namespace, row.key, typeof value === 'string' ? value : JSON.stringify(value));
          rebuilt += 1;
        } catch {
          continue;
        }
      }
    }
    if (options.vacuum === true) {
      this.database.optimize();
      this.database.checkpoint();
      this.database.vacuum();
    }
    if (rebuilt > 0 || removed > 0 || metaCleared > 0) this.store.cache.clear();
    return {
      quarantined: setAside,
      removed,
      metaCleared,
      rebuiltSearch: rebuilt,
      vacuumed: options.vacuum === true,
      durationMs: Date.now() - started
    };
  }

  assertHealthy(options) {
    const report = this.verify(options);
    if (!report.ok) throw new IntegrityError('Database failed its integrity checks', { problems: report.problems.slice(0, 5) });
    return report;
  }
}

module.exports = { Integrity };
