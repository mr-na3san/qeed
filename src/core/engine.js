'use strict';

const { ValidationError } = require('./errors');

const minimumNodeMajor = 22;

let checked = false;

function assertSupportedNode() {
  if (checked) return;
  const version = process.versions.node;
  const major = Number.parseInt(String(version).split('.')[0], 10);
  if (!Number.isInteger(major) || major < minimumNodeMajor) {
    throw new ValidationError(
      'Qeed needs Node.js ' + minimumNodeMajor + ' or newer; this process is Node.js ' + version + '. better-sqlite3 13 ships a native binding only for Node.js ' + minimumNodeMajor + ' and newer, so opening a database on an older Node.js crashes the process instead of returning an error.'
    );
  }
  checked = true;
}

module.exports = { assertSupportedNode, minimumNodeMajor };
