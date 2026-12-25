'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('@na3san/qeed');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-pino-worker-'));

const waitFor = async (check, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

test('pino drives the transport in its worker and the rows land in the file', async () => {
  const pino = require('pino');
  const file = path.join(tmp(), 'worker.qeed');
  const transport = pino.transport({ target: path.join(__dirname, '..', 'index.js'), options: { file } });
  const logger = pino({ level: 'info' }, transport);
  logger.info({ from: 'worker' }, 'through the transport');
  logger.error('second line');
  await new Promise((resolve) => logger.flush(resolve));

  const messages = await waitFor(() => {
    if (!fs.existsSync(file)) return null;
    const db = new Qeed(file, { namespace: 'logs' });
    const found = db.entries({ namespace: 'logs' }).map((row) => row[1].msg);
    db.close();
    return found.length >= 2 ? found : null;
  });
  assert.ok(messages !== null, 'the worker wrote no rows within four seconds');
  assert.ok(messages.includes('through the transport'));
  assert.ok(messages.includes('second line'));
  transport.end();
});
