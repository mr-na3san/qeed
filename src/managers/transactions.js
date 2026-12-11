'use strict';

const { TransactionError } = require('../core/errors');
const { isAsyncFunction } = require('../core/validator');

class Transactions {
  constructor(database, hooks = {}) {
    this.database = database;
    this.hooks = hooks;
    this.depth = 0;
  }

  get active() {
    return this.depth > 0;
  }

  run(fn) {
    if (typeof fn !== 'function') throw new TransactionError('Transaction callback must be a function');
    if (isAsyncFunction(fn)) {
      throw new TransactionError(
        'Transaction callback must be synchronous; Qeed transactions cannot await inside a transaction'
      );
    }
    const db = this.database.db;
    if (!db || !db.open) throw new TransactionError('Database is closed');
    const outer = this.depth === 0;
    const savepoint = `qeed_sp_${this.depth}`;
    this.depth += 1;
    try {
      db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    } catch (error) {
      this.depth -= 1;
      throw new TransactionError('Could not start transaction', { cause: error.message });
    }
    let result;
    try {
      result = fn();
      if (result && typeof result.then === 'function') {
        throw new TransactionError(
          'Transaction callback returned a promise; Qeed transactions are synchronous, so async work cannot run inside one'
        );
      }
      db.exec(outer ? 'COMMIT' : `RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.hooks.rollback?.();
      try {
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      } catch (rollbackError) {
        throw new TransactionError('Transaction failed and could not be rolled back', {
          cause: rollbackError.message
        });
      }
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  reset() {
    this.depth = 0;
  }
}

module.exports = { Transactions };
