'use strict';

const Qeed = require('@na3san/qeed');

function openStore(file = 'notes.sqlite') {
  const db = new Qeed(file, { namespace: 'notes', changeLog: true });
  return {
    db,
    add(note) {
      if (typeof note !== 'object' || note === null || typeof note.text !== 'string' || note.text.trim() === '') {
        throw new Error('a note needs text');
      }
      const id = `note:${db.inc('counter')}`;
      db.set(id, { text: note.text.trim(), done: false, createdAt: Date.now() });
      return id;
    },
    list(options = {}) {
      const query = db.query().prefix('note:').sort('createdAt', 'desc').limit(options.limit ?? 50);
      if (options.openOnly) query.where('done', 'eq', false);
      return query.get().map((row) => ({ id: row.key, ...row.value }));
    },
    complete(id) {
      const note = db.get(id);
      if (note === undefined) return false;
      db.set(id, { ...note, done: true });
      return true;
    },
    remove(id) {
      return db.delete(id);
    },
    close() {
      db.close();
    }
  };
}

module.exports = { openStore };
