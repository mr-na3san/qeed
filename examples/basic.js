'use strict';

const Qeed = require('..');

const db = new Qeed('basic.sqlite', { namespace: 'app' });

db.set('user:1', { name: 'Ada Lovelace', email: 'ada@example.com', visits: 0 });
db.set('user:2', { name: 'Grace Hopper', email: 'grace@example.com', visits: 0 });

console.log('read back:', db.get('user:1'));
console.log('exists:', db.has('user:2'));

db.merge('user:1', { visits: 1, lastSeen: new Date('2026-01-01').toISOString() });
db.inc('counters:visits');

console.log('after merge:', db.get('user:1'));
console.log('keys:', db.keys());
console.log('entries:', db.entries({ prefix: 'user:' }).length, 'users');
console.log('stats:', db.stats({ namespace: 'app' }).keys, 'keys');
console.log('visit counter:', db.get('counters:visits'));

db.delete('user:2');
console.log('after delete:', db.keys());

db.close();
