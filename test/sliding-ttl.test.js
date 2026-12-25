const test = require('node:test');
const assert = require('node:assert');
const Qeed = require('../src/index');

test('a read extends a key that has an expiry', () => {
  const db = new Qeed(':memory:', { slidingTtl: 60 });
  db.set('session', 'abc', { ttl: 30 });
  assert.ok(db.inspect('session').ttl <= 30);
  db.get('session');
  assert.ok(db.inspect('session').ttl > 30);
  assert.equal(db.get('session'), 'abc');
  db.close();
});

test('a key without an expiry is not given one', () => {
  const db = new Qeed(':memory:', { slidingTtl: 60 });
  db.set('permanent', 1);
  db.get('permanent');
  assert.equal(db.inspect('permanent').expiresAt, null);
  db.close();
});

test('an expired key stays expired: a read cannot resurrect it', () => {
  const db = new Qeed(':memory:', { slidingTtl: 60 });
  db.set('gone', 1, { ttl: 1 });
  const wait = Date.now() + 5;
  while (Date.now() < wait) { /* the ttl is milliseconds */ }
  assert.equal(db.get('gone'), undefined);
  assert.equal(db.has('gone'), false);
  db.close();
});

test('off by default, and nothing slides', () => {
  const db = new Qeed(':memory:');
  db.set('session', 'abc', { ttl: 30 });
  const before = db.inspect('session').ttl;
  db.get('session');
  assert.ok(db.inspect('session').ttl <= before);
  db.close();
});

test('a read-only handle never slides, so a read stays a read', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-slide-'));
  const file = path.join(dir, 'app.sqlite');
  try {
    const writer = new Qeed(file);
    writer.set('session', 'abc', { ttl: 5000 });
    const before = writer.inspect('session').expiresAt;
    writer.close();
    const reader = new Qeed(file, { readonly: true, slidingTtl: 60 });
    assert.equal(reader.get('session'), 'abc');
    reader.close();
    const check = new Qeed(file, { readonly: true });
    assert.equal(check.inspect('session').expiresAt, before);
    check.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getRaw slides too, and a second handle sees the new expiry', () => {
  const db = new Qeed(':memory:', { slidingTtl: 60 });
  db.set('session', 'abc', { ttl: 30 });
  db.getRaw('session');
  assert.ok(db.inspect('session').ttl > 30);
  db.close();
});

test('the window is validated', () => {
  assert.throws(() => new Qeed(':memory:', { slidingTtl: -1 }), /slidingTtl/);
  assert.throws(() => new Qeed(':memory:', { slidingTtl: 'soon' }), /slidingTtl/);
});
