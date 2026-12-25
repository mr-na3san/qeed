'use strict';

const { TransactionError, translateError } = require('../core/errors');
const { isAsyncFunction } = require('../core/validator');
const { retrySqliteBusy } = require('../core/retry');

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
    const retries = outer && this.database.options ? this.database.options.busyRetries : 0;
    this.depth += 1;
    try {
      const begin = () => db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
      if (retries) retrySqliteBusy(begin, { attempts: retries + 1, wait: 25, budget: this.database.options.busyRetryBudget });
      else begin();
    } catch (error) {
      this.depth -= 1;
      const translated = translateError(error);
      if (translated !== error) throw translated;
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
      const failure = translateError(error);
      try {
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      } catch (rollbackError) {
        if (!db.inTransaction) throw failure;
        throw new TransactionError('Transaction failed and could not be rolled back', {
          cause: rollbackError.message
        });
      }
      throw failure;
    } finally {
      this.depth -= 1;
    }
  }

  reset() {
    this.depth = 0;
  }
}

module.exports = { Transactions };
