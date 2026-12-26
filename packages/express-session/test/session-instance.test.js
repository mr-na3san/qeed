'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Qeed = require('@na3san/qeed');
const { QeedSessionStore } = require('..');

class Cookie {
  constructor(data) {
    this.path = '/';
    this.httpOnly = true;
    for (const key of Object.keys(data)) if (key !== 'data') this[key] = data[key];
  }

  get expires() { return this._expires; }

  set expires(value) { this._expires = value; }

  get data() {
    return { originalMaxAge: this.originalMaxAge, expires: this._expires, httpOnly: this.httpOnly, path: this.path };
  }
}

class Session {
  constructor(id, data) {
    Object.defineProperty(this, 'id', { value: id, enumerable: false });
    Object.defineProperty(this, 'req', { value: {}, enumerable: false });
    for (const key of Object.keys(data)) this[key] = key === 'cookie' ? new Cookie(data[key]) : data[key];
  }
}

const set = (store, sid, session) => new Promise((resolve, reject) => store.set(sid, session, (error) => (error ? reject(error) : resolve())));
const get = (store, sid) => new Promise((resolve, reject) => store.get(sid, (error, session) => (error ? reject(error) : resolve(session))));

test('a session instance from express-session is stored, not refused as a class instance', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedSessionStore({ db });
  const expires = new Date(Date.now() + 60000);
  const session = new Session('sid', { cookie: { originalMaxAge: 60000, expires }, user: 'ada' });

  await set(store, 'sid', session);
  const stored = await get(store, 'sid');
  assert.equal(stored.user, 'ada');
  assert.equal(stored.cookie.expires, expires.toISOString());
  assert.equal(stored.cookie.originalMaxAge, 60000);
  assert.equal(stored.req, undefined);
  db.close();
});

test('a session whose cookie has no expiry is stored without one', async () => {
  const db = new Qeed(':memory:');
  const store = new QeedSessionStore({ db });
  await set(store, 'sid', new Session('sid', { cookie: { httpOnly: true }, user: 'ada' }));
  const stored = await get(store, 'sid');
  assert.equal(stored.cookie.expires, undefined);
  assert.equal(stored.user, 'ada');
  db.close();
});
