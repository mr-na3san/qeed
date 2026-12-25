'use strict';

// Finds every method that declares an options argument in a source string and reports the
// option keys its body reads. It has to see plain methods, statics, async methods and
// generators, because a walker that misses one of those shapes lets a method skip the
// declared-key check without the suite noticing.

const SIGNATURE = /^ {2}(?:static )?(?:async )?(\*)?([A-Za-z_$][\w$]*)\(([^)]*\boptions\b[^)]*)\)\s*\{\s*$/;

function walkOptions(source) {
  const lines = source.split('\n');
  const found = new Map();
  let current = null;
  let body = [];
  const flush = () => {
    if (current === null) return;
    const keys = new Set();
    for (const line of body) {
      for (const match of line.matchAll(/options\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) keys.add(match[1]);
      const destructured = /const \{([^}]*)\} = options/.exec(line);
      if (destructured) {
        for (const part of destructured[1].split(',')) {
          const name = part.split(':')[0].split('=')[0].trim();
          if (/^[A-Za-z_$][\w$]*$/.test(name)) keys.add(name);
        }
      }
      if (line.includes('#ns(options)')) keys.add('namespace');
    }
    found.set(current, [...keys].sort());
  };
  for (const line of lines) {
    const signature = SIGNATURE.exec(line);
    if (signature) {
      flush();
      current = signature[2];
      body = [];
      continue;
    }
    if (current === null) continue;
    if (/^ {2}\}/.test(line) || /^ {2}[A-Za-z_$#*]/.test(line)) {
      flush();
      current = null;
      body = [];
      continue;
    }
    body.push(line);
  }
  flush();
  return found;
}

module.exports = { walkOptions, SIGNATURE };
