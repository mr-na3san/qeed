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
  meta: 'meta',
  type: 'type'
});

const MAX_LIMIT = 10_000;
const PAGE_SIZE = 1_000;
const MAX_IN_VALUES = 30_000;

function hasColumn(field) {
  return typeof field === 'string' && Object.prototype.hasOwnProperty.call(COLUMN_FIELDS, field);
}

function jsonPath(field) {
  let out = '$';
  for (const part of field.split('.')) {
    if (/^[0-9]+$/.test(part)) out += `[${part}]`;
    else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) out += `.${part}`;
    else out += `."${part}"`;
  }
  return out;
}

class QueryBuilder {
  constructor(database, namespace, options = {}) {
    this.database = database;
    this.namespace = namespace;
    this.groups = [];
    this.prefixValue = null;
    this.namespaceList = null;
    this.textValue = null;
    this.nested = [];
    this.sorts = [];
    this.limitValue = options.limit === undefined ? 100 : options.limit;
    this.limitSet = false;
    this.offsetValue = 0;
    this.selection = null;
    this.pluckField = null;
    this.opaque = options.opaque === true;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.deadlineMs = null;
    this.startedAt = null;
    this.handle = options.handle || null;
    this.redact = typeof options.redact === 'function' ? options.redact : (key) => key;
    this.decode = typeof options.decode === 'function'
      ? options.decode
      : (type, codec, payload) => (type === 'jsonb'
        ? deserialize('json', Buffer.from(this.database.statements.jsonbText.get(payload).text, 'utf8'))
        : deserialize(type, payload));
  }

  deadline(milliseconds) {
    this.deadlineMs = validateInteger(milliseconds, 'deadline', { min: 1, max: 24 * 60 * 60 * 1000 });
    return this;
  }

  #checkDeadline() {
    if (this.deadlineMs === null) return;
    if (this.startedAt === null) return;
    if (this.now() - this.startedAt <= this.deadlineMs) return;
    throw new QueryError('Query passed its deadline', { reason: 'deadline', deadlineMs: this.deadlineMs });
  }

  plan() {
    this.#assertOpen();
    const { sql, params } = this.#conditions(this.now());
    const statement = `SELECT namespace, key, value, type, ${this.database.features && this.database.features.codec ? 'codec' : 'NULL AS codec'}, meta, created_at, updated_at, expires_at FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`;
    const bound = [...params, this.limitValue, this.offsetValue];
    const rows = this.database.guard(() => this.database.db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all(...bound));
    const steps = rows.map((row) => ({ id: row.id, parent: row.parent, detail: row.detail }));
    const estimate = this.#estimate(steps);
    const verdict = this.#verdict(steps);
    const indexes = steps
      .map((step) => /^SEARCH \S+ USING (?:COVERING )?INDEX (\S+)/.exec(step.detail))
      .filter((match) => match !== null)
      .map((match) => match[1]);
    const warnings = this.#warnings(steps, verdict, estimate);
    return {
      sql: statement,
      params: bound,
      plan: steps,
      verdict,
      indexes,
      warnings,
      estimate: estimate === null ? null : estimate.rows,
      estimateDetail: estimate,
      note: estimate === null
        ? 'no row estimate: the file has no sqlite_stat1 yet, so run analyze() (or optimize()) and ask again'
        : 'estimated from sqlite_stat1 the way SQLite estimates: the average rows per distinct value for the constrained index columns, divided by four for each range'
    };
  }

  #verdict(steps) {
    if (steps.length === 0) return 'no-op';
    if (steps.some((step) => /TEMP B-TREE/i.test(step.detail))) return 'temp-btree';
    if (steps.some((step) => /^SEARCH /.test(step.detail))) return 'index';
    if (steps.some((step) => /^SCAN /.test(step.detail))) return 'scan';
    return 'other';
  }

  #warnings(steps, verdict, estimate) {
    const warnings = [];
    const scans = steps.filter((step) => /^SCAN /.test(step.detail));
    const rows = estimate === null ? null : estimate.tableRows;
    if (verdict === 'temp-btree') {
      warnings.push({
        code: 'temp-btree',
        message: 'the plan builds a temporary B-tree to sort the rows, so the sort is not read from an index'
      });
    }
    if (scans.length > 0) {
      const detail = scans[0].detail;
      warnings.push({
        code: 'full-scan',
        message: rows === null
          ? `the plan scans the table (${detail}) and the file has no statistics to say how many rows that is`
          : `the plan scans the table (${detail}), which is ${rows} rows`
      });
      if (this.prefixValue !== null || this.groups.length > 0 || this.textValue !== null) {
        warnings.push({
          code: 'filter-not-narrowed',
          message: 'a prefix or a filter was given but the plan still scans, so the filter runs after the read rather than narrowing it'
        });
      }
    }
    if (estimate !== null && estimate.tableRows > 0 && estimate.rows >= estimate.tableRows) {
      warnings.push({
        code: 'whole-namespace',
        message: `the plan reads every live row in the namespace (${estimate.rows} rows); a prefix, a meta index or a narrower filter would read less`
      });
    }
    if (estimate === null) {
      warnings.push({
        code: 'no-estimate',
        message: 'there are no statistics on this file, so the row counts above are missing; run analyze()'
      });
    }
    return warnings;
  }

  #statistics() {
    const present = this.database.guard(() => this.database.db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").get());
    if (present === undefined || present === null) return null;
    const rows = this.database.guard(() => this.database.db.prepare('SELECT tbl, idx, stat FROM sqlite_stat1').all());
    if (rows.length === 0) return null;
    const tables = new Map();
    const indexes = new Map();
    for (const row of rows) {
      const text = row.stat === null || row.stat === undefined ? '' : String(row.stat);
      const numbers = text.trim().split(/\s+/).map(Number).filter((value) => Number.isFinite(value) && value >= 0);
      if (numbers.length === 0) continue;
      if (!tables.has(row.tbl)) tables.set(row.tbl, numbers[0]);
      if (row.idx !== null && row.idx !== undefined) indexes.set(row.idx, numbers);
    }
    return { tables, indexes };
  }

  #estimate(steps) {
    const statistics = this.#statistics();
    if (statistics === null) return null;
    const tableRows = statistics.tables.get('qeed');
    if (tableRows === undefined) return null;
    let rows = tableRows;
    const trail = [];
    for (const step of steps) {
      const detail = step.detail;
      const search = /^SEARCH (\S+) USING (?:COVERING )?(INTEGER PRIMARY KEY|PRIMARY KEY|INDEX (\S+)) \((.+)\)$/.exec(detail);
      if (search === null) {
        if (/^SCAN /.test(detail)) rows = tableRows;
        trail.push({ detail, rows });
        continue;
      }
      if (search[2] === 'INTEGER PRIMARY KEY') {
        rows = 1;
        trail.push({ detail, rows });
        continue;
      }
      const table = search[1];
      const indexName = search[3] === undefined ? table : search[3];
      const constraints = search[4].split(/\s+AND\s+/);
      const equalities = constraints.filter((constraint) => /=\s*\?/.test(constraint)).length;
      const ranges = constraints.length - equalities;
      const divisors = statistics.indexes.get(indexName);
      if (divisors === undefined) return null;
      let value = equalities === 0 ? tableRows / 4 : divisors[Math.min(equalities, divisors.length - 1)];
      if (!Number.isFinite(value) || value <= 0) return null;
      for (let index = 0; index < ranges; index += 1) value /= 4;
      rows = Math.max(1, Math.ceil(value));
      trail.push({ detail, rows });
    }
    return { rows, method: 'sqlite_stat1', tableRows, steps: trail };
  }

  #assertReadable(field) {
    if (!this.opaque || hasColumn(field)) return;
    throw new QueryError('Field queries need plain values, but this handle stores values compressed or encrypted; filter on key or meta instead');
  }

  where(field, operator, value) {
    return this.#add('where', field, operator, value);
  }

  filter(spec) {
    this.#assertOpen();
    this.#applySpec(spec, false);
    return this;
  }

  orFilter(spec) {
    this.#assertOpen();
    this.#applySpec(spec, true);
    return this;
  }

  #applySpec(spec, split) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new QueryError('filter needs a plain object of fields');
    }
    const entries = Object.entries(spec);
    if (entries.length === 0) throw new QueryError('filter needs at least one field');
    const apply = (builder, target, or) => {
      for (const [field, condition] of Object.entries(target)) {
        if (field === '$or') {
          if (!Array.isArray(condition) || condition.length === 0) throw new QueryError('$or needs a non-empty array of filters');
          builder = builder.whereGroup((group) => {
            condition.forEach((branch, index) => {
              const attach = index === 0 ? group.whereGroup.bind(group) : group.orWhereGroup.bind(group);
              attach((inner) => {
                applyGroup(inner, branch);
                return inner;
              });
            });
            return group;
          });
          continue;
        }
        if (field === '$and') {
          if (!Array.isArray(condition) || condition.length === 0) throw new QueryError('$and needs a non-empty array of filters');
          for (const branch of condition) builder = apply(builder, branch, false);
          continue;
        }
        if (condition === null) {
          builder = builder.where(field, 'isNull', undefined);
          continue;
        }
        if (Array.isArray(condition)) {
          builder = builder.where(field, 'in', condition);
          continue;
        }
        if (typeof condition === 'object') {
          for (const [operator, value] of Object.entries(condition)) {
            if (!FILTER_OPERATORS.has(operator)) throw new QueryError(`filter does not know the operator "${operator}"`);
            builder = operator === 'isNull'
              ? builder.where(field, 'isNull', undefined)
              : builder.where(field, operator, value);
          }
          continue;
        }
        builder = builder.where(field, 'eq', condition);
      }
      return builder;
    };
    const applyGroup = (group, target) => {
      for (const [field, condition] of Object.entries(target)) {
        if (field === '$or' || field === '$and') throw new QueryError('a group cannot nest $or or $and inside $or');
        if (condition === null) {
          group.where(field, 'isNull', undefined);
          continue;
        }
        if (Array.isArray(condition)) {
          group.where(field, 'in', condition);
          continue;
        }
        if (typeof condition === 'object') {
          for (const [operator, value] of Object.entries(condition)) {
            if (!FILTER_OPERATORS.has(operator)) throw new QueryError(`filter does not know the operator "${operator}"`);
            if (operator === 'isNull') group.where(field, 'isNull', undefined);
            else group.where(field, operator, value);
          }
          continue;
        }
        group.where(field, 'eq', condition);
      }
    };
    if (split) {
      this.orWhereGroup((group) => {
        applyGroup(group, spec);
        return group;
      });
      return;
    }
    apply(this, spec, false);
  }

  whereGroup(build) {
    return this.#group(build, false);
  }

  orWhereGroup(build) {
    return this.#group(build, true);
  }

  #group(build, split) {
    if (typeof build !== 'function') throw new QueryError('A condition group needs a function');
    const node = new ConditionGroup(this);
    build(node);
    if (node.orGroups.length === 0) throw new QueryError('A condition group needs at least one condition');
    if (split) this.groups.push([{ group: node }]);
    else this.nested.push(node);
    return this;
  }

  orWhere(field, operator, value) {
    return this.#add('or', field, operator, value);
  }

  prefix(value) {
    this.prefixValue = validatePattern(value);
    return this;
  }

  sort(field, direction = 'asc') {
    const name = hasColumn(field) ? field : validatePath(field);
    this.#assertReadable(name);
    const dir = String(direction).toLowerCase();
    if (dir !== 'asc' && dir !== 'desc') throw new QueryError('Sort direction must be "asc" or "desc"');
    this.sorts.push({ field: name, dir: dir.toUpperCase(), nulls: null });
    return this;
  }

  nulls(position) {
    const value = String(position).toLowerCase();
    if (value !== 'first' && value !== 'last') throw new QueryError('nulls takes "first" or "last"');
    if (this.sorts.length === 0) throw new QueryError('nulls needs a sort before it');
    this.sorts[this.sorts.length - 1].nulls = value.toUpperCase();
    return this;
  }

  after(key) {
    if (typeof key !== 'string' || key === '') throw new QueryError('after needs a key to start from');
    return this.where('key', 'gt', key);
  }

  namespaces(list) {
    if (!Array.isArray(list) || list.length === 0) throw new QueryError('namespaces requires a non-empty array');
    this.namespaceList = list.map((value) => validateNamespace(value));
    return this;
  }

  whereType(type) {
    return this.where('type', 'eq', type);
  }

  whereMeta(field, operator, value) {
    return this.#add('where', field, operator, value, 'meta');
  }

  whereText(text) {
    if (typeof text !== 'string' || text === '') throw new QueryError('whereText needs a non-empty string');
    if (this.opaque) {
      throw new QueryError('whereText needs plain values, but this handle stores values compressed or encrypted; filter on key or meta instead');
    }
    this.textValue = text;
    return this;
  }

  whereBetween(field, from, to) {
    return this.where(field, 'between', [toBound(from), toBound(to)]);
  }

  limit(value) {
    this.limitValue = validateInteger(value, 'limit', { min: 1, max: MAX_LIMIT });
    this.limitSet = true;
    return this;
  }

  offset(value) {
    this.offsetValue = validateInteger(value, 'offset', { min: 0 });
    return this;
  }

  select(...fields) {
    const list = fields.flat();
    if (list.length === 0) throw new QueryError('select requires at least one field');
    this.selection = list.map((field) => validatePath(field));
    for (const field of this.selection) this.#assertReadable(field);
    return this;
  }

  pluck(field) {
    this.pluckField = validatePath(field);
    this.#assertReadable(this.pluckField);
    return this;
  }

  #add(connective, field, operator, value, source = 'value') {
    if (value === undefined && !isOperatorToken(operator)) {
      value = operator;
      operator = 'eq';
    }
    if (typeof field === 'string' && (field === 'value' || field.startsWith('value.'))) {
      throw new QueryError(
        `${source === 'meta' ? 'whereMeta' : 'where'} filters stored fields by name: pass '${field.replace(/^value\.?/, '') || 'field'}' rather than '${field}'`
      );
    }
    const name = hasColumn(field) ? field : validateField(field);
    if (source === 'value') this.#assertReadable(name);
    const op = normalizeOperator(operator);
    const args = normalizeValue(op, value);
    if (connective === 'or' || this.groups.length === 0) {
      this.groups.push([]);
    }
    this.groups[this.groups.length - 1].push({ field: name, op, args, source });
    return this;
  }

  #expression(field, source = 'value') {
    return expression(field, source);
  }

  assertReadable(field) {
    return this.#assertReadable(field);
  }

  #conditions(now) {
    const clauses = [];
    const params = [];
    clauses.push('qeed.namespace = ?');
    params.push(this.namespace);
    clauses.push('(qeed.expires_at IS NULL OR qeed.expires_at > ?)');
    params.push(now);
    if (this.prefixValue !== null) {
      clauses.push('qeed.key GLOB ?');
      params.push(`${escapeGlob(this.prefixValue)}*`);
    }
    if (this.textValue !== null) {
      clauses.push("CAST(qeed.value AS TEXT) LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(this.textValue)}%`);
    }
    if (this.namespaceList !== null) {
      clauses[0] = `qeed.namespace IN (${this.namespaceList.map(() => '?').join(', ')})`;
      params.splice(0, 1, ...this.namespaceList);
    }
    const renderItem = (item) => (item.group ? item.group.render(params) : renderCondition(item, params));
    if (this.groups.length > 0) {
      const groupSql = this.groups.map((group) => `(${group.map(renderItem).join(' AND ')})`);
      clauses.push(`(${groupSql.join(' OR ')})`);
    }
    for (const node of this.nested) clauses.push(node.render(params));
    return { sql: clauses.join(' AND '), params };
  }

  #order() {
    const parts = [];
    for (const sort of this.sorts) {
      parts.push(`${this.#expression(sort.field)} ${sort.dir}${sort.nulls === null ? '' : ` NULLS ${sort.nulls}`}`);
    }
    parts.push('qeed.key ASC');
    return `ORDER BY ${parts.join(', ')}`;
  }

  #randomRows(limit) {
    this.#assertOpen();
    const { sql, params } = this.#conditions(this.now());
    const statement = `SELECT key, value, type, ${this.database.features && this.database.features.codec ? 'codec' : 'NULL AS codec'}, meta, created_at, updated_at, expires_at FROM qeed WHERE ${sql} ORDER BY RANDOM() LIMIT ?`;
    const started = this.now();
    const bound = [...params, limit];
    const rows = this.database.guard(() => this.database.prepareCached(statement).all(...bound));
    this.#report(statement, bound, rows.length, started, 'sample');
    return rows.map((row) => this.#project(row));
  }

  #scan(callback) {
    this.startedAt = this.now();
    const page = this.limitSet && this.limitValue < PAGE_SIZE ? this.limitValue : PAGE_SIZE;
    const start = this.offsetValue;
    const cap = this.limitSet ? this.limitValue : Infinity;
    let offset = start;
    let seen = 0;
    try {
      while (true) {
        this.offsetValue = offset;
        const rows = this.#raw(page);
        if (rows.length === 0) break;
        for (const row of rows) {
          this.#checkDeadline();
          callback(row, this.#metaOf(row));
        }
        seen += rows.length;
        offset += rows.length;
        if (rows.length < page || seen >= cap) break;
      }
    } finally {
      this.offsetValue = start;
    }
    return seen;
  }

  #metaOf(row) {
    return {
      key: this.redact(row.key),
      namespace: row.namespace,
      type: row.type,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at === undefined ? null : row.expires_at,
      meta: row.meta === null || row.meta === undefined ? null : parseMeta(row.meta)
    };
  }

  #raw(limit) {
    this.#assertOpen();
    const { sql, params } = this.#conditions(this.now());
    const statement = `SELECT namespace, key, value, type, ${this.database.features && this.database.features.codec ? 'codec' : 'NULL AS codec'}, meta, created_at, updated_at, expires_at FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`;
    const started = this.now();
    const bound = [...params, limit, this.offsetValue];
    const rows = this.database.guard(() => this.database.prepareCached(statement).all(...bound));
    this.#report(statement, bound, rows.length, started, 'all');
    return rows;
  }

  #report(sql, params, rows, started, kind) {
    this.database.hooks.query?.({
      kind,
      sql,
      params,
      namespace: this.namespace,
      namespaces: this.namespaceList === null ? null : [...this.namespaceList],
      rows,
      durationMs: this.now() - started
    });
  }

  #rows(limit = this.limitValue) {
    this.startedAt = this.now();
    const rows = this.#raw(limit);
    this.#checkDeadline();
    const out = [];
    for (const row of rows) {
      this.#checkDeadline();
      out.push(this.#project(row));
    }
    return out;
  }

  #assertOpen() {
    if (!this.database.db || !this.database.db.open) {
      throw new QeedError('Database is closed', 'QEED_CLOSED');
    }
  }

  #project(row) {
    const value = this.decode(row.type, row.codec ?? null, row.value);
    const meta = {
      key: this.redact(row.key),
      namespace: row.namespace === undefined ? this.namespace : row.namespace,
      type: row.type,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at ?? null,
      meta: row.meta === null || row.meta === undefined ? null : parseMeta(row.meta)
    };
    if (this.pluckField !== null) return readField(meta, value, this.pluckField);
    if (this.selection !== null) {
      const out = { key: this.redact(row.key) };
      for (const field of this.selection) out[field] = readField(meta, value, field);
      return out;
    }
    return { key: this.redact(row.key), value };
  }

  get() {
    return this.#rows();
  }

  map(callback) {
    if (typeof callback !== 'function') throw new QueryError('map needs a function');
    return this.#rows().map((row, index) => callback(row, index));
  }

  each(callback) {
    if (typeof callback !== 'function') throw new QueryError('each needs a function');
    let index = 0;
    this.#scan((row) => {
      callback({ key: this.redact(row.key), value: this.decode(row.type, row.codec ?? null, row.value) }, index);
      index += 1;
    });
    return index;
  }

  sample(size = 1) {
    const count = validateInteger(size, 'sample', { min: 1, max: MAX_LIMIT });
    return this.#randomRows(count);
  }

  aggregate(field) {
    const name = validatePath(field);
    this.#assertReadable(name);
    const out = { count: 0, sum: 0, avg: null, min: null, max: null };
    let numbers = 0;
    this.#scan((row, meta) => {
      out.count += 1;
      const value = readField(meta, this.decode(row.type, row.codec ?? null, row.value), name);
      if (typeof value !== 'number' || !Number.isFinite(value)) return;
      numbers += 1;
      out.sum += value;
      if (out.min === null || value < out.min) out.min = value;
      if (out.max === null || value > out.max) out.max = value;
    });
    out.avg = numbers === 0 ? null : out.sum / numbers;
    return out;
  }

  sum(field) {
    return this.aggregate(field).sum;
  }

  avg(field) {
    return this.aggregate(field).avg;
  }

  min(field) {
    return this.aggregate(field).min;
  }

  max(field) {
    return this.aggregate(field).max;
  }

  groupBy(field, options = {}) {
    const name = validatePath(field);
    this.#assertReadable(name);
    const aggregateField = options.aggregate === undefined ? null : validatePath(options.aggregate);
    if (aggregateField !== null) this.#assertReadable(aggregateField);
    const having = options.having === undefined ? null : validateHaving(options.having, aggregateField !== null);
    const counts = new Map();
    this.#scan((row, meta) => {
      const value = readField(meta, this.decode(row.type, row.codec ?? null, row.value), name);
      const token = value === undefined ? '\u0000undefined' : JSON.stringify(value);
      let entry = counts.get(token);
      if (!entry) {
        entry = { value, count: 0 };
        if (aggregateField !== null) {
          entry.sum = 0;
          entry.avg = null;
          entry.min = null;
          entry.max = null;
          entry.numbers = 0;
        }
        counts.set(token, entry);
      }
      entry.count += 1;
      if (aggregateField !== null) {
        const numeric = readField(meta, this.decode(row.type, row.codec ?? null, row.value), aggregateField);
        if (typeof numeric === 'number' && Number.isFinite(numeric)) {
          entry.numbers += 1;
          entry.sum += numeric;
          if (entry.min === null || numeric < entry.min) entry.min = numeric;
          if (entry.max === null || numeric > entry.max) entry.max = numeric;
        }
      }
    });
    let rows = Array.from(counts.values());
    if (aggregateField !== null) {
      for (const entry of rows) {
        entry.avg = entry.numbers === 0 ? null : entry.sum / entry.numbers;
        delete entry.numbers;
      }
    }
    if (options.minCount !== undefined) {
      const floor = validateInteger(options.minCount, 'minCount', { min: 1 });
      rows = rows.filter((entry) => entry.count >= floor);
    }
    if (having !== null) rows = rows.filter((entry) => having.every((condition) => compareHaving(entry, condition)));
    rows.sort((a, b) => b.count - a.count || String(JSON.stringify(a.value)).localeCompare(String(JSON.stringify(b.value))));
    if (options.limit !== undefined) rows = rows.slice(0, validateInteger(options.limit, 'limit', { min: 1, max: MAX_LIMIT }));
    return rows;
  }

  distinct(field) {
    return this.groupBy(field).map((entry) => entry.value);
  }

  countDistinct(field) {
    return this.groupBy(field).length;
  }

  explain() {
    this.#assertOpen();
    const { sql, params } = this.#conditions(this.now());
    const statement = `SELECT key, value, type FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`;
    return this.database.guard(() => this.database.db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all(...params, this.limitValue, this.offsetValue));
  }

  updateAll(change, options = {}) {
    if (this.handle === null) throw new QueryError('updateAll needs a database handle');
    const keys = [];
    this.#scan((row) => keys.push(row.key));
    if (keys.length === 0) return 0;
    return this.handle.transaction(() => {
      let updated = 0;
      for (const key of keys) {
        const current = this.handle.get(key, { namespace: this.namespace });
        if (typeof change !== 'function' && current !== null && current !== undefined && !isPlainObject(current)) continue;
        const next = typeof change === 'function' ? change(current, key) : mergePatch(current, change);
        if (next === undefined) continue;
        const write = { namespace: this.namespace };
        const info = this.handle.inspect === undefined ? undefined : this.handle.inspect(key, { namespace: this.namespace });
        if (options.ttl !== undefined) write.ttl = options.ttl;
        else if (info && info.expiresAt !== null) write.ttl = Math.max(1, info.expiresAt - this.now());
        if (info && info.meta !== null && info.meta !== undefined) write.meta = info.meta;
        this.handle.set(key, next, write);
        updated += 1;
      }
      return updated;
    });
  }

  deleteAll() {
    if (this.handle === null) throw new QueryError('deleteAll needs a database handle');
    const keys = [];
    this.#scan((row) => keys.push(row.key));
    if (keys.length === 0) return 0;
    return this.handle.transaction(() => {
      let removed = 0;
      for (const key of keys) if (this.handle.delete(key, { namespace: this.namespace })) removed += 1;
      return removed;
    });
  }

  first() {
    const rows = this.#rows(1);
    return rows.length > 0 ? rows[0] : undefined;
  }

  count() {
    this.#assertOpen();
    const { sql, params } = this.#conditions(this.now());
    const started = this.now();
    const row = this.database.guard(() => this.database.prepareCached(`SELECT COUNT(*) AS count FROM qeed WHERE ${sql}`).get(...params));
    const total = row ? row.count : 0;
    this.#report(`SELECT COUNT(*) AS count FROM qeed WHERE ${sql}`, params, total, started, 'count');
    return total;
  }

  exists() {
    return this.count() > 0;
  }

  toSQL() {
    const { sql, params } = this.#conditions(this.now());
    return { sql: `SELECT key, value, type FROM qeed WHERE ${sql} ${this.#order()} LIMIT ? OFFSET ?`, params: [...params, this.limitValue, this.offsetValue] };
  }
}

function validatePath(field) {
  if (typeof field !== 'string' || field === '') {
    throw new QueryError('Field must be a dot separated identifier such as "user.name"');
  }
  const parts = field.split('.');
  if (parts.length === 0 || parts.some((part) => part === '')) {
    throw new QueryError('Field must be a dot separated identifier such as "user.name"');
  }
  for (const part of parts) {
    if (/^\d+$/.test(part)) continue;
    validateField(part);
  }
  return field;
}

function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, (character) => `\\${character}`);
}

function toBound(value) {
  if (value instanceof Date) return value.getTime();
  return value;
}

function mergePatch(current, patch) {
  if (isPlainObject(current) && isPlainObject(patch)) return { ...current, ...patch };
  return patch;
}

function isOperatorToken(operator) {
  if (typeof operator !== 'string') return false;
  const key = operator.toLowerCase();
  return Object.prototype.hasOwnProperty.call(OPERATORS, key) || Object.prototype.hasOwnProperty.call(ALIASES, key)
    || ['in', 'between', 'like', 'isnull', 'notnull', 'contains', 'startswith', 'endswith', 'has'].includes(key);
}

function normalizeOperator(operator) {
  if (typeof operator !== 'string') throw new QueryError('Operator must be a string');
  const key = ALIASES[operator] || operator.toLowerCase();
  if (key === 'isnull') return 'isNull';
  if (key === 'notnull') return 'notNull';
  if (key === 'startswith') return 'startsWith';
  if (key === 'endswith') return 'endsWith';
  if (!Object.prototype.hasOwnProperty.call(OPERATORS, key) && !['in', 'between', 'like', 'contains', 'has'].includes(key)) {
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
  if (operator === 'contains' || operator === 'startsWith' || operator === 'endsWith') {
    if (typeof value !== 'string' || value === '') throw new QueryError(`${operator} requires a non-empty string`);
    return [value];
  }
  if (operator === 'has') {
    return [bindable(value)];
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

function expression(field, source = 'value') {
  if (source === 'meta') return `json_extract(qeed.meta, '${jsonPath(field)}')`;
  if (hasColumn(field)) return `qeed.${COLUMN_FIELDS[field]}`;
  return `(CASE WHEN qeed.type = 'json' THEN json_extract(CAST(qeed.value AS TEXT), '${jsonPath(field)}') WHEN qeed.type = 'jsonb' THEN json_extract(qeed.value, '${jsonPath(field)}') END)`;
}

function renderCondition(condition, params) {
  const expr = expression(condition.field, condition.source);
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
  if (op === 'contains') {
    params.push(`%${escapeLike(args[0])}%`);
    return `${expr} LIKE ? ESCAPE '\\'`;
  }
  if (op === 'startsWith') {
    params.push(`${escapeLike(args[0])}%`);
    return `${expr} LIKE ? ESCAPE '\\'`;
  }
  if (op === 'endsWith') {
    params.push(`%${escapeLike(args[0])}`);
    return `${expr} LIKE ? ESCAPE '\\'`;
  }
  if (op === 'has') {
    params.push(args[0]);
    return `EXISTS (SELECT 1 FROM json_each(${expr}) AS je WHERE je.value = ?)`;
  }
  params.push(args[0]);
  return `${expr} ${OPERATORS[op]} ?`;
}

const FILTER_OPERATORS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'between', 'isNull']);

class ConditionGroup {
  constructor(builder) {
    this.builder = builder;
    this.orGroups = [];
  }

  where(field, operator, value) {
    return this.#add(field, operator, value, 'value', false);
  }

  whereMeta(field, operator, value) {
    return this.#add(field, operator, value, 'meta', false);
  }

  orWhere(field, operator, value) {
    return this.#add(field, operator, value, 'value', true);
  }

  whereGroup(build) {
    return this.#nested(build, false);
  }

  orWhereGroup(build) {
    return this.#nested(build, true);
  }

  #add(field, operator, value, source, split) {
    if (value === undefined && !isOperatorToken(operator)) {
      value = operator;
      operator = 'eq';
    }
    const name = hasColumn(field) ? field : validateField(field);
    if (source === 'value') this.builder.assertReadable(name);
    const op = normalizeOperator(operator);
    const args = normalizeValue(op, value);
    if (split || this.orGroups.length === 0) this.orGroups.push([]);
    this.orGroups[this.orGroups.length - 1].push({ field: name, op, args, source });
    return this;
  }

  #nested(build, split) {
    if (typeof build !== 'function') throw new QueryError('A condition group needs a function');
    const node = new ConditionGroup(this.builder);
    build(node);
    if (node.orGroups.length === 0) throw new QueryError('A condition group needs at least one condition');
    if (split || this.orGroups.length === 0) this.orGroups.push([]);
    this.orGroups[this.orGroups.length - 1].push(node);
    return this;
  }

  render(params) {
    const groups = this.orGroups.map((items) => `(${items.map((item) => (item instanceof ConditionGroup ? item.render(params) : renderCondition(item, params))).join(' AND ')})`);
    return `(${groups.join(' OR ')})`;
  }
}

const HAVING_KEYS = new Set(['count', 'sum', 'avg', 'min', 'max']);

function validateHaving(spec, hasAggregate) {
  if (!isPlainObject(spec)) throw new InvalidValueError('having must be an object');
  const conditions = [];
  for (const [key, raw] of Object.entries(spec)) {
    if (!HAVING_KEYS.has(key)) throw new InvalidValueError(`having cannot filter on ${key}`);
    if (key !== 'count' && !hasAggregate) throw new InvalidValueError(`having on ${key} needs an aggregate field`);
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) throw new InvalidValueError(`having.${key} must be a finite number`);
      conditions.push({ key, operator: 'eq', value: raw });
      continue;
    }
    if (!isPlainObject(raw)) throw new InvalidValueError(`having.${key} must be a number or an operator object`);
    const entries = Object.entries(raw);
    if (entries.length !== 1) throw new InvalidValueError(`having.${key} takes exactly one operator`);
    const [rawOperator, value] = entries[0];
    const operator = ALIASES[rawOperator] ?? rawOperator;
    if (!Object.prototype.hasOwnProperty.call(OPERATORS, operator)) throw new InvalidValueError(`Unknown having operator ${rawOperator}`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new InvalidValueError(`having.${key}.${rawOperator} must be a finite number`);
    conditions.push({ key, operator, value });
  }
  if (conditions.length === 0) throw new InvalidValueError('having needs at least one condition');
  return conditions;
}

function compareHaving(entry, condition) {
  const actual = entry[condition.key];
  if (actual === null || actual === undefined) return false;
  switch (condition.operator) {
    case 'eq': return actual === condition.value;
    case 'ne': return actual !== condition.value;
    case 'gt': return actual > condition.value;
    case 'gte': return actual >= condition.value;
    case 'lt': return actual < condition.value;
    case 'lte': return actual <= condition.value;
    default: return false;
  }
}

function readField(meta, value, field) {
  if (hasColumn(field)) return meta[field];
  if (!isPlainObject(value)) return undefined;
  return getPath(value, field.split('.'));
}

module.exports = { QueryBuilder, jsonPath };
