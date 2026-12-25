'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ValidationError, QeedError } = require('./core/errors');
const { version } = require('../package.json');

function packageJson(name) {
  return `${JSON.stringify({
    name,
    version: '0.1.0',
    private: true,
    description: 'A project on Qeed.',
    main: 'src/main.js',
    scripts: { start: 'node src/main.js', test: 'node --test test/*.test.js' },
    engines: { node: '>=22' },
    dependencies: { '@na3san/qeed': `^${version}` }
  }, null, 2)}\n`;
}

const STORE = `'use strict';

const Qeed = require('@na3san/qeed');

function openStore(file = 'app.sqlite') {
  const db = new Qeed(file, { namespace: 'app' });
  return {
    db,
    remember(key, value) {
      db.set(key, value);
      return value;
    },
    recall(key) {
      return db.get(key);
    },
    forget(key) {
      return db.delete(key);
    },
    all() {
      return db.entries().map(([key, value]) => ({ key, value }));
    },
    close() {
      db.close();
    }
  };
}

module.exports = { openStore };
`;

const MAIN = `'use strict';

const { openStore } = require('./store');

const store = openStore(process.env.QEED_FILE || 'app.sqlite');
const [command, key, ...rest] = process.argv.slice(2);

if (command === 'set' && key !== undefined) {
  store.remember(key, rest.join(' '));
  console.log('stored', key);
} else if (command === 'get' && key !== undefined) {
  const value = store.recall(key);
  console.log(value === undefined ? 'nothing at that key' : value);
} else if (command === 'list') {
  for (const entry of store.all()) console.log(entry.key, JSON.stringify(entry.value));
} else if (command === 'delete' && key !== undefined) {
  console.log(store.forget(key) ? 'deleted' : 'nothing at that key');
} else {
  console.log('usage: node src/main.js set <key> <value> | get <key> | list | delete <key>');
}

store.close();
`;

const TEST = `'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../src/store');

test('a value comes back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  try {
    const store = openStore(path.join(dir, 'app.sqlite'));
    store.remember('greeting', { text: 'hello' });
    assert.deepEqual(store.recall('greeting'), { text: 'hello' });
    assert.equal(store.forget('greeting'), true);
    assert.equal(store.recall('greeting'), undefined);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
`;

const README = `# PROJECT_NAME

A small project on Qeed, which is one SQLite file and a synchronous API.

\`\`\`bash
npm install
npm test
node src/main.js set greeting hello
node src/main.js get greeting
node src/main.js list
\`\`\`

- \`src/store.js\` is the only file that talks to Qeed. Start there.
- \`src/main.js\` is a command line front end.
- The data lives in \`app.sqlite\` next to the project, or wherever \`QEED_FILE\` points.

The library's README has the full API: transactions, TTL, the query builder, export and import, branches, encryption.
`;

const GITIGNORE = `node_modules/
*.sqlite
*.sqlite-wal
*.sqlite-shm
`;

function scaffold(target, options = {}) {
  if (typeof target !== 'string' || target.length === 0) {
    throw new ValidationError('init needs a directory name');
  }
  const dir = path.resolve(target);
  const exists = fs.existsSync(dir);
  if (exists && !fs.statSync(dir).isDirectory()) {
    throw new ValidationError(`"${dir}" is a file, not a directory`);
  }
  if (exists) {
    const entries = fs.readdirSync(dir);
    if (entries.length > 0 && options.force !== true) {
      throw new QeedError('That directory is not empty; pass --force to write into it anyway', 'QEED_EXISTS', { dir });
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  const name = path.basename(dir).toLowerCase().replace(/[^a-z0-9-_]/g, '-').replace(/^-+|-+$/g, '') || 'qeed-app';
  const files = {
    'package.json': packageJson(name),
    'src/store.js': STORE,
    'src/main.js': MAIN,
    'test/store.test.js': TEST,
    'README.md': README.replace('PROJECT_NAME', name),
    '.gitignore': GITIGNORE
  };
  for (const sub of ['src', 'test']) {
    const full = path.join(dir, sub);
    if (fs.existsSync(full) && !fs.statSync(full).isDirectory()) {
      throw new ValidationError(`"${full}" is a file, so the project cannot be written around it`);
    }
    fs.mkdirSync(full, { recursive: true });
    const resolved = fs.realpathSync(full);
    if (!resolved.startsWith(fs.realpathSync(dir))) {
      throw new ValidationError(`"${full}" points outside the project directory, so init will not write through it`);
    }
  }
  const written = [];
  const skipped = [];
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(dir, relative);
    if (fs.existsSync(target)) {
      skipped.push(relative);
      continue;
    }
    fs.writeFileSync(target, contents);
    written.push(relative);
  }
  if (written.length === 0) {
    throw new QeedError('Every file this project needs already exists; nothing was written', 'QEED_EXISTS', { dir, skipped });
  }
  return { dir, name, files: written, skipped };
}

module.exports = { scaffold };
