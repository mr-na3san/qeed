'use strict';

const { QeedError } = require('./errors');

const SCHEMA_VERSION = 3;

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

const V2_DDL = [
  `CREATE TABLE IF NOT EXISTS qeed_history (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    seq INTEGER NOT NULL,
    value BLOB,
    type TEXT NOT NULL,
    codec TEXT,
    meta TEXT,
    expires_at INTEGER,
    op TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key, seq)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_qeed_history_time ON qeed_history (recorded_at)`,
  `CREATE TABLE IF NOT EXISTS qeed_change (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    op TEXT NOT NULL,
    ts INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS qeed_audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    op TEXT NOT NULL,
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    hash TEXT NOT NULL,
    prev TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS qeed_locks (
    name TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    owner TEXT,
    expires_at INTEGER NOT NULL,
    acquired_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS qeed_quarantine (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value BLOB,
    reason TEXT NOT NULL,
    moved_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_qeed_updated ON qeed (namespace, updated_at)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS qeed_fts USING fts5 (
    namespace UNINDEXED,
    key UNINDEXED,
    body
  )`
];

const V3_DDL = [
  `CREATE TABLE IF NOT EXISTS qeed_tombstones (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, key)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_qeed_tombstones_time ON qeed_tombstones (deleted_at)`
];

const REQUIRED_COLUMNS = {
  qeed: ['namespace', 'key', 'value', 'type', 'meta', 'expires_at', 'created_at', 'updated_at'],
  qeed_meta: ['name', 'value']
};

const V2_TABLES = ['qeed_history', 'qeed_change', 'qeed_audit', 'qeed_locks', 'qeed_quarantine'];
const V3_TABLES = ['qeed_tombstones'];

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function tables(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
}

function verify(db, version = 0) {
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
    throw new QeedError('The qeed table has triggers; Qeed cannot keep cached reads consistent', 'QEED_SCHEMA', { triggers: triggers.count });
  }
  if (version >= 3) {
    const present = tables(db);
    for (const table of V3_TABLES) {
      if (!present.has(table)) {
        throw new QeedError(`Database file records schema version ${version} but is missing the ${table} table`, 'QEED_SCHEMA', { table });
      }
    }
  }
  if (version >= 2) {
    const present = tables(db);
    for (const table of V2_TABLES) {
      if (!present.has(table)) {
        throw new QeedError(`Database file records schema version ${version} but is missing the ${table} table`, 'QEED_SCHEMA', { table });
      }
    }
    if (!columns(db, 'qeed').includes('codec')) {
      throw new QeedError('Database file records schema version 2 but the qeed table has no codec column', 'QEED_SCHEMA', { table: 'qeed' });
    }
  }
}

const MIGRATIONS = {
  1: (db) => {
    for (const statement of DDL) db.exec(statement);
  },
  2: (db) => {
    for (const statement of V2_DDL) db.exec(statement);
    if (!columns(db, 'qeed').includes('codec')) {
      db.exec('ALTER TABLE qeed ADD COLUMN codec TEXT');
    }
  },
  3: (db) => {
    for (const statement of V3_DDL) db.exec(statement);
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
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'").get();
    if (!table) throw new QeedError('Database file does not contain a Qeed table', 'QEED_SCHEMA');
  }
  if (current === SCHEMA_VERSION) {
    for (const statement of DDL) db.exec(statement);
    for (const statement of V2_DDL) db.exec(statement);
    verify(db, current);
    return current;
  }
  const run = db.transaction(() => {
    for (let version = current + 1; version <= SCHEMA_VERSION; version += 1) {
      MIGRATIONS[version](db);
      writeVersion(db, version);
    }
  });
  run();
  verify(db, SCHEMA_VERSION);
  return SCHEMA_VERSION;
}

module.exports = { SCHEMA_VERSION, migrate, verify };
