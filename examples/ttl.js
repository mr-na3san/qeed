'use strict';

const Qeed = require('..');

const db = new Qeed(':memory:');

db.set('session:abc', { userId: 1 }, { ttl: 1000 });
db.set('config', { theme: 'dark' });

console.log('session before expiry:', db.get('session:abc'));
console.log('expiresAt:', new Date(db.set('session:def', { userId: 2 }, { ttl: 1000 }).expiresAt).toISOString());

db.on('expire', (payload) => {
  console.log('expired keys:', payload.keys.map((row) => row.key));
});

setTimeout(() => {
  console.log('session after expiry:', db.get('session:abc'));
  console.log('config still there:', db.get('config'));
  console.log('expired rows waiting for sweep:', db.stats().expired);
  console.log('swept rows:', db.database.sweep());
  db.close();
}, 1200);
