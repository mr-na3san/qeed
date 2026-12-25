'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function forAll(name, generate, property, options = {}) {
  const runs = options.runs ?? 25;
  const next = random(options.seed ?? 0x5eed);
  for (let run = 0; run < runs; run += 1) {
    const value = generate(next, run);
    let failure = null;
    try {
      property(value);
    } catch (error) {
      failure = error;
    }
    if (failure === null) continue;
    const smaller = options.shrink === undefined ? value : options.shrink(value);
    let report = `${name} failed on case ${run}: ${JSON.stringify(smaller)}`;
    if (options.shrink !== undefined) {
      let current = value;
      for (const candidate of options.shrink(value)) {
        try {
          property(candidate);
        } catch {
          current = candidate;
          report = `${name} failed on shrunk case: ${JSON.stringify(current)}`;
          break;
        }
      }
    }
    assert.fail(`${report}: ${failure.message}`);
  }
}

const values = [1, 0, -1, 3.5, '', 'text', true, false, null, [1, 2], { a: 1 }, { nested: { b: [true, null] } }, 'a'.repeat(200)];

test('whatever is written comes back, or the case shrinks to something that does not', () => {
  forAll(
    'set then get',
    (next) => ({ key: `k${Math.floor(next() * 50)}`, value: values[Math.floor(next() * values.length)] }),
    ({ key, value }) => {
      const db = new Qeed(':memory:');
      try {
        db.set(key, value);
        assert.deepEqual(db.get(key), value);
        assert.equal(db.has(key), true);
      } finally {
        db.close();
      }
    },
    { runs: 40 }
  );
});

test('mset leaves the same state as the same writes one by one', () => {
  forAll(
    'mset matches set',
    (next) => {
      const pairs = [];
      const count = 1 + Math.floor(next() * 6);
      for (let index = 0; index < count; index += 1) pairs.push([`k${Math.floor(next() * 5)}`, values[Math.floor(next() * values.length)]]);
      return pairs;
    },
    (pairs) => {
      const batched = new Qeed(':memory:');
      const single = new Qeed(':memory:');
      try {
        batched.mset(pairs);
        for (const [key, value] of pairs) single.set(key, value);
        assert.deepEqual(batched.keys(), single.keys());
        for (const key of single.keys()) assert.deepEqual(batched.get(key), single.get(key));
      } finally {
        batched.close();
        single.close();
      }
    },
    { runs: 25 }
  );
});

test('delete leaves nothing behind and can be repeated safely', () => {
  forAll(
    'delete',
    (next) => ({ key: `k${Math.floor(next() * 8)}`, first: values[Math.floor(next() * values.length)], second: values[Math.floor(next() * values.length)] }),
    ({ key, first, second }) => {
      const db = new Qeed(':memory:');
      try {
        db.set(key, first);
        db.set(key, second);
        assert.equal(db.delete(key), true);
        assert.equal(db.delete(key), false);
        assert.equal(db.get(key), undefined);
        assert.equal(db.has(key), false);
      } finally {
        db.close();
      }
    }
  );
});

test('inc is additive over any sequence of integers', () => {
  forAll(
    'inc',
    (next) => {
      const steps = [];
      const count = 1 + Math.floor(next() * 5);
      for (let index = 0; index < count; index += 1) steps.push(Math.floor(next() * 200) - 100);
      return steps;
    },
    (steps) => {
      const db = new Qeed(':memory:');
      try {
        db.set('counter', 0);
        let expected = 0;
        for (const step of steps) {
          expected += step;
          assert.equal(db.inc('counter', step), expected);
        }
        assert.equal(db.get('counter'), expected);
      } finally {
        db.close();
      }
    }
  );
});

test('a query filter agrees with the same predicate in javascript', () => {
  forAll(
    'query agrees with filter',
    (next) => {
      const rows = [];
      const count = 1 + Math.floor(next() * 8);
      for (let index = 0; index < count; index += 1) rows.push({ n: Math.floor(next() * 20), flag: next() > 0.5 });
      return rows;
    },
    (rows) => {
      const db = new Qeed(':memory:');
      try {
        rows.forEach((row, index) => db.set(`k${index}`, row));
        const threshold = 10;
        const inJavascript = rows.filter((row) => row.n >= threshold && row.flag).length;
        const inQuery = db.query().where('n', 'gte', threshold).where('flag', 'eq', true).count();
        assert.equal(inQuery, inJavascript);
      } finally {
        db.close();
      }
    }
  );
});

test('an export and an import round trip any database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-property-'));
  try {
    forAll(
      'export then import',
      (next, run) => {
        const rows = [];
        const count = 1 + Math.floor(next() * 6);
        for (let index = 0; index < count; index += 1) rows.push([`k${index}`, values[Math.floor(next() * values.length)]]);
        return { rows, file: path.join(dir, `dump-${run}.ndjson`) };
      },
      ({ rows, file }) => {
        const source = new Qeed(':memory:');
        const target = new Qeed(':memory:');
        try {
          source.mset(rows);
          source.export(file);
          const report = target.import(file);
          assert.equal(report.verified, true);
          for (const [key, value] of rows) assert.deepEqual(target.get(key), value);
          assert.equal(target.stats().keys, source.stats().keys);
        } finally {
          source.close();
          target.close();
        }
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('namespaces stay apart for the same key', () => {
  forAll(
    'namespace isolation',
    (next) => ({ left: values[Math.floor(next() * values.length)], right: values[Math.floor(next() * values.length)] }),
    ({ left, right }) => {
      const db = new Qeed(':memory:');
      try {
        db.set('shared', left, { namespace: 'one' });
        db.set('shared', right, { namespace: 'two' });
        assert.deepEqual(db.get('shared', { namespace: 'one' }), left);
        assert.deepEqual(db.get('shared', { namespace: 'two' }), right);
        assert.equal(db.get('shared'), undefined);
      } finally {
        db.close();
      }
    }
  );
});

test('the shrinker turns a failing case into a smaller failing case', () => {
  const attempts = [];
  assert.throws(
    () => forAll(
      'shrinker',
      () => [3, 1, 2],
      (value) => {
        attempts.push(value);
        assert.ok(!value.includes(1), 'the case contains a 1');
      },
      { shrink: (value) => value.filter((item) => item !== 1).concat([[1]]) }
    ),
    (error) => {
      assert.match(error.message, /shrunk/);
      return true;
    }
  );
  assert.ok(attempts.length > 1, 'the shrinker never tried a smaller case');
});
