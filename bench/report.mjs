// Runs the bench presets several times and reports a median, so a number is
// something a reader reproduces on their own machine rather than one we publish.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cpus, totalmem, platform, release, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

const preset = readFlag('preset', 'mixed');
const repeats = Number(readFlag('repeats', '5'));
const out = readFlag('out', join(HERE, `report-${preset}.json`));
if (!Number.isInteger(repeats) || repeats < 1) {
  console.error('--repeats must be a positive integer');
  process.exit(2);
}

const machine = {
  platform: platform(),
  release: release(),
  arch: arch(),
  cpu: cpus()[0] ? cpus()[0].model.trim() : 'unknown',
  cores: cpus().length,
  memoryBytes: totalmem(),
  node: process.version
};

const runs = [];
for (let index = 0; index < repeats; index += 1) {
  const output = execFileSync(process.execPath, [join(HERE, 'bench.js'), '--preset', preset, '--json'], { encoding: 'utf8' });
  const report = JSON.parse(output);
  runs.push(report.results);
  process.stderr.write(`run ${index + 1} of ${repeats}\n`);
}

const names = [...new Set(runs.flat().map((entry) => entry.name))];
const scenarios = names.map((name) => {
  const rates = runs.map((run) => {
    const entry = run.find((candidate) => candidate.name === name);
    return entry ? entry.opsPerSecond : null;
  }).filter((rate) => rate !== null);
  const sorted = [...rates].sort((left, right) => left - right);
  const median = sorted.length === 0 ? null : sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]
    : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
  return {
    name,
    runs: rates.length,
    medianOpsPerSecond: median,
    minOpsPerSecond: sorted.length === 0 ? null : sorted[0],
    maxOpsPerSecond: sorted.length === 0 ? null : sorted[sorted.length - 1]
  };
});

const report = {
  preset,
  repeats,
  generatedAt: new Date().toISOString(),
  machine,
  scenarios
};

writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(`median of ${repeats} runs of the ${preset} preset, written to ${out}`);
console.log(`${'scenario'.padEnd(30)}${'median ops/s'.padStart(14)}${'min'.padStart(12)}${'max'.padStart(12)}`);
for (const scenario of scenarios) {
  console.log(`${scenario.name.padEnd(30)}${String(scenario.medianOpsPerSecond).padStart(14)}${String(scenario.minOpsPerSecond).padStart(12)}${String(scenario.maxOpsPerSecond).padStart(12)}`);
}
console.log('');
console.log(`${machine.cpu}, ${machine.cores} cores, ${Math.round(machine.memoryBytes / 1024 / 1024 / 1024)} GB, ${machine.platform} ${machine.release}, node ${machine.node}`);
console.log('These numbers are yours, from your machine. Do not compare them with a different CPU, a different SQLite build or a busy CI runner.');
