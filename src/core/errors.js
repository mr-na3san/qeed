'use strict';

/**
 * Base error for every failure raised by Qeed.
 *
 * @extends Error
 */
class QeedError extends Error {
  /**
   * @param {string} message Human readable description.
   * @param {string} [code] Stable machine readable code.
   * @param {object} [details] Optional structured context.
   */
  constructor(message, code = 'QEED_ERROR', details = undefined) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    if (details !== undefined) this.details = details;
    Error.captureStackTrace?.(this, new.target);
  }

  /**
   * @returns {{name: string, code: string, message: string, details?: object}} Plain representation.
   */
  toJSON() {
    const out = { name: this.name, code: this.code, message: this.message };
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}

class InvalidKeyError extends QeedError {
  constructor(message = 'Invalid key', details) {
    super(message, 'QEED_INVALID_KEY', details);
  }
}

class InvalidValueError extends QeedError {
  constructor(message = 'Invalid value', details) {
    super(message, 'QEED_INVALID_VALUE', details);
  }
}

class ValidationError extends QeedError {
  constructor(message = 'Validation failed', details) {
    super(message, 'QEED_VALIDATION', details);
  }
}

class TransactionError extends QeedError {
  constructor(message = 'Transaction failed', details) {
    super(message, 'QEED_TRANSACTION', details);
  }
}

class QueryError extends QeedError {
  constructor(message = 'Invalid query', details) {
    super(message, 'QEED_QUERY', details);
  }
}

class BackupError extends QeedError {
  constructor(message = 'Backup failed', details) {
    super(message, 'QEED_BACKUP', details);
  }
}

class CacheError extends QeedError {
  constructor(message = 'Cache failure', details) {
    super(message, 'QEED_CACHE', details);
  }
}

// Maps a better-sqlite3 driver error onto the public QeedError surface, so a write
// that fails inside SQLite never leaks a driver class, code or message to callers.
function translateError(error) {
  if (!(error instanceof Error)) return error;
  if (error instanceof QeedError) return error;
  const code = error && error.code ? String(error.code) : '';
  if (!code.startsWith('SQLITE_')) return error;
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
    return new QeedError('Database is busy; another process holds a lock', 'QEED_BUSY', { reason: 'busy' });
  }
  if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB') {
    return new QeedError('Database file is corrupt or not a database', 'QEED_CORRUPT', { reason: 'corrupt' });
  }
  if (code.startsWith('SQLITE_CONSTRAINT')) {
    return new QeedError('Write rejected by the database schema', 'QEED_WRITE', { reason: 'constraint' });
  }
  if (code === 'SQLITE_READONLY') {
    return new QeedError('Database is read-only', 'QEED_READONLY', { reason: 'readonly' });
  }
  return new QeedError('Database operation failed', 'QEED_WRITE', { reason: 'driver' });
}

module.exports = {
  translateError,
  QeedError,
  InvalidKeyError,
  InvalidValueError,
  ValidationError,
  TransactionError,
  QueryError,
  BackupError,
  CacheError
};
