'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('..');

const seed = (db, samples) => {
  db.statsSamples.push(...samples);
};

test('one sample is not enough, and the answer says so', () => {
  const db = new Qeed(':memory:');
  db.sampleStats();
  const projection = db.growthProjection();
  assert.equal(projection.samples, 1);
  assert.equal(projection.projectedBytes, null);
  assert.equal(projection.bytesPerDay, null);
  assert.match(projection.note, /needs at least two/);
  db.close();
});

test('a straight line is projected as a straight line', () => {
  const db = new Qeed(':memory:');
  seed(db, [{ at: 1000, bytes: 100 }, { at: 2000, bytes: 200 }, { at: 3000, bytes: 300 }]);
  const projection = db.growthProjection({ horizonMs: 1000 });
  assert.equal(projection.samples, 3);
  assert.equal(projection.bytesPerDay, 8_640_000);
  assert.equal(projection.projectedBytes, 400);
  assert.equal(projection.from, 1000);
  assert.equal(projection.to, 3000);
  db.close();
});

test('a flat history projects the size it already has', () => {
  const db = new Qeed(':memory:');
  seed(db, [{ at: 1000, bytes: 500 }, { at: 2000, bytes: 500 }]);
  const projection = db.growthProjection({ horizonMs: 60_000 });
  assert.equal(projection.bytesPerDay, 0);
  assert.equal(projection.projectedBytes, 500);
  db.close();
});

test('a shrinking history never projects a negative size', () => {
  const db = new Qeed(':memory:');
  seed(db, [{ at: 1000, bytes: 1000 }, { at: 2000, bytes: 500 }]);
  const projection = db.growthProjection({ horizonMs: 60_000 });
  assert.equal(projection.projectedBytes, 0);
  db.close();
});

test('samples that share a timestamp have no slope, and the answer says that instead of guessing', () => {
  const db = new Qeed(':memory:');
  seed(db, [{ at: 1000, bytes: 10 }, { at: 1000, bytes: 20 }]);
  const projection = db.growthProjection();
  assert.equal(projection.projectedBytes, null);
  assert.match(projection.note, /share one timestamp/);
  db.close();
});

test('the note always says it is a projection and not a promise', () => {
  const db = new Qeed(':memory:');
  seed(db, [{ at: 1000, bytes: 10 }, { at: 2000, bytes: 20 }]);
  assert.match(db.growthProjection().note, /projection from 2 samples/);
  assert.match(db.growthProjection().note, /not a promise/);
  db.close();
});

const tick = () => {
  const until = Date.now() + 3;
  while (Date.now() < until) {}
};

test('two real samples project from the size the handle has', () => {
  const db = new Qeed(':memory:');
  db.set('a', 'x'.repeat(1000));
  db.sampleStats();
  tick();
  db.set('b', 'y'.repeat(1000));
  db.sampleStats();
  const projection = db.growthProjection({ horizonMs: 24 * 60 * 60 * 1000 });
  assert.equal(projection.samples, 2);
  assert.ok(projection.projectedBytes >= db.stats().bytes);
  db.close();
});

test('the horizon is validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.growthProjection({ horizonMs: 0 }), /horizonMs/);
  assert.throws(() => db.growthProjection({ horizonMs: 'week' }), /horizonMs/);
  db.close();
});

test('the projection needs an open handle', () => {
  const db = new Qeed(':memory:');
  db.close();
  assert.throws(() => db.growthProjection(), /closed/i);
});
