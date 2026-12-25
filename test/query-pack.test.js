'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const seed = () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  for (let index = 1; index <= 12; index += 1) {
    const padded = String(index).padStart(2, '0');
    db.set(`user:${padded}`, {
      age: index,
      name: `user${index}`,
      tags: index % 2 === 0 ? ['even', 'num'] : ['odd'],
      team: index <= 6 ? 'a' : 'b'
    });
  }
  return db;
};

test('whereBetween filters a numeric range', () => {
  const db = seed();
  assert.equal(db.query().whereBetween('age', 3, 5).count(), 3);
  assert.deepEqual(db.query().whereBetween('age', 3, 5).pluck('age').get().sort(), [3, 4, 5]);
  db.close();
});

test('whereBetween turns Date bounds into timestamps', () => {
  const db = seed();
  const before = new Date(Date.now() - 60_000);
  const after = new Date(Date.now() + 60_000);
  assert.equal(db.query().whereBetween('createdAt', before, after).count(), 12);
  assert.equal(db.query().whereBetween('createdAt', after, new Date(Date.now() + 120_000)).count(), 0);
  db.close();
});

test('after starts a keyset cursor', () => {
  const db = seed();
  assert.deepEqual(db.query().after('user:10').limit(3).get().map((row) => row.key), ['user:11', 'user:12']);
  assert.equal(db.query().after('user:12').count(), 0);
  assert.throws(() => db.query().after(''), /after needs a key/);
  db.close();
});

test('namespaces queries more than one namespace', () => {
  const db = new Qeed(':memory:', { namespace: 'app' });
  db.set('a', 1);
  db.set('b', 2, { namespace: 'other' });
  db.set('c', 3, { namespace: 'third' });
  assert.equal(db.query().namespaces(['app', 'other']).count(), 2);
  assert.deepEqual(db.query().namespaces(['app', 'other']).keys ? [] : db.query().namespaces(['app', 'other']).get().map((row) => row.key), ['a', 'b']);
  assert.throws(() => db.query().namespaces([]), /non-empty array/);
  db.close();
});

test('whereType separates buffers from json', () => {
  const db = new Qeed(':memory:');
  db.set('blob', Buffer.from('raw'));
  db.set('text', 'plain');
  db.set('object', { a: 1 });
  assert.deepEqual(db.query().whereType('buffer').get().map((row) => row.key), ['blob']);
  assert.deepEqual(db.query().whereType('json').get().map((row) => row.key), ['object', 'text']);
  db.close();
});

test('whereMeta reads a meta field', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { meta: { tier: 'gold', region: { city: 'cairo' } } });
  db.set('b', 2, { meta: { tier: 'silver' } });
  db.set('c', 3);
  assert.deepEqual(db.query().whereMeta('tier', 'eq', 'gold').get().map((row) => row.key), ['a']);
  assert.deepEqual(db.query().whereMeta('region.city', 'eq', 'cairo').get().map((row) => row.key), ['a']);
  assert.equal(db.query().whereMeta('tier', 'isNull').count(), 1);
  db.close();
});

test('string operators match on a substring, prefix and suffix', () => {
  const db = seed();
  assert.equal(db.query().where('name', 'contains', 'user1').count(), 4);
  assert.equal(db.query().where('name', 'startsWith', 'user1').count(), 4);
  assert.equal(db.query().where('name', 'endsWith', '2').count(), 2);
  assert.throws(() => db.query().where('name', 'contains', ''), /non-empty string/);
  db.close();
});

test('string operators escape wildcards in the pattern', () => {
  const db = new Qeed(':memory:');
  db.set('a', { name: '100%' });
  db.set('b', { name: '100x' });
  db.set('c', { name: 'a_b' });
  db.set('d', { name: 'axb' });
  assert.deepEqual(db.query().where('name', 'contains', '100%').get().map((row) => row.key), ['a']);
  assert.deepEqual(db.query().where('name', 'contains', 'a_b').get().map((row) => row.key), ['c']);
  db.close();
});

test('has matches a member of an array', () => {
  const db = seed();
  assert.equal(db.query().where('tags', 'has', 'even').count(), 6);
  assert.equal(db.query().where('tags', 'has', 'nope').count(), 0);
  db.close();
});

test('whereText matches anywhere in the stored value', () => {
  const db = new Qeed(':memory:');
  db.set('a', { note: 'hello world' });
  db.set('b', { note: 'goodbye' });
  assert.deepEqual(db.query().whereText('hello').get().map((row) => row.key), ['a']);
  assert.throws(() => db.query().whereText(''), /non-empty string/);
  db.close();
});

test('aggregate reports count, sum, avg, min and max', () => {
  const db = seed();
  const all = db.query().aggregate('age');
  assert.deepEqual(all, { count: 12, sum: 78, avg: 6.5, min: 1, max: 12 });
  const half = db.query().where('team', 'eq', 'a').aggregate('age');
  assert.deepEqual(half, { count: 6, sum: 21, avg: 3.5, min: 1, max: 6 });
  db.close();
});

test('aggregate ignores values that are not numbers', () => {
  const db = new Qeed(':memory:');
  db.set('a', { score: 10 });
  db.set('b', { score: 'nope' });
  db.set('c', { score: 20 });
  db.set('d', { other: 1 });
  const result = db.query().aggregate('score');
  assert.equal(result.count, 4);
  assert.equal(result.sum, 30);
  assert.equal(result.avg, 15);
  assert.equal(result.min, 10);
  assert.equal(result.max, 20);
  db.close();
});

test('aggregate over nothing returns a null average', () => {
  const db = seed();
  const result = db.query().where('age', 'gt', 100).aggregate('age');
  assert.deepEqual(result, { count: 0, sum: 0, avg: null, min: null, max: null });
  assert.equal(db.query().sum('age'), 78);
  assert.equal(db.query().avg('age'), 6.5);
  assert.equal(db.query().min('age'), 1);
  assert.equal(db.query().max('age'), 12);
  db.close();
});

test('groupBy counts each value and sorts by count', () => {
  const db = seed();
  assert.deepEqual(db.query().groupBy('team'), [{ value: 'a', count: 6 }, { value: 'b', count: 6 }]);
  const top = db.query().groupBy('team', { limit: 1 });
  assert.equal(top.length, 1);
  assert.deepEqual(db.query().groupBy('team', { minCount: 7 }), []);
  db.close();
});

test('groupBy keeps missing values apart from the value null', () => {
  const db = new Qeed(':memory:');
  db.set('a', { flag: null });
  db.set('b', { other: 1 });
  const groups = db.query().groupBy('flag');
  assert.equal(groups.length, 2);
  const nullGroup = groups.find((entry) => entry.value === null);
  assert.equal(nullGroup.count, 1);
  db.close();
});

test('distinct and countDistinct report unique values', () => {
  const db = seed();
  assert.deepEqual(db.query().distinct('team').sort(), ['a', 'b']);
  assert.equal(db.query().countDistinct('team'), 2);
  assert.equal(db.query().countDistinct('age'), 12);
  db.close();
});

test('explain returns a query plan', () => {
  const db = seed();
  const plan = db.query().where('age', 'gt', 5).explain();
  assert.ok(Array.isArray(plan));
  assert.ok(plan.length > 0);
  assert.ok(Object.keys(plan[0]).some((key) => key.toLowerCase().includes('detail')));
  db.close();
});

test('map transforms rows and each walks them', () => {
  const db = seed();
  const keys = db.query().limit(3).map((row) => row.key);
  assert.deepEqual(keys, ['user:01', 'user:02', 'user:03']);
  const seen = [];
  const count = db.query().each((row, index) => seen.push([index, row.key]));
  assert.equal(count, 12);
  assert.deepEqual(seen[0], [0, 'user:01']);
  assert.throws(() => db.query().map('nope'), /map needs a function/);
  assert.throws(() => db.query().each(null), /each needs a function/);
  db.close();
});

test('each pages past the internal page size', () => {
  const db = new Qeed(':memory:');
  for (let index = 0; index < 2_500; index += 1) db.set(`k:${String(index).padStart(5, '0')}`, index);
  let seen = 0;
  db.query().limit(10_000).each(() => { seen += 1; });
  assert.equal(seen, 2_500);
  db.close();
});

test('sample returns at most the requested number of rows', () => {
  const db = seed();
  assert.equal(db.query().sample(4).length, 4);
  assert.equal(db.query().sample(100).length, 12);
  assert.throws(() => db.query().sample(0), /sample must be an integer/);
  db.close();
});

test('nulls orders a sort with missing values first or last', () => {
  const db = new Qeed(':memory:');
  db.set('a', 1, { ttl: 60_000 });
  db.set('b', 2);
  const last = db.query().sort('expiresAt', 'asc').nulls('last').get().map((row) => row.key);
  const first = db.query().sort('expiresAt', 'asc').nulls('first').get().map((row) => row.key);
  assert.deepEqual(last, ['a', 'b']);
  assert.deepEqual(first, ['b', 'a']);
  assert.throws(() => db.query().nulls('first'), /needs a sort/);
  assert.throws(() => db.query().sort('key').nulls('middle'), /takes "first" or "last"/);
  db.close();
});

test('updateAll patches every matched row in one transaction', () => {
  const db = seed();
  assert.equal(db.query().where('team', 'eq', 'a').updateAll({ seen: true }), 6);
  assert.equal(db.query().where('seen', 'eq', true).count(), 6);
  assert.deepEqual(db.get('user:01').seen, true);
  assert.equal(db.get('user:07').seen, undefined);
  db.close();
});

test('updateAll takes a function and skips a row that returns undefined', () => {
  const db = seed();
  const updated = db.query().where('team', 'eq', 'b').updateAll((value, key) => (key === 'user:07' ? undefined : { ...value, bumped: true }));
  assert.equal(updated, 5);
  assert.equal(db.get('user:07').bumped, undefined);
  assert.equal(db.get('user:08').bumped, true);
  db.close();
});

test('updateAll rolls back when a write fails', () => {
  const db = seed();
  assert.throws(() => db.query().updateAll((value, key) => {
    if (key === 'user:05') throw new Error('stop');
    return { touched: true };
  }));
  assert.equal(db.query().where('touched', 'eq', true).count(), 0);
  db.close();
});

test('deleteAll removes every matched row', () => {
  const db = seed();
  assert.equal(db.query().where('team', 'eq', 'a').deleteAll(), 6);
  assert.equal(db.query().count(), 6);
  assert.equal(db.query().where('team', 'eq', 'a').deleteAll(), 0);
  db.close();
});

test('a projection can reach into an array by index', () => {
  const db = seed();
  const row = db.query().where('key', 'eq', 'user:02').select('tags.0', 'tags.1').first();
  assert.deepEqual(row, { key: 'user:02', 'tags.0': 'even', 'tags.1': 'num' });
  db.close();
});

test('the new builder methods refuse a closed handle', () => {
  const db = seed();
  db.close();
  assert.throws(() => db.query().aggregate('age'));
  assert.throws(() => db.query().groupBy('team'));
  assert.throws(() => db.query().explain());
  assert.throws(() => db.query().each(() => {}));
  assert.throws(() => db.query().updateAll({ a: 1 }));
  assert.throws(() => db.query().deleteAll());
  assert.throws(() => db.query().sample(2));
});

test('field paths that are not identifiers are refused', () => {
  const db = seed();
  assert.throws(() => db.query().select('a b'), /dot separated/);
  assert.throws(() => db.query().sort('a..b'), /dot separated/);
  assert.throws(() => db.query().aggregate(''), /dot separated/);
  db.close();
});
