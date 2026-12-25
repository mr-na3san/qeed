'use strict';

class QeedError extends Error {

  constructor(message, code = 'QEED_ERROR', details = undefined) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    if (details !== undefined) this.details = details;
    Error.captureStackTrace?.(this, new.target);
  }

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

class DecryptionError extends QeedError {
  constructor(message = 'Value could not be decrypted', details) {
    super(message, 'QEED_DECRYPT', details);
  }
}

class LockError extends QeedError {
  constructor(message = 'Lock could not be acquired', details) {
    super(message, 'QEED_LOCK', details);
  }
}

class QueueError extends QeedError {
  constructor(message = 'Queue operation failed', details) {
    super(message, 'QEED_QUEUE', details);
  }
}

class ClusterError extends QeedError {
  constructor(message = 'Cluster operation failed', details) {
    super(message, 'QEED_CLUSTER', details);
  }
}

class NotLeaderError extends ClusterError {
  constructor(message = 'This node is not the leader', details) {
    super(message, details);
    this.code = 'QEED_NOT_LEADER';
  }
}

class SearchError extends QeedError {
  constructor(message = 'Search failed', details) {
    super(message, 'QEED_SEARCH', details);
  }
}

class IntegrityError extends QeedError {
  constructor(message = 'Integrity check failed', details) {
    super(message, 'QEED_INTEGRITY', details);
  }
}

class ServerError extends QeedError {
  constructor(message = 'Server failed', details) {
    super(message, 'QEED_SERVER', details);
  }
}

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
  if (code === 'SQLITE_FULL') {
    return new QeedError('The disk is full; the write was rolled back', 'QEED_DISK_FULL', { reason: 'full' });
  }
  if (code === 'SQLITE_IOERR' || code.startsWith('SQLITE_IOERR_')) {
    return new QeedError('The database file could not be read or written', 'QEED_IO', { reason: 'io' });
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
  CacheError,
  DecryptionError,
  LockError,
  QueueError,
  ClusterError,
  NotLeaderError,
  SearchError,
  IntegrityError,
  ServerError
};
