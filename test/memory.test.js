'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');
const { hashingEmbedder } = require('../src/managers/memory');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-memory-'));

test('the default embedder is deterministic and unit length', () => {
  const embed = hashingEmbedder({ dims: 32 });
  const first = embed('the deploy key rotates every friday');
  const second = embed('the deploy key rotates every friday');
  assert.deepEqual(Array.from(first), Array.from(second));
  assert.equal(first.length, 32);
  let norm = 0;
  for (const value of first) norm += value * value;
  assert.ok(Math.abs(Math.sqrt(norm) - 1) < 1e-6, 'vector should be normalised');
  const other = embed('lunch with Sam');
  assert.notDeepEqual(Array.from(first), Array.from(other));
  assert.equal(embed('').every((value) => value === 0), true, 'an empty string embeds to zeros');
});

test('remember stores the text, its vector and its metadata', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  const stored = memory.remember('the deploy key rotates every friday', { importance: 0.9, meta: { topic: 'ops' } });
  assert.equal(stored.created, true);
  assert.equal(stored.dims, 256);
  const record = memory.get(stored.id);
  assert.equal(record.text, 'the deploy key rotates every friday');
  assert.equal(record.importance, 0.9);
  assert.deepEqual(record.meta, { topic: 'ops' });
  assert.equal(memory.stats().items, 1);
  assert.equal(memory.stats().vectors, 1);
  db.close();
});

test('remembering the same text twice keeps one record and its creation time', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  const first = memory.remember('the same sentence');
  const second = memory.remember('the same sentence');
  assert.equal(second.created, false);
  assert.equal(first.id, second.id);
  assert.equal(memory.stats().items, 1);
  assert.equal(memory.get(first.id).createdAt, memory.get(second.id).createdAt);
  db.close();
});

test('recall finds a memory by its words', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  memory.remember('the deploy key rotates every friday', { importance: 0.9 });
  memory.remember('lunch with Sam on Tuesday about the Cairo office');
  memory.remember('Ada prefers dark mode and short replies');
  const result = memory.recall('when does the deploy key rotate', { k: 2 });
  assert.equal(result.hits.length, 2);
  assert.match(result.hits[0].text, /deploy key/);
  assert.ok(result.sources.lexical > 0, 'the lexical path should contribute');
  assert.ok(result.sources.semantic > 0, 'the semantic path should contribute');
  db.close();
});

test('recall falls back to the vector path when there is no full text index', () => {
  const db = new Qeed(':memory:');
  const memory = db.memory('notes');
  memory.remember('the deploy key rotates every friday');
  memory.remember('lunch with Sam');
  const result = memory.recall('deploy key', { k: 1 });
  assert.equal(result.sources.lexical, 0);
  assert.ok(result.sources.semantic >= 1, 'the vector path should still contribute');
  assert.match(result.hits[0].text, /deploy key/);
  db.close();
});

test('a custom reranker decides the order', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', {
    rerank: (query, candidates) => candidates.slice().sort((a, b) => a.text.length - b.text.length)
  });
  memory.remember('deploy key rotates on friday and the rotation is logged in the ops channel');
  memory.remember('deploy key rotates');
  const result = memory.recall('deploy key rotation', { k: 2 });
  assert.equal(result.hits[0].text, 'deploy key rotates');
  db.close();
});

test('importance and recency change the ranking', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  memory.remember('deploy notes for the staging cluster', { importance: 0.1 });
  memory.remember('deploy notes for the production cluster', { importance: 1 });
  const result = memory.recall('deploy notes cluster', { k: 2 });
  assert.match(result.hits[0].text, /production/);
  db.close();
});

test('a pluggable embedder receives the text and its vectors are used', () => {
  const seen = [];
  const embedder = {
    embed(text) {
      seen.push(text);
      const vector = new Array(8).fill(0);
      vector[text.includes('cairo') ? 0 : 1] = 1;
      return vector;
    }
  };
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { embedder });
  memory.remember('the office in cairo');
  memory.remember('the office in berlin');
  const result = memory.recall('cairo', { k: 1 });
  assert.ok(seen.includes('the office in cairo'), 'the embedder should have seen the text');
  assert.match(result.hits[0].text, /cairo/);
  db.close();
});

test('a pre-computed vector can be stored instead of calling the embedder', () => {
  let calls = 0;
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { embedder: () => { calls += 1; return [1, 0, 0, 0, 0, 0, 0, 0]; } });
  memory.remember('a fact with a vector from elsewhere', { vector: [0, 1, 0, 0, 0, 0, 0, 0] });
  assert.equal(calls, 0, 'the embedder should not be called when a vector is supplied');
  const result = memory.recall('a fact', { k: 1 });
  assert.equal(result.hits.length, 1);
  db.close();
});

test('recall counts as use and moves the record forward', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  const { id } = memory.remember('the deploy key rotates every friday');
  const before = memory.get(id);
  memory.recall('deploy key', { k: 1 });
  const after = memory.get(id);
  assert.equal(after.hits, 1);
  assert.ok(after.lastAccessAt >= before.lastAccessAt);
  memory.recall('deploy key', { k: 1, touch: false });
  assert.equal(memory.get(id).hits, 1, 'touch: false should not record the access');
  db.close();
});

test('forget removes the record and its vector', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes');
  const { id } = memory.remember('a fact to drop');
  assert.equal(memory.forget(id), true);
  assert.equal(memory.forget(id), false);
  assert.equal(memory.get(id), undefined);
  assert.equal(memory.stats().vectors, 0);
  db.close();
});

test('prune expires memories past their ttl', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { ttl: 50 });
  memory.remember('an old fact');
  assert.equal(memory.stats().items, 1);
  const until = Date.now() + 70;
  while (Date.now() < until) {}
  const result = memory.prune();
  assert.equal(result.expired, 1);
  assert.equal(result.kept, 0);
  db.close();
});

test('the capacity you set is enforced as memories are added', () => {
  const db = new Qeed(':memory:', { fts: true });
  const memory = db.memory('notes', { maxItems: 2 });
  memory.remember('the least important fact', { importance: 0.05 });
  memory.remember('a middling fact', { importance: 0.5 });
  memory.remember('the most important fact', { importance: 1 });
  assert.equal(memory.stats().items, 2, 'remember should apply the capacity itself');
  const kept = memory.list().map((record) => record.text);
  assert.ok(kept.includes('the most important fact'));
  assert.ok(!kept.includes('the least important fact'));
  const result = memory.prune();
  assert.equal(result.evicted, 0, 'nothing should be left to evict');
  assert.equal(result.kept, 2);
  db.close();
});

test('memories are isolated by name and namespace', () => {
  const db = new Qeed(':memory:', { fts: true });
  const first = db.memory('notes');
  const second = db.memory('other');
  first.remember('a fact in the first memory');
  second.remember('a fact in the second memory');
  assert.equal(first.stats().items, 1);
  assert.equal(second.stats().items, 1);
  const result = first.recall('a fact', { k: 5 });
  assert.equal(result.hits.length, 1);
  assert.match(result.hits[0].text, /first memory/);
  db.close();
});

test('memories survive a reopen', () => {
  const dir = tmp();
  const file = path.join(dir, 'memory.sqlite');
  const first = new Qeed(file, { autoSweep: false, fts: true });
  const memory = first.memory('notes');
  const { id } = memory.remember('a durable fact about the deploy key', { importance: 0.8 });
  first.close();

  const second = new Qeed(file, { autoSweep: false, fts: true });
  const again = second.memory('notes');
  assert.equal(again.stats().items, 1);
  assert.equal(again.get(id).text, 'a durable fact about the deploy key');
  assert.match(again.recall('deploy key', { k: 1 }).hits[0].text, /deploy key/);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('bad names, texts, options and vectors are refused', () => {
  const db = new Qeed(':memory:', { fts: true });
  assert.throws(() => db.memory(''), /Memory name/);
  assert.throws(() => db.memory('a/b'), /Memory name/);
  const memory = db.memory('notes');
  assert.throws(() => memory.remember(''), /non-empty string/);
  assert.throws(() => memory.remember(42), /non-empty string/);
  assert.throws(() => memory.remember('x', { importance: 2 }), /importance/);
  assert.throws(() => memory.remember('x', { id: '' }), /id must not be empty/);
  assert.throws(() => memory.recall(''), /non-empty query/);
  assert.throws(() => memory.recall('x', { k: 0 }), /k must be an integer/);
  assert.throws(() => db.memory('notes', { ttl: 0 }), /ttl/);
  assert.throws(() => db.memory('notes', { maxItems: 0 }), /maxItems/);
  assert.throws(() => db.memory('notes', { halfLife: 0 }), /halfLife/);
  assert.throws(() => db.memory('notes', { embedder: 42 }), /embedder/);
  assert.throws(() => db.memory('notes', { rerank: 42 }), /rerank/);
  assert.throws(() => db.memory('notes', { rerank: () => 'nope' }).recall('x'), /rerank must return an array/);
  db.close();
});
