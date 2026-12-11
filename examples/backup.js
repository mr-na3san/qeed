'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Qeed = require('..');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qeed-example-'));
const file = path.join(dir, 'app.sqlite');
const db = new Qeed(file);

for (let i = 0; i < 1000; i += 1) db.set(`row:${i}`, { i, even: i % 2 === 0 });

const backup = db.backup(path.join(dir, 'app.backup.sqlite'));
console.log('backup:', backup.verified ? 'verified' : 'failed', `${backup.size} bytes in ${backup.durationMs} ms`);

const dump = db.export(path.join(dir, 'app.ndjson'));
console.log('exported:', dump.count, 'rows,', dump.bytes, 'bytes');

db.clear();
console.log('after clear:', db.stats().keys, 'keys');

const imported = db.import(path.join(dir, 'app.ndjson'));
console.log('imported:', imported.count, 'rows in', imported.durationMs, 'ms');
console.log('sample:', db.get('row:500'));

db.delete('row:500');
db.restore(backup.path);
console.log('after restore:', db.has('row:500'), db.stats().keys, 'keys');

db.close();
fs.rmSync(dir, { recursive: true, force: true });
