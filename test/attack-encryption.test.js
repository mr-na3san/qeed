'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const BetterSqlite3 = require('better-sqlite3');
const Qeed = require('..');

const cases = [];
function attack(name, run) {
  if (cases.some((item) => item.name === name)) throw new Error(`duplicate attack case name: ${name}`);
  cases.push({ name, run });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-attack-enc-'));
let counter = 0;

function fresh() {
  counter += 1;
  return path.join(root, `enc-${counter}.sqlite`);
}

function key32() {
  return crypto.randomBytes(32);
}

function storedValue(file, key) {
  const raw = new BetterSqlite3(file);
  try {
    const row = raw.prepare('SELECT value, codec FROM qeed WHERE key = ?').get(key);
    return row ? { value: Buffer.from(row.value), codec: row.codec } : null;
  } finally {
    raw.close();
  }
}

function rewrite(file, key, mutate) {
  const raw = new BetterSqlite3(file);
  try {
    const row = raw.prepare('SELECT value, codec FROM qeed WHERE key = ?').get(key);
    const next = mutate({ value: Buffer.from(row.value), codec: row.codec });
    raw.prepare('UPDATE qeed SET value = ?, codec = ? WHERE key = ?').run(next.value, next.codec === undefined ? row.codec : next.codec, key);
  } finally {
    raw.close();
  }
}

function refusesToRead(file, key, keyMaterial, label) {
  const db = new Qeed(file, { encryptionKey: keyMaterial });
  try {
    assert.throws(() => db.get(key), (error) => {
      assert.ok(error instanceof Qeed.QeedError, `${label}: a plain error escaped`);
      assert.ok(['QEED_DECRYPT', 'QEED_CORRUPT'].includes(error.code), `${label}: unexpected code ${error.code}`);
      return true;
    });
  } finally {
    db.close();
  }
}

const wrongKeys = [key32(), key32(), Buffer.alloc(32, 0), Buffer.alloc(32, 255)];

for (const [index, wrong] of wrongKeys.entries()) {
  attack(`a wrong key of 32 bytes cannot read an encrypted row (${index})`, () => {
    const file = fresh();
    const right = key32();
    const db = new Qeed(file, { encryptionKey: right });
    db.set('secret', 'value');
    db.close();
    refusesToRead(file, 'secret', wrong, `wrong key ${index}`);
  });
}

const truncations = [1, 2, 8, 12, 16, 20];

for (const amount of truncations) {
  attack(`a ciphertext cut by ${amount} bytes is refused, never returned as rubbish`, () => {
    const file = fresh();
    const key = key32();
    const db = new Qeed(file, { encryptionKey: key });
    db.set('secret', { card: '4111' });
    db.close();
    rewrite(file, 'secret', ({ value, codec }) => ({ value: value.subarray(0, Math.max(0, value.length - amount)), codec }));
    refusesToRead(file, 'secret', key, `truncated by ${amount}`);
  });
}

const positions = ['first', 'second', 'middle', 'last'];

for (const position of positions) {
  attack(`a flipped bit in the ${position} byte of the ciphertext is refused`, () => {
    const file = fresh();
    const key = key32();
    const db = new Qeed(file, { encryptionKey: key });
    db.set('secret', 'value');
    db.close();
    rewrite(file, 'secret', ({ value, codec }) => {
      const copy = Buffer.from(value);
      const at = position === 'first' ? 0 : position === 'second' ? 1 : position === 'middle' ? Math.floor(copy.length / 2) : copy.length - 1;
      copy[at] ^= 0xff;
      return { value: copy, codec };
    });
    refusesToRead(file, 'secret', key, `flipped ${position}`);
  });
}

for (const cut of [1, 4, 8, 16]) {
  attack(`a tag cut by ${cut} bytes is refused`, () => {
    const file = fresh();
    const key = key32();
    const db = new Qeed(file, { encryptionKey: key });
    db.set('secret', 'value');
    db.close();
    rewrite(file, 'secret', ({ value, codec }) => ({ value: value.subarray(0, Math.max(0, value.length - cut)), codec }));
    refusesToRead(file, 'secret', key, `tag cut ${cut}`);
  });
}

const codecTampering = ['none', 'aes-128-gcm', 'plain', '', 'aes-256-gcm ', 'AES-256-GCM', 'rot13'];

for (const codec of codecTampering) {
  attack(`a codec label of ${JSON.stringify(codec)} cannot make a ciphertext readable as plain text`, () => {
    const file = fresh();
    const key = key32();
    const db = new Qeed(file, { encryptionKey: key });
    db.set('secret', 'the-plain-value');
    db.close();
    rewrite(file, 'secret', ({ value }) => ({ value, codec }));
    const reader = new Qeed(file, { encryptionKey: key });
    try {
      let value = null;
      try {
        value = reader.get('secret');
      } catch (error) {
        assert.ok(error instanceof Qeed.QeedError, `codec ${JSON.stringify(codec)}: a plain error escaped`);
        assert.ok(['QEED_DECRYPT', 'QEED_CORRUPT', 'QEED_SCHEMA'].includes(error.code), `codec ${JSON.stringify(codec)}: unexpected code ${error.code}`);
        return;
      }
      assert.notEqual(value, 'the-plain-value', `codec ${JSON.stringify(codec)} exposed the plain value`);
    } finally {
      reader.close();
    }
  });
}

attack('an encrypted database opened without a key refuses the read', () => {
  const file = fresh();
  const key = key32();
  const db = new Qeed(file, { encryptionKey: key });
  db.set('secret', 'value');
  db.close();
  refusesToRead(file, 'secret', undefined, 'no key');
});

attack('a row written before the key was set stays readable, and rows written under it do not', () => {
  const file = fresh();
  const key = key32();
  const plain = new Qeed(file);
  plain.set('before', 'written-without-a-key');
  plain.close();
  const sealed = new Qeed(file, { encryptionKey: key });
  assert.equal(sealed.get('before'), 'written-without-a-key');
  sealed.set('after', 'written-with-a-key');
  sealed.close();
  const reader = new Qeed(file);
  assert.equal(reader.get('before'), 'written-without-a-key');
  assert.throws(() => reader.get('after'), (error) => error.code === 'QEED_DECRYPT');
  reader.close();
});

const badKeys = [undefined, '', 'short', 'k'.repeat(15), 'k'.repeat(17), 'k'.repeat(31), 'k'.repeat(33), 'k'.repeat(64), 0, 1, true, {}, [], Buffer.alloc(0), Buffer.alloc(31), Buffer.alloc(33)];

for (const [index, material] of badKeys.entries()) {
  attack(`an encryption key of ${String(material).slice(0, 12)} (${index}) is refused or accepted safely`, () => {
    const file = fresh();
    let db = null;
    try {
      db = new Qeed(file, { encryptionKey: material });
    } catch (error) {
      assert.ok(error instanceof Qeed.QeedError, 'a plain error escaped from the constructor');
      assert.ok(error.code.startsWith('QEED_'));
      return;
    }
    try {
      db.set('k', 'v');
      assert.equal(db.get('k'), 'v');
    } finally {
      db.close();
    }
  });
}

attack('a value encrypted under one key cannot be read with another key of the same length', () => {
  const file = fresh();
  const first = key32();
  const second = Buffer.from(first);
  second[0] ^= 0xff;
  const db = new Qeed(file, { encryptionKey: first });
  for (let index = 0; index < 20; index += 1) db.set(`k${index}`, `value-${index}`);
  db.close();
  const reader = new Qeed(file, { encryptionKey: second });
  try {
    let refused = 0;
    for (let index = 0; index < 20; index += 1) {
      try {
        reader.get(`k${index}`);
      } catch (error) {
        assert.equal(error.code, 'QEED_DECRYPT');
        refused += 1;
      }
    }
    assert.equal(refused, 20);
  } finally {
    reader.close();
  }
});

attack('twenty tampered rows are all refused', () => {
  const file = fresh();
  const key = key32();
  const db = new Qeed(file, { encryptionKey: key });
  for (let index = 0; index < 20; index += 1) db.set(`k${index}`, `value-${index}`);
  db.close();
  for (let index = 0; index < 20; index += 1) {
    rewrite(file, `k${index}`, ({ value, codec }) => {
      const copy = Buffer.from(value);
      copy[copy.length - 1] ^= 0x01;
      return { value: copy, codec };
    });
  }
  const reader = new Qeed(file, { encryptionKey: key });
  try {
    for (let index = 0; index < 20; index += 1) {
      assert.throws(() => reader.get(`k${index}`), (error) => error.code === 'QEED_DECRYPT');
    }
    const report = reader.verify();
    assert.equal(report.ok, false, 'verify did not notice twenty rows that fail to decrypt');
    assert.ok(report.problems.some((problem) => problem.type === 'codec' || problem.type === 'decrypt' || problem.type === 'unreadable'));
  } finally {
    reader.close();
  }
});

attack('an empty ciphertext is refused', () => {
  const file = fresh();
  const key = key32();
  const db = new Qeed(file, { encryptionKey: key });
  db.set('secret', 'value');
  db.close();
  rewrite(file, 'secret', ({ codec }) => ({ value: Buffer.alloc(0), codec }));
  refusesToRead(file, 'secret', key, 'empty ciphertext');
});

attack('random bytes in place of a ciphertext are refused', () => {
  const file = fresh();
  const key = key32();
  const db = new Qeed(file, { encryptionKey: key });
  db.set('secret', 'value');
  db.close();
  rewrite(file, 'secret', ({ value, codec }) => ({ value: crypto.randomBytes(value.length), codec }));
  refusesToRead(file, 'secret', key, 'random ciphertext');
});

attack('compression and encryption together still refuse a tampered row', () => {
  const file = fresh();
  const key = key32();
  const db = new Qeed(file, { encryptionKey: key, compression: 'auto', compressAbove: 1 });
  db.set('secret', 'x'.repeat(5000));
  db.close();
  rewrite(file, 'secret', ({ value, codec }) => {
    const copy = Buffer.from(value);
    copy[Math.floor(copy.length / 2)] ^= 0x10;
    return { value: copy, codec };
  });
  refusesToRead(file, 'secret', key, 'tampered compressed ciphertext');
});

test('the encryption attack cases behave as expected', async (t) => {
  let failed = 0;
  const failures = [];
  for (const entry of cases) {
    try {
      await entry.run();
    } catch (error) {
      failed += 1;
      failures.push(`${entry.name}: ${error.message.split('\n')[0]}`);
    }
  }
  if (failures.length > 0) {
    t.diagnostic(`${failed} of ${cases.length} encryption attack cases failed`);
    for (const failure of failures.slice(0, 25)) t.diagnostic(failure);
  }
  assert.equal(failed, 0, `${failed} encryption attack cases failed`);
  assert.ok(cases.length >= 45, `only ${cases.length} encryption attack cases ran`);
  t.diagnostic(`encryption attack suite: ${cases.length} distinct cases`);
  fs.rmSync(root, { recursive: true, force: true });
});
