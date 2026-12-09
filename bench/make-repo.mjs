#!/usr/bin/env node
// Generates a deterministic synthetic repository for benchmarks with
// `git fast-import`: a main line, feature branches that fork from it and merge
// back (so the graph has many concurrent lanes and merge links), lightweight
// tags on main, and an `origin` remote mirroring part of the branches.
//
//   node bench/make-repo.mjs <dir> [--commits 100000] [--lanes 12] [--no-commit-graph]
//
// The same arguments always produce the same history (seeded PRNG, fixed
// dates), so numbers from different runs compare like for like.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--'));
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
};
if (!dir) {
  console.error('usage: node bench/make-repo.mjs <dir> [--commits N] [--lanes N] [--no-commit-graph]');
  process.exit(2);
}
const COMMITS = opt('commits', 100_000);
const MAX_LANES = opt('lanes', 12);
const target = resolve(dir);
if (existsSync(target) && readdirSync(target).length > 0) {
  console.error(`${target} is not empty`);
  process.exit(2);
}
mkdirSync(target, { recursive: true });

// Hermetic: the machine's git config (autocrlf, hooks, signing) must not apply.
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...a) => execFileSync('git', a, { cwd: target, env, encoding: 'utf8' });
git('init', '-q', '--initial-branch=main');

// mulberry32: small seeded PRNG, so the topology is reproducible.
let seed = 0x9e3779b9 ^ COMMITS ^ (MAX_LANES << 16);
const rand = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const AUTHORS = Array.from({ length: 40 }, (_, i) => [`Dev ${i}`, `dev${i}@example.com`]);
const fi = spawn('git', ['fast-import', '--quiet', '--done'], { cwd: target, env, stdio: ['pipe', 'inherit', 'inherit'] });
const chunks = [];
let pending = 0;
const out = s => {
  chunks.push(s);
  pending += s.length;
  if (pending > 1 << 20) flush();
};
function flush() {
  if (chunks.length) fi.stdin.write(chunks.join(''));
  chunks.length = 0;
  pending = 0;
}
const data = s => `data ${Buffer.byteLength(s)}\n${s}\n`;

let mark = 0;
let time = 1_600_000_000; // fixed start, one commit every ~10 minutes
function commit(parents, message) {
  const m = ++mark;
  time += 300 + Math.floor(rand() * 600);
  const [name, email] = AUTHORS[Math.floor(rand() * AUTHORS.length)];
  let s = `commit refs/heads/main\nmark :${m}\n`;
  s += `author ${name} <${email}> ${time} +0000\ncommitter ${name} <${email}> ${time} +0000\n`;
  s += data(message);
  if (parents[0]) s += `from :${parents[0]}\n`;
  for (const p of parents.slice(1)) s += `merge :${p}\n`;
  s += `M 100644 inline src/file${m % 64}.txt\n${data(`line ${m}\n`)}`;
  out(s);
  return m;
}

let mainTip = commit([], 'Initial commit');
const live = []; // { name, tip, born }
const finished = []; // merged branches kept as refs (some), like real repos
const tags = [];
let featureSeq = 0;
let mainCommits = 0;

for (let n = 1; n < COMMITS; n++) {
  const r = rand();
  if (live.length < MAX_LANES && r < 0.06) {
    // fork a new feature branch from main
    const name = `feature/f${++featureSeq}`;
    const tip = commit([mainTip], `${name}: start`);
    live.push({ name, tip, born: n });
  } else if (live.length > 0 && r < 0.10) {
    // merge the oldest-ish feature back into main
    const i = Math.floor(rand() * Math.min(live.length, 3));
    const [b] = live.splice(i, 1);
    mainTip = commit([mainTip, b.tip], `Merge branch '${b.name}'`);
    if (rand() < 0.15) finished.push(b);
  } else if (live.length > 0 && r < 0.65) {
    const b = live[Math.floor(rand() * live.length)];
    b.tip = commit([b.tip], `${b.name}: change ${n}`);
  } else {
    mainTip = commit([mainTip], `main: change ${n}`);
    if (++mainCommits % 200 === 0) tags.push({ name: `v${tags.length + 1}.0.0`, tip: mainTip });
  }
}

const reset = (ref, m) => out(`reset ${ref}\nfrom :${m}\n\n`);
reset('refs/heads/main', mainTip);
reset('refs/remotes/origin/main', mainTip);
for (const b of [...live, ...finished.slice(-50)]) {
  reset(`refs/heads/${b.name}`, b.tip);
  if (rand() < 0.6) reset(`refs/remotes/origin/${b.name}`, b.tip);
}
for (const t of tags) reset(`refs/tags/${t.name}`, t.tip);
out('done\n');
flush();
fi.stdin.end();
await new Promise((res, rej) => fi.on('close', c => (c === 0 ? res() : rej(new Error(`fast-import exited ${c}`)))));

git('checkout', '-q', '-f', 'main');
git('config', 'remote.origin.url', 'https://example.invalid/bench.git');
git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
// fast-import leaves every ref loose; cloned repos have them packed.
git('pack-refs', '--all');
if (!args.includes('--no-commit-graph')) git('commit-graph', 'write', '--reachable');
const count = git('rev-list', '--all', '--count').trim();
const refs = git('for-each-ref', '--format=x').split('\n').filter(Boolean).length;
console.log(`${target}: ${count} commits, ${refs} refs, ${live.length} open branches, ${tags.length} tags`);
