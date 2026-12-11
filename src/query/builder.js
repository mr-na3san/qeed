'use strict';

const { QueryError, QeedError, InvalidValueError } = require('../core/errors');
const { deserialize } = require('../core/serializer');
const { getPath, isPlainObject } = require('../core/values');
const { validateField, validateInteger, validateNamespace, validatePattern } = require('../core/validator');
const { escapeGlob } = require('../core/database');

const OPERATORS = {
  eq: '=',
  ne: 'IS NOT',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<='
};

const ALIASES = {
  '=': 'eq',
  '==': 'eq',
  '!=': 'ne',
  '<>': 'ne',
  '>': 'gt',
  '>=': 'gte',
  '<': 'lt',
  '<=': 'lte'
};

const COLUMN_FIELDS = Object.assign(Object.create(null), {
  key: 'key',
  namespace: 'namespace',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  expiresAt: 'expires_at',
  meta: 'meta'
});

const MAX_LIMIT = 10_000;
const MAX_IN_VALUES = 30_000;

function hasColumn(field) {
  return typeof field === 'string' && Object.prototype.hasOwnProperty.call(COLUMN_FIELDS, field);
}

function jsonPath(field) {
  return `$."${field.split('.').join('"."')}"`;
}

class QueryBuilder {
  constructor(database, namespace, options = {}) {
    this.database = database;
    this.namespace = namespace;
    this.groups = [];
    this.prefixValue = null;
    this.sorts = [];
    this.limitValue = options.limit === undefined ? 100 : options.limit;
    this.offsetValue = 0;
    this.selection = null;
    this.pluckField = null;
  }

  where(field, operator, value) {
    return this.#add('where', field, operator, value);
  }

  orWhere(field, operator, value) {
    return this.#add('or', field, operator, value);
  }

  prefix(value) {
    this.prefixValue = validatePattern(value);
    return this;
  }

  sort(field, direction = 'asc') {
    const name = hasColumn(field) ? field : validateField(field);
    const dir = String(direction).toLowerCase();
    if (dir !== 'asc' && dir !== 'desc') throw new QueryError('Sort direction must be "asc" or "desc"');
    this.sorts.push({ field: name, dir: dir.toUpperCase() });
    return this;
  }

  limit(value) {
    this.limitValue = validateInteger(value, 'limit', { min: 1, max: MAX_LIMIT });
    return this;
  }

  offset(value) {
    this.offsetValue = validateInteger(value, 'offset', { min: 0 });
    return this;
  }

  select(...fields) {
    const list = fields.flat();
    if (list.length === 0) throw new QueryError('select requires at least one field');
    this.selection = list.map((field) => validateField(field));
    return this;
  }

  pluck(field) {
    this.pluckField = validateField(field);
    return this;
  }

  #add(connective, field, operator, value) {
    if (value === undefined && !isOperatorToken(operator)) {
      value = operator;
      operator = 'eq';
    }
    const name = hasColumn(field) ? field : validateField(field);
    const op = normalizeOperator(operator);
    const args = normalizeValue(op, value);
    if (connective === 'or' || this.groups.length === 0) {
      this.groups.push([]);
    }
    this.groups[this.groups.length - 1].push({ field: name, op, args });
    return this;
  }

  #expression(field) {
    if (hasColumn(field)) return COLUMN_FIELDS[field];
    return `(CASE WHEN type = 'json' THEN json_extract(CAST(value AS TEXT), '${jsonPath(field)}') END)`;
  }

  #conditions(now) {
    const clauses = [];
    const params = [];
    clauses.push('namespace = ?');
    params.push(this.namespace);
    clauses.push('(expires_at IS NULL OR expires_at > ?)');
    params.push(now);
    if (this.prefixValue !== null) {
      clauses.push('key GLOB ?');
      params.push(`${escapeGlob(this.prefixValue)}*`);
    }
    if (this.groups.length > 0) {
      const groupSql = this.groups.map((group) => {
        const parts = group.map((condition) => {
          const expr = this.#expression(condition.field);
          const { op, args } = condition;
          if (op === 'isNull') return `${expr} IS NULL`;
          if (op === 'notNull') return `${expr} IS NOT NULL`;
          if (op === 'in') {
            params.push(...args);
            return `${expr} IN (${args.map(() => '?').join(', ')})`;
          }
          if (op === 'between') {
            params.push(args[0], args[1]);
            return `${expr} BETWEEN ? AND ?`;
          }
          if (op === 'like') {
            params.push(args[0]);
            return `${expr} LIKE ? ESCAPE '\\'`;
          }
          params.push(args[0]);
          return `${expr} ${OPERATORS[op]} ?`;
        });
        return `(${parts.join(' AND ')})`;
      });
      clauses.push(`(${groupSql.join(' OR ')})`);
    }
    return { sql: clauses.join(' AND '), params };
  }

  #order() {
    const parts = [];
    for (const sort of this.sorts) {
      parts.push(`${this.#expression(sort.field)} ${sort.dir}`);
    }
    parts.push('key ASC');
    return `ORDER BY ${parts.join(', ')}`;
  }

  #rows(limit = this.limitValue) {
    this.#assertOpen();
    const { sql, params } = this.#conditions(Date.now());
    const rows = this.database.guard(() => {
      const prepared = this.database.db.prepare(
        `SELECT key, value, type, meta, created_at, updated_at, expires_at FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`
      );
      return prepared.all(...params, limit, this.offsetValue);
    });
    return rows.map((row) => this.#project(row));
  }

  #assertOpen() {
    if (!this.database.db || !this.database.db.open) {
      throw new QeedError('Database is closed', 'QEED_CLOSED');
    }
  }

  #project(row) {
    const value = deserialize(row.type, row.value);
    const meta = {
      key: row.key,
      namespace: this.namespace,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at ?? null,
      meta: row.meta === null || row.meta === undefined ? null : parseMeta(row.meta)
    };
    if (this.pluckField !== null) return readField(meta, value, this.pluckField);
    if (this.selection !== null) {
      const out = { key: row.key };
      for (const field of this.selection) out[field] = readField(meta, value, field);
      return out;
    }
    return { key: row.key, value };
  }

  /**
   * Runs the query and returns every matching row.
   *
   * @returns {Array<*>} Projected rows.
   */
  get() {
    return this.#rows();
  }

  /**
   * Returns the first matching row.
   *
   * @returns {*} The first row, or undefined.
   */
  first() {
    const rows = this.#rows(1);
    return rows.length > 0 ? rows[0] : undefined;
  }

  /**
   * Counts matching rows, ignoring limit and offset.
   *
   * @returns {number} Number of matches.
   */
  count() {
    this.#assertOpen();
    const { sql, params } = this.#conditions(Date.now());
    const row = this.database.guard(() => this.database.db.prepare(`SELECT COUNT(*) AS count FROM qeed WHERE ${sql}`).get(...params));
    return row ? row.count : 0;
  }

  /**
   * Checks whether at least one row matches.
   *
   * @returns {boolean} True when a match exists.
   */
  exists() {
    return this.count() > 0;
  }

  toSQL() {
    const { sql, params } = this.#conditions(Date.now());
    return { sql: `SELECT key, value, type FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`, params: [...params, this.limitValue, this.offsetValue] };
  }
}

function isOperatorToken(operator) {
  if (typeof operator !== 'string') return false;
  const key = operator.toLowerCase();
  return Object.prototype.hasOwnProperty.call(OPERATORS, key) || Object.prototype.hasOwnProperty.call(ALIASES, key)
    || ['in', 'between', 'like', 'isnull', 'notnull'].includes(key);
}

function normalizeOperator(operator) {
  if (typeof operator !== 'string') throw new QueryError('Operator must be a string');
  const key = ALIASES[operator] || operator.toLowerCase();
  if (key === 'isnull') return 'isNull';
  if (key === 'notnull') return 'notNull';
  if (!Object.prototype.hasOwnProperty.call(OPERATORS, key) && !['in', 'between', 'like'].includes(key)) {
    throw new QueryError(`Unsupported operator "${operator}"`);
  }
  return key;
}

function bindable(value) {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'boolean') return value ? 1 : 0;
  if (kind === 'string') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new QueryError('Comparison values must be finite numbers');
    return value;
  }
  throw new QueryError('Comparison values must be strings, numbers, booleans or null');
}

function normalizeValue(operator, value) {
  if (operator === 'isNull' || operator === 'notNull') return [];
  if (operator === 'in') {
    if (!Array.isArray(value) || value.length === 0) throw new QueryError('in requires a non-empty array');
    if (value.length > MAX_IN_VALUES) {
      throw new QueryError(`in accepts at most ${MAX_IN_VALUES} values`);
    }
    return value.map(bindable);
  }
  if (operator === 'between') {
    if (!Array.isArray(value) || value.length !== 2) throw new QueryError('between requires a [min, max] pair');
    return value.map(bindable);
  }
  if (operator === 'like') {
    if (typeof value !== 'string') throw new QueryError('like requires a string pattern');
    return [value];
  }
  if (value === undefined) throw new QueryError(`Operator "${operator}" requires a value`);
  if (value === null) {
    throw new QueryError('Use the isNull or notNull operator to compare with null');
  }
  return [bindable(value)];
}

function parseMeta(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidValueError('Stored meta is not valid JSON');
  }
}

function readField(meta, value, field) {
  if (hasColumn(field)) return meta[field];
  if (!isPlainObject(value)) return undefined;
  return getPath(value, field.split('.'));
}

module.exports = { QueryBuilder };
