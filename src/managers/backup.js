'use strict';

const fs = require('node:fs');
const path = require('node:path');
const BetterSqlite3 = require('better-sqlite3');
const { BackupError } = require('../core/errors');

function inspect(file) {
  if (!fs.existsSync(file)) throw new BackupError('Backup source file was not found');
  let handle;
  try {
    handle = new BetterSqlite3(file, { readonly: true, fileMustExist: true });
    const integrity = handle.pragma('integrity_check');
    const result = Array.isArray(integrity) ? integrity[0]?.integrity_check : undefined;
    if (result !== 'ok') throw new BackupError('Backup failed its integrity check');
    const table = handle
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'qeed'")
      .get();
    if (!table) throw new BackupError('Backup does not contain a Qeed table');
    const version = handle.prepare("SELECT value FROM qeed_meta WHERE name = 'schema_version'").get();
    return { version: version ? Number(version.value) : 0, size: fs.statSync(file).size };
  } catch (error) {
    if (error instanceof BackupError) throw error;
    const code = error && error.code ? String(error.code) : '';
    const reason = code === 'SQLITE_NOTADB' ? 'not-a-database' : code === 'SQLITE_CANTOPEN' ? 'unavailable' : 'unreadable';
    throw new BackupError('Backup could not be opened or verified', { reason });
  } finally {
    if (handle && handle.open) handle.close();
  }
}

class Backup {
  constructor(database) {
    this.database = database;
  }

  create(destination, options = {}) {
    if (typeof destination !== 'string' || destination.length === 0) {
      throw new BackupError('Backup destination must be a file path');
    }
    if (this.database.file === ':memory:') {
      throw new BackupError('In-memory databases cannot be backed up to a file');
    }
    const target = path.resolve(destination);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) {
        if (fs.statSync(target).isDirectory()) throw new BackupError('Backup destination is a directory');
        if (!options.overwrite) throw new BackupError('Backup destination already exists');
        fs.rmSync(target, { force: true });
      }
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError('Backup destination could not be prepared');
    }
    const started = Date.now();
    try {
      this.database.db.prepare('VACUUM INTO ?').run(target);
    } catch (error) {
      try {
        fs.rmSync(target, { force: true });
      } catch {
        throw new BackupError('Backup could not be written and the partial file could not be removed', { reason: 'write-failed' });
      }
      throw new BackupError('Backup could not be written', { reason: 'write-failed' });
    }
    let info;
    try {
      info = inspect(target);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    return {
      path: target,
      size: info.size,
      schemaVersion: info.version,
      durationMs: Date.now() - started,
      verified: true
    };
  }

  restore(source) {
    if (typeof source !== 'string' || source.length === 0) {
      throw new BackupError('Restore source must be a file path');
    }
    if (this.database.file === ':memory:') {
      throw new BackupError('In-memory databases cannot be restored from a file');
    }
    const from = path.resolve(source);
    inspect(from);
    const target = this.database.file;
    const staging = `${target}.restore-${process.pid}`;
    try {
      fs.copyFileSync(from, staging);
    } catch {
      throw new BackupError('Restore source could not be read', { reason: 'unreadable' });
    }
    this.database.close();
    const aside = `${target}.replaced-${process.pid}`;
    const existed = fs.existsSync(target);
    try {
      if (existed) fs.renameSync(target, aside);
      fs.renameSync(staging, target);
      for (const suffix of ['-wal', '-shm']) fs.rmSync(`${target}${suffix}`, { force: true });
      this.database.reopen(target);
    } catch (error) {
      try { fs.rmSync(staging, { force: true }); } catch {  }
      if (existed) {
        try { if (fs.existsSync(aside)) fs.renameSync(aside, target); } catch {  }
        try { this.database.reopen(target); } catch {  }
      }
      throw new BackupError('Restore could not be completed', { reason: 'write-failed' });
    }
    if (existed) {
      try { fs.rmSync(aside, { force: true }); } catch {  }
    }
    fs.rmSync(staging, { force: true });
    return { path: target, size: fs.statSync(target).size, verified: true };
  }
}

module.exports = { Backup };
