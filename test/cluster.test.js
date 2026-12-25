'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-cluster-'));
const sleep = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };

test('a lone node campaigns and becomes the leader', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
  const result = node.campaign();
  assert.equal(result.elected, true);
  assert.equal(result.term, 1);
  assert.equal(result.fence, 1);
  assert.equal(node.isLeader(), true);
  assert.equal(node.leader().nodeId, 'a');
  db.close();
});

test('a second node cannot take a live lease', () => {
  const db = new Qeed(':memory:');
  const first = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
  const second = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
  first.campaign();
  const result = second.campaign();
  assert.equal(result.elected, false);
  assert.equal(result.leader.nodeId, 'a');
  assert.equal(second.isLeader(), false);
  db.close();
});

test('a lease that ran out lets another node win with a higher term', () => {
  const db = new Qeed(':memory:');
  const first = db.cluster('jobs', { nodeId: 'a', lease: 150 });
  const second = db.cluster('jobs', { nodeId: 'b', lease: 150 });
  first.campaign();
  sleep(200);
  assert.equal(first.leader(), null);
  const result = second.campaign();
  assert.equal(result.elected, true);
  assert.equal(result.term, 2);
  assert.equal(result.fence, 2);
  assert.equal(second.isLeader(), true);
  assert.equal(first.isLeader(), false);
  db.close();
});

test('renew keeps the lease and leadership', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a', lease: 400 });
  node.campaign();
  sleep(250);
  assert.equal(node.renew(), true);
  sleep(250);
  assert.equal(node.isLeader(), true, 'the renewed lease should still hold');
  db.close();
});

test('renew fails once another node holds the lease', () => {
  const db = new Qeed(':memory:');
  const first = db.cluster('jobs', { nodeId: 'a', lease: 150 });
  const second = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
  first.campaign();
  sleep(200);
  second.campaign();
  assert.equal(first.renew(), false);
  assert.equal(first.isLeader(), false);
  db.close();
});

test('a leader write appends the entry and returns the result', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a' });
  node.campaign();
  const outcome = node.write(() => db.inc('count'), { kind: 'increment', payload: { key: 'count' } });
  assert.equal(outcome.index, 1);
  assert.equal(outcome.term, 1);
  assert.equal(outcome.fence, 1);
  assert.equal(outcome.result, 1);
  const entries = node.log();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'increment');
  assert.deepEqual(entries[0].payload, { key: 'count' });
  assert.equal(entries[0].nodeId, 'a');
  assert.equal(node.lastIndex(), 1);
  db.close();
});

test('a write from a node that is not the leader is refused', () => {
  const db = new Qeed(':memory:');
  const leader = db.cluster('jobs', { nodeId: 'a' });
  const other = db.cluster('jobs', { nodeId: 'b' });
  leader.campaign();
  assert.throws(() => other.write(() => 1), (error) => error.code === 'QEED_NOT_LEADER');
  db.close();
});

test('a stale fence is refused even by the node that holds the lease', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a' });
  node.campaign();
  node.campaign();
  assert.throws(() => node.write(() => 1, { fence: 1 }), (error) => {
    assert.equal(error.code, 'QEED_NOT_LEADER');
    assert.equal(error.details.current, 2);
    return true;
  });
  assert.equal(node.write(() => 2, { fence: 2 }).index, 1);
  db.close();
});

test('the log is ordered and can be paged', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a' });
  node.campaign();
  for (let index = 0; index < 5; index += 1) node.write(() => index);
  assert.deepEqual(node.log().map((entry) => entry.index), [1, 2, 3, 4, 5]);
  assert.deepEqual(node.log({ since: 3 }).map((entry) => entry.index), [4, 5]);
  assert.deepEqual(node.log({ limit: 2 }).map((entry) => entry.index), [1, 2]);
  assert.deepEqual(node.exportLog({ since: 4 }).map((entry) => entry.index), [5]);
  db.close();
});

test('a follower applies the log in order and remembers how far it got', () => {
  const source = new Qeed(':memory:');
  const leader = source.cluster('jobs', { nodeId: 'a' });
  leader.campaign();
  leader.write(() => 1, { kind: 'one' });
  leader.write(() => 2, { kind: 'two' });

  const target = new Qeed(':memory:');
  const follower = target.cluster('jobs', { nodeId: 'f' });
  const seen = [];
  const result = follower.applyLog(leader.exportLog(), (entry) => seen.push(entry.kind));
  assert.equal(result.applied, 2);
  assert.equal(result.appliedIndex, 2);
  assert.deepEqual(seen, ['one', 'two']);
  assert.deepEqual(follower.applyLog(leader.exportLog(), () => {}), { applied: 0, appliedIndex: 2 });
  source.close();
  target.close();
});

test('a follower refuses a hole in the log', () => {
  const target = new Qeed(':memory:');
  const follower = target.cluster('jobs', { nodeId: 'f' });
  assert.throws(() => follower.applyLog([{ index: 3, kind: 'x' }], () => {}), (error) => {
    assert.equal(error.code, 'QEED_CLUSTER');
    assert.deepEqual(error.details, { expected: 1, received: 3 });
    return true;
  });
  assert.equal(follower.appliedIndex(), 0);
  target.close();
});

test('members go stale when their lease runs out', () => {
  const db = new Qeed(':memory:');
  const first = db.cluster('jobs', { nodeId: 'a', lease: 150 });
  const second = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
  first.join();
  second.join();
  assert.deepEqual(first.members().map((member) => member.nodeId), ['a', 'b']);
  assert.equal(first.members().every((member) => member.alive), true);
  sleep(250);
  const members = second.members();
  assert.equal(members.find((member) => member.nodeId === 'a').alive, false);
  assert.equal(members.find((member) => member.nodeId === 'b').alive, true);
  db.close();
});

test('heartbeat keeps a member alive', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a', lease: 200 });
  node.join();
  sleep(150);
  const beat = node.heartbeat();
  assert.equal(beat.nodeId, 'a');
  assert.equal(node.members()[0].alive, true);
  db.close();
});

test('resign steps down and lets another node win straight away', () => {
  const db = new Qeed(':memory:');
  const first = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
  const second = db.cluster('jobs', { nodeId: 'b', lease: 5000 });
  first.campaign();
  assert.equal(first.resign(), true);
  assert.equal(first.leader(), null);
  const result = second.campaign();
  assert.equal(result.elected, true);
  assert.equal(result.term, 2);
  db.close();
});

test('leave removes the member and gives up leadership', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
  node.join();
  node.campaign();
  assert.equal(node.leave(), true);
  assert.deepEqual(node.members(), []);
  assert.equal(node.leader(), null);
  db.close();
});

test('two connections on one file agree on a single leader', () => {
  const dir = tmp();
  const file = path.join(dir, 'shared.sqlite');
  const left = new Qeed(file, { autoSweep: false, busyTimeout: 2000 });
  const right = new Qeed(file, { autoSweep: false, busyTimeout: 2000 });
  const a = left.cluster('jobs', { nodeId: 'a', lease: 5000 });
  const b = right.cluster('jobs', { nodeId: 'b', lease: 5000 });
  assert.equal(a.campaign().elected, true);
  assert.equal(b.campaign().elected, false);
  assert.equal(b.leader().nodeId, 'a');
  assert.equal(a.write(() => 'done').result, 'done');
  assert.equal(b.log().length, 1);
  left.close();
  right.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('leadership and the log survive a reopen', () => {
  const dir = tmp();
  const file = path.join(dir, 'cluster.sqlite');
  const first = new Qeed(file, { autoSweep: false });
  const node = first.cluster('jobs', { nodeId: 'a', lease: 60_000 });
  node.campaign();
  node.write(() => 1, { kind: 'kept' });
  first.close();

  const second = new Qeed(file, { autoSweep: false });
  const again = second.cluster('jobs', { nodeId: 'a', lease: 60_000 });
  assert.equal(again.isLeader(), true);
  assert.equal(again.lastIndex(), 1);
  assert.deepEqual(again.log().map((entry) => entry.kind), ['kept']);
  assert.equal(again.write(() => 2).index, 2);
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('status describes the node and the cluster', () => {
  const db = new Qeed(':memory:');
  const node = db.cluster('jobs', { nodeId: 'a', lease: 5000 });
  node.join();
  node.campaign();
  node.write(() => 1);
  const status = node.status();
  assert.equal(status.name, 'jobs');
  assert.equal(status.nodeId, 'a');
  assert.equal(status.leader, 'a');
  assert.equal(status.isLeader, true);
  assert.equal(status.members, 1);
  assert.equal(status.alive, 1);
  assert.equal(status.lastIndex, 1);
  assert.equal(status.logLength, 1);
  db.close();
});

test('names, node ids and leases are validated', () => {
  const db = new Qeed(':memory:');
  assert.throws(() => db.cluster(''), /Cluster name/);
  assert.throws(() => db.cluster('a/b'), /Cluster name/);
  assert.throws(() => db.cluster('jobs', { nodeId: 'has space' }), /nodeId/);
  assert.throws(() => db.cluster('jobs', { nodeId: '' }), /nodeId/);
  assert.throws(() => db.cluster('jobs', { lease: 50 }), /lease/);
  assert.throws(() => db.cluster('jobs', { lease: 1.5 }), /lease/);
  const node = db.cluster('jobs', { nodeId: 'ok' });
  assert.throws(() => node.write('not a function'), /write needs a function/);
  assert.throws(() => node.applyLog('nope', () => {}), /array of entries/);
  assert.throws(() => node.applyLog([], 'nope'), /handler function/);
  db.close();
});
