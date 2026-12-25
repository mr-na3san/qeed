const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

const withEnv = (value, run) => {
  const before = process.env.QEED_DEBUG;
  if (value === undefined) delete process.env.QEED_DEBUG;
  else process.env.QEED_DEBUG = value;
  try {
    run();
  } finally {
    if (before === undefined) delete process.env.QEED_DEBUG;
    else process.env.QEED_DEBUG = before;
  }
};

test('QEED_DEBUG=1 turns the debug channel on without an option', () => {
  withEnv('1', () => {
    const db = new Qeed(':memory:');
    assert.equal(db.options.debug, true);
    const seen = [];
    db.on('debug', (event) => seen.push(event.area));
    db.close();
    assert.deepEqual(seen, ['close']);
  });
});

test('an explicit debug option wins over the environment', () => {
  withEnv('1', () => {
    const db = new Qeed(':memory:', { debug: false });
    assert.equal(db.options.debug, false);
    db.close();
  });
});

test('QEED_DEBUG=0 and the usual false words keep it off', () => {
  for (const value of ['0', 'false', 'no', 'off', '']) {
    withEnv(value, () => {
      const db = new Qeed(':memory:');
      assert.equal(db.options.debug, false, value);
      db.close();
    });
  }
});

test('no variable means no debug, and optionsFromEnv still reads it', () => {
  withEnv(undefined, () => {
    const db = new Qeed(':memory:');
    assert.equal(db.options.debug, false);
    db.close();
    assert.equal(Qeed.optionsFromEnv({ QEED_DEBUG: '1' }).debug, true);
  });
});
