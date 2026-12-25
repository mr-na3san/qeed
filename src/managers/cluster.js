'use strict';

const crypto = require('node:crypto');
const { ClusterError, NotLeaderError, ValidationError } = require('../core/errors');

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function validateName(value, what) {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new ValidationError(`${what} must be 1-64 characters of letters, digits, dot, colon, underscore or hyphen`);
  }
  return value;
}

class Cluster {
  constructor(store, name, options = {}) {
    this.store = store;
    this.name = validateName(name, 'Cluster name');
    this.namespace = validateName(options.namespace === undefined ? store.namespace : options.namespace, 'Cluster namespace');
    const node = options.nodeId === undefined ? crypto.randomBytes(8).toString('hex') : options.nodeId;
    this.nodeId = validateName(node, 'nodeId');
    this.lease = options.lease === undefined ? 10_000 : options.lease;
    if (!Number.isInteger(this.lease) || this.lease < 100) {
      throw new ValidationError('lease must be an integer of at least 100 milliseconds');
    }
    this.prefix = `cluster:${this.name}:`;
  }

  #key(suffix) {
    return `${this.prefix}${suffix}`;
  }

  #memberKey(nodeId) {
    return `${this.prefix}member:${nodeId}`;
  }

  #logKey(index) {
    return `${this.prefix}log:${String(index).padStart(12, '0')}`;
  }

  #read(suffix) {
    return this.store.get(this.#key(suffix), { namespace: this.namespace });
  }

  #write(suffix, value) {
    this.store.set(this.#key(suffix), value, { namespace: this.namespace });
  }

  #now() {
    return Date.now();
  }

  #record() {
    const record = this.#read('leader');
    if (!record || typeof record !== 'object') return null;
    return record;
  }

  #leaderAlive(record) {
    return Boolean(record) && typeof record.expiresAt === 'number' && record.expiresAt > this.#now();
  }

  join() {
    return this.store.transaction(() => {
      this.#write(`member:${this.nodeId}`, {
        nodeId: this.nodeId,
        lastSeen: this.#now(),
        expiresAt: this.#now() + this.lease
      });
      const record = this.#record();
      return { nodeId: this.nodeId, term: record ? record.term : 0, members: this.members() };
    });
  }

  heartbeat() {
    return this.store.transaction(() => {
      const now = this.#now();
      this.#write(`member:${this.nodeId}`, { nodeId: this.nodeId, lastSeen: now, expiresAt: now + this.lease });
      const record = this.#record();
      let leader = false;
      if (record && record.nodeId === this.nodeId && this.#leaderAlive(record)) {
        this.#write('leader', { ...record, expiresAt: now + this.lease });
        leader = true;
      }
      return { nodeId: this.nodeId, leader, term: record ? record.term : 0 };
    });
  }

  leave() {
    return this.store.transaction(() => {
      this.resign();
      const existed = this.store.delete(this.#memberKey(this.nodeId), { namespace: this.namespace });
      return existed;
    });
  }

  members() {
    const record = this.#record();
    const now = this.#now();
    const entries = this.store._rawEntries({ namespace: this.namespace, prefix: `${this.prefix}member:` });
    return entries
      .map((entry) => entry[1])
      .filter((member) => member && typeof member.nodeId === 'string')
      .map((member) => ({
        nodeId: member.nodeId,
        lastSeen: member.lastSeen,
        expiresAt: member.expiresAt,
        alive: typeof member.expiresAt === 'number' && member.expiresAt > now,
        leader: Boolean(record) && record.nodeId === member.nodeId && this.#leaderAlive(record)
      }))
      .sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
  }

  leader() {
    const record = this.#record();
    if (!this.#leaderAlive(record)) return null;
    return { nodeId: record.nodeId, term: record.term, fence: record.fence, expiresAt: record.expiresAt };
  }

  campaign() {
    return this.store.transaction(() => {
      const current = this.leader();
      if (current && current.nodeId !== this.nodeId) {
        return { elected: false, term: current.term, fence: current.fence, leader: current };
      }
      const term = this.store.inc(this.#key('term'), 1, { namespace: this.namespace });
      const record = { nodeId: this.nodeId, term, fence: term, expiresAt: this.#now() + this.lease };
      this.#write('leader', record);
      const now = this.#now();
      this.#write(`member:${this.nodeId}`, { nodeId: this.nodeId, lastSeen: now, expiresAt: now + this.lease });
      return { elected: true, term, fence: term, leader: { ...record } };
    });
  }

  renew() {
    return this.store.transaction(() => {
      const record = this.#record();
      if (!record || record.nodeId !== this.nodeId || !this.#leaderAlive(record)) return false;
      this.#write('leader', { ...record, expiresAt: this.#now() + this.lease });
      return true;
    });
  }

  resign() {
    return this.store.transaction(() => {
      const record = this.#record();
      if (!record || record.nodeId !== this.nodeId) return false;
      return this.store.delete(this.#key('leader'), { namespace: this.namespace });
    });
  }

  isLeader() {
    const record = this.#record();
    return Boolean(record) && record.nodeId === this.nodeId && this.#leaderAlive(record);
  }

  fence() {
    const leader = this.leader();
    return leader ? leader.fence : null;
  }

  write(callback, options = {}) {
    if (typeof callback !== 'function') throw new ValidationError('write needs a function');
    return this.store.transaction(() => {
      const record = this.#record();
      if (!record || record.nodeId !== this.nodeId || !this.#leaderAlive(record)) {
        throw new NotLeaderError('This node is not the leader', {
          nodeId: this.nodeId,
          leader: this.leader()
        });
      }
      if (options.fence !== undefined && options.fence !== record.fence) {
        throw new NotLeaderError('This fence is stale; another node holds the lease', {
          nodeId: this.nodeId,
          fence: options.fence,
          current: record.fence
        });
      }
      const result = callback();
      const index = this.store.inc(this.#key('index'), 1, { namespace: this.namespace });
      const entry = {
        index,
        term: record.term,
        fence: record.fence,
        nodeId: this.nodeId,
        at: this.#now(),
        kind: options.kind === undefined ? 'write' : String(options.kind).slice(0, 64),
        payload: options.payload === undefined ? null : options.payload
      };
      this.store.set(this.#logKey(index), entry, { namespace: this.namespace });
      return { index, term: entry.term, fence: entry.fence, result };
    });
  }

  log(options = {}) {
    const entries = this.store
      .entries({ namespace: this.namespace, prefix: `${this.prefix}log:` })
      .map((entry) => entry[1])
      .filter((entry) => entry && Number.isInteger(entry.index))
      .filter((entry) => options.since === undefined || entry.index > options.since)
      .sort((a, b) => a.index - b.index);
    return options.limit === undefined ? entries : entries.slice(0, options.limit);
  }

  lastIndex() {
    const stored = this.#read('index');
    return Number.isInteger(stored) ? stored : 0;
  }

  appliedIndex() {
    const stored = this.#read('applied');
    return Number.isInteger(stored) ? stored : 0;
  }

  exportLog(options = {}) {
    return this.log({ since: options.since === undefined ? 0 : options.since });
  }

  applyLog(entries, handler) {
    if (!Array.isArray(entries)) throw new ValidationError('applyLog needs an array of entries');
    if (typeof handler !== 'function') throw new ValidationError('applyLog needs a handler function');
    let expected = this.appliedIndex() + 1;
    let applied = 0;
    for (const entry of entries) {
      if (!entry || !Number.isInteger(entry.index) || entry.index < 1) {
        throw new ClusterError('Log entry index must be a positive integer', { expected });
      }
      if (entry.index < expected) continue;
      if (entry.index !== expected) {
        throw new ClusterError('Log gap: entries must arrive in order without holes', {
          expected,
          received: entry.index
        });
      }
      handler(entry);
      applied += 1;
      expected += 1;
    }
    if (applied > 0) this.#write('applied', expected - 1);
    return { applied, appliedIndex: this.appliedIndex() };
  }

  status() {
    const leader = this.leader();
    return {
      name: this.name,
      nodeId: this.nodeId,
      leader: leader ? leader.nodeId : null,
      term: leader ? leader.term : this.#read('term') || 0,
      fence: leader ? leader.fence : null,
      isLeader: Boolean(leader) && leader.nodeId === this.nodeId,
      members: this.members().length,
      alive: this.members().filter((member) => member.alive).length,
      lastIndex: this.lastIndex(),
      logLength: this.log().length
    };
  }
}

module.exports = { Cluster };
