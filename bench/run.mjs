#!/usr/bin/env node
// Runs bench/suite.ts against synthetic repositories (generated once into
// bench/.repos/ by make-repo.mjs) and, optionally, real ones. Prints a table and
// writes bench/results/<label>.json, so each phase of the rewrite can be
// compared with the baseline.
//
//   npm run bench -- [--label baseline] [--sizes 10000,100000] [--repo <path>]... [--runs 5]
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpus, platform, release, totalmem } from 'node:os';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const label = opt('label', new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
const sizes = opt('sizes', '10000,100000').split(',').filter(Boolean).map(Number);
const runs = Number(opt('runs', '5'));
const extraRepos = args.flatMap((a, i) => (a === '--repo' ? [resolve(args[i + 1])] : []));
const windows = opt('windows', '200,250,1000,5000').split(',').map(Number);

// Synthetic repositories, generated once and reused.
const repos = [];
for (const n of sizes) {
  const dir = join(here, '.repos', `synthetic-${n}`);
  if (!existsSync(join(dir, '.git'))) {
    console.log(`generating ${dir} ...`);
    execFileSync(process.execPath, [join(here, 'make-repo.mjs'), dir, '--commits', String(n)], { stdio: 'inherit' });
  }
  repos.push({ name: `synthetic-${n}`, path: dir });
}
for (const p of extraRepos) repos.push({ name: p.split(/[\\/]/).pop(), path: p });

// Bundle the suite as CommonJS so the spawn counter below sees every git
// process (esbuild's CJS output looks `spawn` up on the module at call time).
const outfile = join(here, '.out', 'suite.cjs');
await esbuild.build({
  entryPoints: [join(here, 'suite.ts')], outfile, bundle: true, platform: 'node', format: 'cjs',
  target: 'node20', external: ['vscode'], logLevel: 'warning', mainFields: ['module', 'main'],
});
const require = createRequire(import.meta.url);
const cp = require('node:child_process');
let spawnCount = 0;
const realSpawn = cp.spawn;
cp.spawn = function countedSpawn(...a) { spawnCount++; return realSpawn.apply(this, a); };
const { runSuite } = require(outfile);

// Same hermetic git config as the tests: a developer's config must not skew numbers.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_SYSTEM = '/dev/null';

const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== '';
const env = {
  node: process.version, git: gitVersion, os: `${platform()} ${release()}`,
  cpu: cpus()[0]?.model, cores: cpus().length, memGB: Math.round(totalmem() / 2 ** 30),
  code: `${head}${dirty ? '+dirty' : ''}`,
};
console.log(`bench "${label}"  node ${env.node}, ${env.git}, ${env.cpu}`);

const results = [];
for (const repo of repos) {
  console.log(`\n${repo.name}`);
  const samples = await runSuite(repo.path, { runs, windows, countSpawns: () => spawnCount, log: s => console.log(s) });
  results.push({ repo: repo.name, samples });
}

mkdirSync(join(here, 'results'), { recursive: true });
const file = join(here, 'results', `${label}.json`);
writeFileSync(file, JSON.stringify({ label, date: new Date().toISOString(), env, runs, windows, results }, null, 2) + '\n');
console.log(`\nwrote ${file}`);
