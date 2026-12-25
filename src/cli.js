'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const Qeed = require('./index');

const EXIT = { ok: 0, error: 1, usage: 2, missing: 3 };

const USAGE = `qeed ${Qeed.version} - a key-value store in one file

Usage
  qeed <command> <file> [arguments] [options]

Reading
  get <file> <key>                 print one value
  keys <file> [--prefix P]         list keys
  entries <file> [--prefix P]      list key/value pairs
  stats <file>                     key counts, bytes, cache and metrics
  search <file> <text>             full text search (needs --fts)
  query <file> --where a=1         filter stored values
  history <file> <key>             stored versions (needs --history)
  changes <file> [--since N]       the change log (needs --change-log on the writer)

Writing
  set <file> <key> <value|->       store a value; - reads stdin
  delete <file> <key>              remove a key
  inc <file> <key> [--by N]        add to a number
  dec <file> <key> [--by N]        subtract from a number
  push <file> <key> <value>        append to an array
  pull <file> <key> <value>        remove from an array
  revert <file> <key> [--seq N]    restore a stored version

Projects
  init <directory>                 write a starter project into a directory

Files
  export <file> <out.ndjson>       stream every row to a file
  import <file> <in.ndjson>        read rows back in
  backup <file> <copy.sqlite>      write a verified copy
  restore <file> <copy.sqlite>     replace the file from a copy

Health
  verify <file>                    integrity, rows, audit chain
  repair <file> [--vacuum]         set unreadable rows aside
  audit <file> [--check]           list the audit log, or verify the chain
  maintain <file> [--every MS]     run maintenance when it is due, for a cron line

Options
  --namespace NAME    namespace to work in (default: default)
  --json              print machine readable JSON
  --ttl MS            time to live for set, inc, push
  --meta JSON         small JSON object stored with the value
  --prefix P          key prefix filter
  --limit N           maximum rows
  --since N           first change sequence to read
  --by N              amount for inc and dec
  --seq N             history version for revert
  --where EXPR        query filter, repeatable: name=Ada, age>=18
  --sort FIELD[:desc] query order, repeatable
  --select A,B        fields to project
  --pluck FIELD       return one field per row
  --raw               store the value as a plain string
  --overwrite         replace an existing file for export and backup
  --deep              verify every stored value
  --vacuum            reclaim space after a repair, or vacuum in maintain
  --every MS          run maintain only when this many milliseconds have passed
  --readonly          open the file read-only
  --preset NAME       fast, balanced or durable
  --history           keep previous versions
  --fts               maintain the full text index
  --audit             record a hash chain of writes
  --change-log        record every write in the change log
  --compress          gzip values above the threshold
  --key KEY           encryption key (or set QEED_KEY)
  --force             let init write into a directory that is not empty
  --help, -h          this text
  --version, -v       the version

Exit codes: 0 ok, 1 error, 2 usage, 3 key not found.`;

function parse(argv) {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      namespace: { type: 'string', default: 'default' },
      json: { type: 'boolean', default: false },
      ttl: { type: 'string' },
      meta: { type: 'string' },
      prefix: { type: 'string' },
      limit: { type: 'string' },
      since: { type: 'string' },
      by: { type: 'string' },
      seq: { type: 'string' },
      where: { type: 'string', multiple: true, default: [] },
      sort: { type: 'string', multiple: true, default: [] },
      select: { type: 'string' },
      pluck: { type: 'string' },
      raw: { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      deep: { type: 'boolean', default: false },
      vacuum: { type: 'boolean', default: false },
      every: { type: 'string' },
      readonly: { type: 'boolean', default: false },
      preset: { type: 'string' },
      history: { type: 'boolean', default: false },
      fts: { type: 'boolean', default: false },
      audit: { type: 'boolean', default: false },
      'change-log': { type: 'boolean', default: false },
      compress: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      key: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
      force: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false }
    }
  });
  return { flags: parsed.values, positionals: parsed.positionals };
}

function output(value, flags) {
  if (value === undefined) {
    process.stdout.write(flags.json ? 'null\n' : '');
    return;
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  if (Buffer.isBuffer(value)) {
    process.stdout.write(`${value.toString('base64')}\n`);
    return;
  }
  if (typeof value === 'string') {
    process.stdout.write(`${value}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function parseValue(text, raw) {
  if (raw) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function number(value, name) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Qeed.ValidationError(`${name} must be a number`);
  return parsed;
}

function openStore(file, flags) {
  const options = { namespace: flags.namespace };
  if (flags.preset !== undefined) options.preset = flags.preset;
  if (flags.readonly) options.readonly = true;
  if (flags.history) options.history = true;
  if (flags.fts) options.fts = true;
  if (flags.audit) options.audit = true;
  if (flags['change-log']) options.changeLog = true;
  if (flags.compress) options.compression = 'auto';
  const key = flags.key || process.env.QEED_KEY;
  if (key) options.encryptionKey = key;
  return new Qeed(file, options);
}

function namespaceGiven() {
  return process.argv.some((argument) => argument === '--namespace' || argument.startsWith('--namespace='));
}

function parseWhere(expressions) {
  const conditions = [];
  for (const expression of expressions) {
    const match = /^([A-Za-z_][A-Za-z0-9_.]*)\s*(>=|<=|!=|=|>|<)\s*(.*)$/.exec(expression);
    if (!match) throw new Qeed.ValidationError(`--where expects field=value, field>=value and so on, received "${expression}"`);
    conditions.push([match[1], match[2], parseValue(match[3], false)]);
  }
  return conditions;
}

function parseSort(expressions) {
  return expressions.map((expression) => {
    const [field, direction] = expression.split(':');
    return [field, direction === 'desc' ? 'desc' : 'asc'];
  });
}

const commands = {
  get(store, [key], flags) {
    const value = store.get(key, { namespace: flags.namespace });
    if (value === undefined) {
      process.stderr.write(`No value for key "${key}"\n`);
      return EXIT.missing;
    }
    output(value, flags);
    return EXIT.ok;
  },
  set(store, [key, rawValue], flags) {
    if (rawValue === undefined) throw new Qeed.ValidationError('set needs a value, or - to read stdin');
    const text = rawValue === '-' ? readStdin() : rawValue;
    const options = { namespace: flags.namespace };
    const ttl = number(flags.ttl, 'ttl');
    if (ttl !== undefined) options.ttl = ttl;
    if (flags.meta !== undefined) options.meta = parseValue(flags.meta, false);
    if (flags.compress) options.compress = true;
    output(store.set(key, parseValue(text.trim(), flags.raw), options), flags);
    return EXIT.ok;
  },
  delete(store, [key], flags) {
    output({ deleted: store.delete(key, { namespace: flags.namespace }) }, flags);
    return EXIT.ok;
  },
  inc(store, [key], flags) {
    const options = { namespace: flags.namespace };
    const ttl = number(flags.ttl, 'ttl');
    if (ttl !== undefined) options.ttl = ttl;
    output(store.inc(key, number(flags.by, 'by'), options), flags);
    return EXIT.ok;
  },
  dec(store, [key], flags) {
    output(store.dec(key, number(flags.by, 'by'), { namespace: flags.namespace }), flags);
    return EXIT.ok;
  },
  push(store, [key, value], flags) {
    output(store.push(key, parseValue(value, flags.raw), { namespace: flags.namespace }), flags);
    return EXIT.ok;
  },
  pull(store, [key, value], flags) {
    output(store.pull(key, parseValue(value, flags.raw), { namespace: flags.namespace }), flags);
    return EXIT.ok;
  },
  keys(store, [], flags) {
    const options = { namespace: flags.namespace };
    if (flags.prefix !== undefined) options.prefix = flags.prefix;
    const limit = number(flags.limit, 'limit');
    if (limit !== undefined) options.limit = limit;
    output(store.keys(options), flags);
    return EXIT.ok;
  },
  entries(store, [], flags) {
    const options = { namespace: flags.namespace };
    if (flags.prefix !== undefined) options.prefix = flags.prefix;
    const limit = number(flags.limit, 'limit');
    if (limit !== undefined) options.limit = limit;
    output(store.entries(options), flags);
    return EXIT.ok;
  },
  stats(store, [], flags) {
    output(store.stats({ namespace: flags.namespace }), flags);
    return EXIT.ok;
  },
  search(store, [text], flags) {
    if (text === undefined) throw new Qeed.ValidationError('search needs a query');
    const limit = number(flags.limit, 'limit');
    output(store.search(text, { namespace: flags.namespace, limit, withValues: true }), flags);
    return EXIT.ok;
  },
  query(store, [], flags) {
    const builder = store.query({ namespace: flags.namespace });
    if (flags.prefix !== undefined) builder.prefix(flags.prefix);
    for (const [field, operator, value] of parseWhere(flags.where)) builder.where(field, operator, value);
    for (const [field, direction] of parseSort(flags.sort)) builder.sort(field, direction);
    const limit = number(flags.limit, 'limit');
    if (limit !== undefined) builder.limit(limit);
    if (flags.select !== undefined) builder.select(...flags.select.split(',').map((field) => field.trim()));
    if (flags.pluck !== undefined) builder.pluck(flags.pluck);
    output(builder.get(), flags);
    return EXIT.ok;
  },
  history(store, [key], flags) {
    const limit = number(flags.limit, 'limit');
    output(store.history(key, { namespace: flags.namespace, limit }), flags);
    return EXIT.ok;
  },
  revert(store, [key], flags) {
    const seq = number(flags.seq, 'seq');
    output({ reverted: store.revert(key, { namespace: flags.namespace, seq }) }, flags);
    return EXIT.ok;
  },
  changes(store, [], flags) {
    output(store.changes({ since: number(flags.since, 'since'), limit: number(flags.limit, 'limit') }), flags);
    return EXIT.ok;
  },
  export(store, [destination], flags) {
    const scoped = namespaceGiven() ? { namespace: flags.namespace } : {};
    if (destination === undefined) throw new Qeed.ValidationError('export needs a destination file');
    output(store.export(destination, { ...scoped, prefix: flags.prefix, overwrite: flags.overwrite }), flags);
    return EXIT.ok;
  },
  import(store, [source], flags) {
    const scoped = namespaceGiven() ? { namespace: flags.namespace } : {};
    if (source === undefined) throw new Qeed.ValidationError('import needs a source file');
    output(store.import(source, { ...scoped, overwrite: !flags.overwrite ? undefined : true }), flags);
    return EXIT.ok;
  },
  backup(store, [destination], flags) {
    if (destination === undefined) throw new Qeed.ValidationError('backup needs a destination file');
    output(store.backup(destination, { overwrite: flags.overwrite }), flags);
    return EXIT.ok;
  },
  restore(store, [source], flags) {
    if (source === undefined) throw new Qeed.ValidationError('restore needs a source file');
    output(store.restore(source), flags);
    return EXIT.ok;
  },
  verify(store, [], flags) {
    const report = store.verify({ deep: flags.deep });
    output(report, flags);
    return report.ok ? EXIT.ok : EXIT.error;
  },
  repair(store, [], flags) {
    output(store.repair({ vacuum: flags.vacuum, rebuildSearch: flags.fts }), flags);
    return EXIT.ok;
  },
  maintain(store, [], flags) {
    const every = number(flags.every, 'every');
    const before = store.advice();
    if (every !== undefined) {
      const due = store.maintenanceDue({ everyMs: every });
      if (!due.due) {
        output({ ran: false, due: false, lastAt: due.lastAt, count: due.count, everyMs: every, advice: before }, flags);
        return EXIT.ok;
      }
    }
    const record = store.runMaintenance({ vacuum: flags.vacuum });
    output({ ran: true, due: true, task: record.task, at: record.at, count: record.count, durationMs: record.durationMs, advice: before, after: store.advice() }, flags);
    return EXIT.ok;
  },
  audit(store, [], flags) {
    if (flags.check) {
      const report = store.audit.verify();
      output(report, flags);
      return report.ok ? EXIT.ok : EXIT.error;
    }
    output(store.audit.list(number(flags.limit, 'limit') || 100), flags);
    return EXIT.ok;
  }
};

const ALIASES = { del: 'delete', rm: 'delete', ls: 'keys', cat: 'get', check: 'verify', search: 'search' };

function run(argv) {
  let parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}\n`);
    return EXIT.usage;
  }
  const { flags, positionals } = parsed;
  if (flags.version) {
    process.stdout.write(`${Qeed.version}\n`);
    return EXIT.ok;
  }
  if (flags.help || positionals.length === 0) {
    process.stdout.write(`${USAGE}\n`);
    return flags.help ? EXIT.ok : EXIT.usage;
  }
  const name = ALIASES[positionals[0]] || positionals[0];
  if (name === 'init') {
    try {
      const report = require('./scaffold').scaffold(positionals[1], { force: flags.force === true });
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(report)}\n`);
      } else {
        process.stdout.write(`created ${report.name} in ${report.dir}\n`);
        for (const file of report.files) process.stdout.write(`  ${file}\n`);
        for (const file of report.skipped) process.stdout.write(`  ${file} (kept, already there)\n`);
        process.stdout.write('\nnext: cd there, npm install, npm test\n');
      }
      return EXIT.ok;
    } catch (error) {
      process.stderr.write(`${error.name || 'Error'}: ${error.message}\n`);
      return EXIT.error;
    }
  }
  const command = commands[name];
  if (typeof command !== 'function') {
    process.stderr.write(`Unknown command "${positionals[0]}"\n\n${USAGE}\n`);
    return EXIT.usage;
  }
  const file = positionals[1];
  if (file === undefined) {
    process.stderr.write(`Command "${name}" needs a database file\n`);
    return EXIT.usage;
  }
  let store;
  try {
    store = openStore(file, flags);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return EXIT.error;
  }
  try {
    return command(store, positionals.slice(2), flags);
  } catch (error) {
    if (flags.json) {
      process.stderr.write(`${JSON.stringify({ error: { code: error.code || 'QEED_ERROR', message: error.message } })}\n`);
    } else {
      process.stderr.write(`${error.name || 'Error'}: ${error.message}\n`);
    }
    return EXIT.error;
  } finally {
    try {
      store.close();
    } catch {
      process.exitCode = EXIT.error;
    }
  }
}

module.exports = { run, USAGE, EXIT };
