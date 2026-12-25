'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { QeedError } = require('./errors');

let counter = 0;

const UNVERIFIABLE_STALE_MS = 24 * 60 * 60 * 1000;

function threadId() {
  try {
    return require('node:worker_threads').threadId;
  } catch (error) {
    return 0;
  }
}

function lockDir(file) {
  return `${file}.locks`;
}

function processStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    return fields[19] === undefined ? null : fields[19];
  } catch (error) {
    return null;
  }
}

function ownStart() {
  return processStart(process.pid);
}

function fileAge(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs;
  } catch (error) {
    return Number.POSITIVE_INFINITY;
  }
}

function alive(record, file) {
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0) return false;
  let signalled = true;
  try {
    process.kill(record.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    signalled = false;
  }
  const start = processStart(record.pid);
  const claimed = record.start === undefined || record.start === null ? null : String(record.start);
  if (start !== null && claimed !== null) return start === claimed;
  if (start !== null) return true;
  if (signalled) return true;
  const openedAt = Number(record.openedAt);
  const openedAge = Number.isFinite(openedAt) && openedAt > 0 ? Date.now() - openedAt : Number.POSITIVE_INFINITY;
  return Math.min(fileAge(file), openedAge) <= UNVERIFIABLE_STALE_MS;
}

function readRecord(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    return null;
  }
}

function entries(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    return [];
  }
}

function prune(dir, keep) {
  const live = [];
  for (const name of entries(dir)) {
    if (keep !== null && name === keep) continue;
    const full = path.join(dir, name);
    const record = readRecord(full);
    if (record !== null && alive(record, full)) {
      live.push({ name, record });
      continue;
    }
    try {
      fs.unlinkSync(full);
    } catch (error) {
      if (error.code !== 'ENOENT') live.push({ name, record: record || { pid: 0 } });
    }
  }
  return live;
}

function writeExclusive(file, record) {
  fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
}

function acquire(file) {
  const dir = lockDir(file);
  fs.mkdirSync(dir, { recursive: true });
  prune(dir, null);
  const marker = path.join(dir, 'restore.marker');
  if (fs.existsSync(marker)) {
    const record = readRecord(marker);
    if (record !== null && alive(record, marker)) {
      throw new QeedError(
        `Cannot open ${file} while another process restores it`,
        'QEED_RESTORE_IN_USE',
        { pid: record.pid }
      );
    }
  }
  counter += 1;
  const record = { pid: process.pid, start: ownStart(), openedAt: Date.now(), slot: counter, thread: threadId() };
  let name = null;
  let full = null;
  for (let attempt = 0; attempt < 5 && full === null; attempt += 1) {
    const token = crypto.randomBytes(6).toString('hex');
    const candidate = `${process.pid}-${record.start === null ? 'unknown' : record.start}-${record.thread}-${token}.holder`;
    const target = path.join(dir, candidate);
    try {
      writeExclusive(target, record);
      name = candidate;
      full = target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  if (full === null) throw new QeedError(`Cannot register a handle for ${file}`, 'QEED_LOCK');
  let released = false;
  return {
    name,
    release() {
      if (released) return false;
      released = true;
      try {
        fs.unlinkSync(full);
        return true;
      } catch (error) {
        return false;
      }
    }
  };
}

function withExclusive(file, ignore, callback) {
  const dir = lockDir(file);
  fs.mkdirSync(dir, { recursive: true });
  const live = prune(dir, ignore);
  if (live.length > 0) {
    throw new QeedError(
      `Cannot restore while another process holds ${file} open: the replace would drop its writes`,
      'QEED_RESTORE_IN_USE',
      { holders: live.map((item) => item.record.pid).filter((pid) => Number.isInteger(pid)) }
    );
  }
  const marker = path.join(dir, 'restore.marker');
  const record = { pid: process.pid, start: ownStart(), at: Date.now() };
  let created = false;
  for (let attempt = 0; attempt < 2 && !created; attempt += 1) {
    try {
      writeExclusive(marker, record);
      created = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const held = readRecord(marker);
      if (held !== null && alive(held, marker)) {
        throw new QeedError(
          `Cannot restore ${file} while another process restores it`,
          'QEED_RESTORE_IN_USE',
          { pid: held.pid }
        );
      }
      try {
        fs.unlinkSync(marker);
      } catch (unlinkError) {
        if (unlinkError.code !== 'ENOENT') throw unlinkError;
      }
    }
  }
  if (!created) {
    throw new QeedError(`Cannot restore ${file}: the restore marker is busy`, 'QEED_RESTORE_IN_USE');
  }
  try {
    return callback();
  } finally {
    try {
      fs.unlinkSync(marker);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function identity(file) {
  try {
    const stat = fs.statSync(file);
    return { dev: stat.dev, ino: stat.ino };
  } catch (error) {
    return null;
  }
}

module.exports = { acquire, withExclusive, identity, lockDir };
