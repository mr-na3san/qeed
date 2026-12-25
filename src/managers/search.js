'use strict';

const { SearchError, ValidationError } = require('../core/errors');

const MAX_TERMS = 32;
const MAX_TERM_LENGTH = 64;

function tokenize(text) {
  const terms = [];
  const matches = String(text).match(/[\p{L}\p{N}_]+/gu);
  if (matches === null) return terms;
  for (const term of matches) {
    if (term.length > MAX_TERM_LENGTH) throw new SearchError(`Search terms are limited to ${MAX_TERM_LENGTH} characters`);
    terms.push(term.toLowerCase());
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

function buildMatch(text) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new ValidationError('search needs a non-empty query string');
  }
  const terms = tokenize(text);
  if (terms.length === 0) throw new ValidationError('search query has no searchable terms');
  return terms.map((term) => `"${term}"`).join(' AND ');
}

function highlight(text) {
  if (typeof text !== 'string') return text;
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return escaped.replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
}

class Search {
  constructor(database, options) {
    this.database = database;
    this.enabled = options.fts === true;
  }

  get available() {
    return this.database.features.fts === true;
  }

  index(namespace, key, text) {
    if (!this.enabled || !this.available) return;
    const statements = this.database.statements;
    statements.ftsDelete.run(namespace, key);
    if (typeof text === 'string' && text.length > 0) statements.ftsInsert.run(namespace, key, text);
  }

  remove(namespace, key) {
    if (!this.enabled || !this.available) return;
    this.database.statements.ftsDelete.run(namespace, key);
  }

  search(text, options = {}) {
    if (!this.available) throw new SearchError('This database has no full text index; open it writable once to migrate it');
    if (!this.enabled) throw new SearchError('Full text search is off for this handle; open it with { fts: true }');
    const match = buildMatch(text);
    const limit = options.limit === undefined ? 20 : options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new ValidationError('search limit must be an integer between 1 and 1000');
    }
    const offset = options.offset === undefined ? 0 : options.offset;
    if (!Number.isInteger(offset) || offset < 0) throw new ValidationError('search offset must be a non-negative integer');
    const namespace = options.namespace === undefined ? null : options.namespace;
    const sql = namespace === null
      ? `SELECT namespace, key, bm25(qeed_fts) AS score, snippet(qeed_fts, 2, char(1), char(2), '…', 12) AS snippet
         FROM qeed_fts WHERE qeed_fts MATCH ? ORDER BY score, key LIMIT ? OFFSET ?`
      : `SELECT namespace, key, bm25(qeed_fts) AS score, snippet(qeed_fts, 2, char(1), char(2), '…', 12) AS snippet
         FROM qeed_fts WHERE qeed_fts MATCH ? AND namespace = ? ORDER BY score, key LIMIT ? OFFSET ?`;
    const params = namespace === null ? [match, limit, offset] : [match, namespace, limit, offset];
    return this.database.guard(() => this.database.db.prepare(sql).all(...params)).map((row) => ({
      namespace: row.namespace,
      key: row.key,
      score: row.score,
      snippet: highlight(row.snippet)
    }));
  }

  count() {
    if (!this.available) return 0;
    return this.database.guard(() => this.database.statements.ftsCount.get()).count;
  }

  clear() {
    if (!this.available) return 0;
    return this.database.guard(() => this.database.statements.ftsClear.run()).changes;
  }
}

module.exports = { Search, tokenize, buildMatch };
