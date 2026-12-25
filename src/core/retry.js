'use strict';

const { QeedError } = require('./errors');

function waitSync(ms) {
  const shared = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(shared), 0, 0, ms);
}

function retryWithinBudget(operation, { attempts, wait, budget }) {
  const deadline = Date.now() + budget;
  let last = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      last = error;
      if (!error || error.code !== 'QEED_BUSY') break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new QeedError(`The database stayed busy for the whole ${budget} ms budget`, 'QEED_BUSY', { reason: 'budget', budget });
      }
      waitSync(Math.min(wait, remaining));
    }
  }
  throw last || new QeedError('The database could not be reopened', 'QEED_OPEN');
}

function retrySqliteBusy(operation, { attempts = 40, wait = 25, budget = 2000 } = {}) {
  const deadline = Date.now() + budget;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      const code = error && error.code ? String(error.code) : '';
      const busy = code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED';
      if (!busy || attempt >= attempts) throw error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw error;
      waitSync(Math.min(wait, remaining));
    }
  }
}

module.exports = { retryWithinBudget, retrySqliteBusy, waitSync };
