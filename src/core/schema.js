'use strict';

const { QeedError } = require('./errors');

const SCHEMA_VERSION = 1;

const DDL = [
  `CREATE TABLE IF NOT EXISTS qeed (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value BLOB NOT NULL,
    type TEXT NOT NULL DEFAULT 'json',
    meta TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_qeed_expires_at ON qeed (expires_at) WHERE expires_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS qeed_meta (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID`
];

const REQUIRED_COLUMNS = {
  qeed: ['namespace', 'key', 'value', 'type', 'meta', 'expires_at', 'created_at', 'updated_at'],
  qeed_meta: ['name', 'value']
};

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

/**
 * Confirms the file really holds a Qeed schema before any statement is prepared.
 *
 * @param {import('better-sqlite3').Database} db Open database handle.
 */
function verify(db) {
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    const found = columns(db, table);
    if (found.length === 0) {
      throw new QeedError(`Database file does not contain the ${table} table`, 'QEED_SCHEMA', { table });
    }
    const missing = required.filter((name) => !found.includes(name));
    if (missing.length > 0) {
      throw new QeedError(`Database file has an incompatible ${table} table`, 'QEED_SCHEMA', { table, missing: missing.length });
    }
  }
  const triggers = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'qeed'").get();
  if (triggers && triggers.count > 0) {
    // A trigger rewrites rows behind the library, so a cached read could return a
    // value the file no longer holds. Refuse instead of returning stale data.
    throw new QeedError('The qeed table has triggers; Qeed cannot keep cached reads consistent', 'QEED_SCHEMA', { triggers: triggers.count });
  }
}

const MIGRATIONS = {
  1: (db) => {
    for (const statement of DDL) db.exec(statement);
  }
};

function readVersion(db) {
  const row = db.prepare('SELECT value FROM qeed_meta WHERE name = ?').get('schema_version');
  return row ? Number(row.value) : 0;
}

function writeVersion(db, version) {
  db.prepare(
    'INSERT INTO qeed_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value'
  ).run('schema_version', String(version));
}

/**
 * Creates the schema on a fresh database and applies pending migrations.
 *
 * @param {import('better-sqlite3').Database} db Open database handle.
 * @returns {number} Schema version after migration.
 */
function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS qeed_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID');
  let current;
  try {
    current = readVersion(db);
  } catch {
    throw new QeedError('Database file has an incompatible qeed_meta table', 'QEED_SCHEMA');
  }
  if (current > SCHEMA_VERSION) {
    throw new QeedError(
      `Database schema version ${current} is newer than this release supports (${SCHEMA_VERSION})`,
      'QEED_SCHEMA'
    );
  }
  if (current >= 1) {
    // A file that recorded a schema version must already hold the Qeed table.
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'").get();
    if (!table) throw new QeedError('Database file does not contain a Qeed table', 'QEED_SCHEMA');
  }
  if (current === SCHEMA_VERSION) {
    for (const statement of DDL) db.exec(statement);
    verify(db);
    return current;
  }
  const run = db.transaction(() => {
    for (let version = current + 1; version <= SCHEMA_VERSION; version += 1) {
      MIGRATIONS[version](db);
      writeVersion(db, version);
    }
  });
  run();
  verify(db);
  return SCHEMA_VERSION;
}

module.exports = { SCHEMA_VERSION, migrate, verify };
