#!/usr/bin/env node
// Builds "pantry", a small made-up project to record Graphx's README clips and
// screenshots in: made-up people (with pictures), merged and open branches,
// tags, a stash, a linked worktree, Working Changes, and an `origin` that is
// ahead of the local branches, so every part of the UI has something to show.
//
//   node scripts/make-demo-repo.mjs <folder> [--force] [--no-avatars] [--clean]
//
// --clean leaves out the Working Changes (for clips that check out, merge or
// rebase without being asked about uncommitted changes).
//
// scripts/recording-demos.md says how to record and lists the clips.
//
// <folder> gets three entries: pantry/ (open this one), pantry.git/ (its
// origin, a bare repository) and pantry-hotfix/ (a linked worktree).
// --force deletes those three first. Commit times are relative to now, so the
// graph's ages read "2 h", "3 d"... whenever you run it.
//
// The people's pictures are SVGs written to ~/.config/git/avatars/
// (or $XDG_CONFIG_HOME/git/avatars/), where Graphx looks first; only
// @example.com addresses are written. --no-avatars skips them (initials).
//
// Your own git config is not used while building (no global or system
// config): the repository's own user is the made-up "Sam Taylor", so commits
// you make in it while recording are Sam's too.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const args = process.argv.slice(2);
const parent = args.find(a => !a.startsWith('--'));
if (!parent) {
  console.error('usage: node scripts/make-demo-repo.mjs <folder> [--force] [--no-avatars]');
  process.exit(2);
}
const ROOT = resolve(parent);
const WORK = join(ROOT, 'pantry');
const ORIGIN = join(ROOT, 'pantry.git');
const HOTFIX = join(ROOT, 'pantry-hotfix');
const TEAMMATE = join(ROOT, '.pantry-teammate');

for (const dir of [WORK, ORIGIN, HOTFIX, TEAMMATE]) {
  if (!existsSync(dir)) continue;
  if (!args.includes('--force') && readdirSync(dir).length > 0) {
    console.error(`${dir} exists: pass --force to replace it`);
    process.exit(2);
  }
  rmSync(dir, { recursive: true, force: true });
}
mkdirSync(ROOT, { recursive: true });

// ---------------------------------------------------------------- people

const PEOPLE = {
  ann: { name: 'Ann Lee', email: 'ann.lee@example.com', bg: '#7aa7d9', skin: '#f2c9a5', hair: '#2b211c', shirt: '#30475e', style: 'long' },
  bo: { name: 'Bo Chen', email: 'bo.chen@example.com', bg: '#9fd3a8', skin: '#eec39a', hair: '#1c1c1c', shirt: '#3b6e4a', style: 'short' },
  cara: { name: 'Cara Diaz', email: 'cara.diaz@example.com', bg: '#f2b880', skin: '#c68a62', hair: '#4a2a17', shirt: '#8c3b2a', style: 'long' },
  dan: { name: 'Dan Okafor', email: 'dan.okafor@example.com', bg: '#c3a6e0', skin: '#8d5a3b', hair: '#121212', shirt: '#4b3a73', style: 'short' },
  eva: { name: 'Eva Novak', email: 'eva.novak@example.com', bg: '#f0d36e', skin: '#f6d2b8', hair: '#c98a3c', shirt: '#2f5d73', style: 'long' },
  sam: { name: 'Sam Taylor', email: 'sam.taylor@example.com', bg: '#e89aa8', skin: '#e0b089', hair: '#6b4428', shirt: '#2d3a4a', style: 'short' },
};

function avatarSvg(p) {
  const back = p.style === 'long' ? `<path d="M34 60c0-24 13-38 30-38s30 14 30 38v34H34z" fill="${p.hair}"/>` : '';
  const fringe = p.style === 'long'
    ? `<path d="M37 56c1-19 12-31 27-31s26 12 27 31c-9-11-19-16-30-16-9 0-17 5-24 16z" fill="${p.hair}"/>`
    : `<path d="M38 54c0-19 11-30 26-30s26 11 26 30c-5-9-13-13-26-13s-21 4-26 13z" fill="${p.hair}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<rect width="128" height="128" fill="${p.bg}"/>
${back}
<path d="M16 128c4-24 24-36 48-36s44 12 48 36z" fill="${p.shirt}"/>
<rect x="55" y="74" width="18" height="22" rx="8" fill="${p.skin}"/>
<circle cx="64" cy="58" r="25" fill="${p.skin}"/>
${fringe}
<circle cx="55" cy="60" r="3" fill="#2b2b2b"/><circle cx="73" cy="60" r="3" fill="#2b2b2b"/>
<path d="M56 70q8 6 16 0" stroke="#2b2b2b" stroke-width="3" fill="none" stroke-linecap="round"/>
</svg>
`;
}

// ---------------------------------------------------------------- a tiny PNG writer (for the logo's image diff)

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
/** `pixel(x, y)` → [r, g, b, a] */
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) raw.set(pixel(x + 0.5, y + 0.5), y * (size * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const coverPx = d => Math.max(0, Math.min(1, 0.5 - d)); // anti-aliased edge, d in pixels
function over(base, color, a) {
  const [r, g, b] = hex(color);
  return [base[0] + (r - base[0]) * a, base[1] + (g - base[1]) * a, base[2] + (b - base[2]) * a, Math.max(base[3], 255 * a)];
}
/** A jar with a leaf: light, or the dark-theme variant. */
function logo(dark) {
  // Drawn on a 96-unit grid, scaled up to S pixels (edges stay one pixel soft).
  const S = 240, k = S / 96;
  const cover = d => coverPx(d * k);
  return png(S, (px0, py0) => {
    const x = px0 / k, y = py0 / k;
    let px = dark ? [...hex('#1e2633'), 255] : [255, 255, 255, 0];
    const disc = Math.hypot(x - 48, y - 48) - 44;
    px = over(px, dark ? '#2c3a4f' : '#fff3e0', cover(disc));
    // jar body (rounded rectangle) and lid
    const bx = Math.max(Math.abs(x - 48) - 16, 0), by = Math.max(Math.abs(y - 56) - 16, 0);
    px = over(px, dark ? '#f0a35e' : '#e8833a', cover(Math.hypot(bx, by) - 6));
    const lx = Math.max(Math.abs(x - 48) - 18, 0), ly = Math.max(Math.abs(y - 30) - 4, 0);
    px = over(px, dark ? '#cfd8e3' : '#6b4f3a', cover(Math.hypot(lx, ly) - 2));
    // leaf on the jar
    const leaf = Math.hypot(x - 44, y - 56) + Math.hypot(x - 54, y - 48) - 16;
    px = over(px, dark ? '#8fd694' : '#3f9a4b', cover(leaf));
    return px.map(Math.round);
  });
}

// ---------------------------------------------------------------- git

const NOW = Math.floor(Date.now() / 60000) * 60; // to the minute
const BASE_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};
const FLAGS = ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main'];

// The story's clock, in hours ago: set by each commit, merge or tag. Every
// other command (checkout, branch, push, fetch...) runs at that time too, so
// the reflog reads in order instead of mixing made-up dates with "now".
let clock = 21 * 24;
const at = hoursAgo => `${NOW - Math.round(hoursAgo * 3600)} +0000`;
function git(cwd, args, env = {}) {
  return execFileSync('git', [...FLAGS, ...args], { cwd, env: { ...BASE_ENV, GIT_COMMITTER_DATE: at(clock), ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function as(who, hoursAgo) {
  const p = PEOPLE[who];
  const date = at(hoursAgo);
  clock = hoursAgo;
  return {
    GIT_AUTHOR_NAME: p.name, GIT_AUTHOR_EMAIL: p.email, GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: p.name, GIT_COMMITTER_EMAIL: p.email, GIT_COMMITTER_DATE: date,
  };
}
function write(repo, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(repo, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}
/** Writes `files`, then commits everything as `who`, `hoursAgo` hours ago. */
function commit(repo, who, hoursAgo, message, files = {}) {
  write(repo, files);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message], as(who, hoursAgo));
}
function merge(repo, who, hoursAgo, branch, message) {
  git(repo, ['merge', '-q', '--no-ff', branch, '-m', message], as(who, hoursAgo));
}
const H = 1, D = 24;
const checkout = (repo, ...a) => git(repo, ['checkout', '-q', ...a]);

// ---------------------------------------------------------------- the files

const T = {
  pkg: v => JSON.stringify({
    name: 'pantry', version: v, description: 'Recipes, scaling and shopping lists',
    type: 'module', main: 'dist/index.js',
    scripts: { build: 'tsc', test: 'vitest run' },
    devDependencies: { typescript: '^5.6.0', vitest: '^2.1.0' },
  }, null, 2) + '\n',
  tsconfig: JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true, outDir: 'dist' }, include: ['src'] }, null, 2) + '\n',
  gitignore: 'node_modules/\ndist/\n',
  readme1: `# Pantry

Recipes, scaling and shopping lists, as a small TypeScript library.
`,
  readme2: `# Pantry

Recipes, scaling and shopping lists, as a small TypeScript library.

## Usage

\`\`\`ts
import { scale } from 'pantry';

const forSix = scale(pancakes, 6);
\`\`\`

## Development

\`\`\`sh
npm install
npm test
\`\`\`
`,
  index1: `export type { Recipe, Ingredient } from './recipe';
export { scale } from './recipe';
`,
  index2: `export type { Recipe, Ingredient } from './recipe';
export { scale } from './recipe';
export { convert } from './units';
export { search } from './search';
export { parseAmount } from './parse';
`,
  recipe1: `import type { Unit } from './units';

export interface Ingredient {
  name: string;
  amount: number;
  unit: Unit;
}

export interface Recipe {
  title: string;
  servings: number;
  ingredients: Ingredient[];
  steps: string[];
}

export function scale(recipe: Recipe, servings: number): Recipe {
  const factor = servings / recipe.servings;
  return {
    ...recipe,
    servings,
    ingredients: recipe.ingredients.map(i => ({ ...i, amount: i.amount * factor })),
  };
}
`,
  units1: `export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'cup';

const TO_BASE: Record<Unit, number> = {
  g: 1,
  kg: 1000,
  ml: 1,
  l: 1000,
  tsp: 5,
  tbsp: 15,
  cup: 240,
};

export function convert(amount: number, from: Unit, to: Unit): number {
  return (amount * TO_BASE[from]) / TO_BASE[to];
}
`,
  search1: `import type { Recipe } from './recipe';

export function indexByIngredient(recipes: Recipe[]): Map<string, Recipe[]> {
  const index = new Map<string, Recipe[]>();
  for (const recipe of recipes) {
    for (const { name } of recipe.ingredients) {
      const list = index.get(name) ?? [];
      list.push(recipe);
      index.set(name, list);
    }
  }
  return index;
}
`,
  searchRank: `
/** Recipes that use any of \`have\`, the ones that use the most first. */
export function search(recipes: Recipe[], have: string[]): Recipe[] {
  const wanted = new Set(have);
  const score = (r: Recipe) => r.ingredients.filter(i => wanted.has(i.name)).length;
  return recipes
    .filter(r => score(r) > 0)
    .sort((a, b) => score(b) - score(a));
}
`,
  searchTest: `import { describe, expect, it } from 'vitest';
import { search } from '../src/search';

const recipe = (title: string, ...names: string[]) => ({
  title,
  servings: 2,
  steps: [],
  ingredients: names.map(name => ({ name, amount: 1, unit: 'g' as const })),
});

describe('search', () => {
  it('ranks recipes by how many ingredients you have', () => {
    const soup = recipe('Soup', 'onion', 'carrot', 'stock');
    const salad = recipe('Salad', 'carrot', 'lettuce');
    expect(search([salad, soup], ['onion', 'carrot']).map(r => r.title)).toEqual(['Soup', 'Salad']);
  });

  it('leaves out recipes with none of them', () => {
    expect(search([recipe('Toast', 'bread')], ['rice'])).toEqual([]);
  });
});
`,
  parse1: `const FRACTION = /^(\\d+)\\/(\\d+)$/;

/** "2", "1.5" or "3/4" → a number. */
export function parseAmount(text: string): number {
  const fraction = FRACTION.exec(text.trim());
  if (fraction) return Number(fraction[1]) / Number(fraction[2]);
  const value = Number(text);
  if (Number.isNaN(value)) throw new Error(\`not an amount: \${text}\`);
  return value;
}
`,
  list1: `import type { Ingredient, Recipe } from './recipe';

/** Everything the recipes need, one row per ingrdient. */
export function shoppingList(recipes: Recipe[]): Ingredient[] {
  return recipes.flatMap(r => r.ingredients);
}
`,
  list3: `import type { Ingredient, Recipe } from './recipe';

/** Everything the recipes need, one row per ingredient and unit. */
export function shoppingList(recipes: Recipe[]): Ingredient[] {
  const rows = new Map<string, Ingredient>();
  for (const { name, amount, unit } of recipes.flatMap(r => r.ingredients)) {
    const key = \`\${name}|\${unit}\`;
    const row = rows.get(key);
    if (row) row.amount += amount;
    else rows.set(key, { name, amount, unit });
  }
  return [...rows.values()];
}
`,
  list4: `import type { Ingredient, Recipe } from './recipe';

const AISLES: Record<string, string> = {
  flour: 'Baking', sugar: 'Baking', milk: 'Dairy', butter: 'Dairy', egg: 'Dairy',
  onion: 'Vegetables', carrot: 'Vegetables', lettuce: 'Vegetables',
};

/** Everything the recipes need, one row per ingredient and unit. */
export function shoppingList(recipes: Recipe[]): Ingredient[] {
  const rows = new Map<string, Ingredient>();
  for (const { name, amount, unit } of recipes.flatMap(r => r.ingredients)) {
    const key = \`\${name}|\${unit}\`;
    const row = rows.get(key);
    if (row) row.amount += amount;
    else rows.set(key, { name, amount, unit });
  }
  return [...rows.values()];
}

/** The list grouped by supermarket aisle ("Other" for the rest). */
export function byAisle(list: Ingredient[]): Map<string, Ingredient[]> {
  const groups = new Map<string, Ingredient[]>();
  for (const row of list) {
    const aisle = AISLES[row.name] ?? 'Other';
    groups.set(aisle, [...(groups.get(aisle) ?? []), row]);
  }
  return groups;
}
`,
  theme1: `export type Theme = 'light' | 'dark';

export function preferredTheme(): Theme {
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
`,
  theme2: `export type Theme = 'light' | 'dark';

const KEY = 'pantry.theme';

export function preferredTheme(): Theme {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function saveTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
}
`,
  changelog: `# Changelog

## 0.2.1

- Search matches ingredients whatever their case ("Onion" finds "onion").

## 0.2.0

- Search recipes by the ingredients you have.
- Logo.
`,
  contributing: `# Contributing

1. Fork and clone the repository.
2. \`npm install\`, then \`npm test\` before you open a pull request.
3. One change per pull request, with a test when it fixes a bug.
`,
};
const edit = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`edit: ${JSON.stringify(from)} not found`);
  return text.replace(from, to);
};

// shopping list: a "wip" note at the end, and a "fixup!" for a typo at the top
// (apart, so an autosquash rebase can reorder them)
T.list2 = T.list1 + '\n// TODO: merge duplicate ingredients\n';
T.list2fixed = edit(T.list2, 'ingrdient', 'ingredient');
// recipe: scaling fix
T.recipe2 = edit(T.recipe1, 'amount: i.amount * factor', 'amount: Math.round(i.amount * factor * 1000) / 1000');
// units: rounding fix, then two edits of the same lines on two branches (a merge conflict)
T.units2 = edit(T.units1, 'return (amount * TO_BASE[from]) / TO_BASE[to];', 'return Math.round(((amount * TO_BASE[from]) / TO_BASE[to]) * 100) / 100;');
T.unitsPinch = edit(edit(T.units2,
  "export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'cup';",
  "export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'cup' | 'pinch' | 'dash';"),
  '  cup: 240,\n', '  cup: 240,\n  pinch: 0.3,\n  dash: 0.6,\n');
T.unitsImperial = edit(edit(T.units2,
  "export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'cup';",
  "export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'cup' | 'oz' | 'lb';"),
  '  cup: 240,\n', '  cup: 240,\n  oz: 28.35,\n  lb: 453.6,\n');
T.unitsMetric = T.unitsImperial + `
/** Imperial units shown in their metric equivalent. */
export const METRIC: Partial<Record<Unit, Unit>> = { oz: 'g', lb: 'kg', cup: 'ml' };
`;
// search: ranking, then (on origin) a cache and case-insensitive matching
T.search2 = T.search1 + T.searchRank;
T.search3 = edit(edit(T.search2,
  'export function indexByIngredient(recipes: Recipe[]): Map<string, Recipe[]> {\n  const index',
  'const cache = new WeakMap<Recipe[], Map<string, Recipe[]>>();\n\nexport function indexByIngredient(recipes: Recipe[]): Map<string, Recipe[]> {\n  const cached = cache.get(recipes);\n  if (cached) return cached;\n  const index'),
  '  }\n  return index;\n}', '  }\n  cache.set(recipes, index);\n  return index;\n}');
const ignoreCase = text => edit(edit(text,
  'const wanted = new Set(have);', 'const wanted = new Set(have.map(h => h.toLowerCase()));'),
  'wanted.has(i.name)', 'wanted.has(i.name.toLowerCase())');
T.search4 = ignoreCase(T.search3);
T.search2ci = ignoreCase(T.search2);
// parse: unicode fractions (the hotfix in the linked worktree)
T.parse2 = edit(edit(T.parse1,
  'const FRACTION', "const VULGAR: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3 };\nconst FRACTION"),
  '  const fraction = FRACTION', '  if (text.trim() in VULGAR) return VULGAR[text.trim()];\n  const fraction = FRACTION');

// ---------------------------------------------------------------- history

git(ROOT, ['init', '-q', '--bare', ORIGIN]);
git(ROOT, ['init', '-q', WORK]);
const W = WORK;
git(W, ['config', 'user.name', PEOPLE.sam.name]);
git(W, ['config', 'user.email', PEOPLE.sam.email]);
git(W, ['remote', 'add', 'origin', ORIGIN]);

commit(W, 'ann', 21 * D, 'chore: scaffold the project', {
  'package.json': T.pkg('0.1.0'), 'tsconfig.json': T.tsconfig, '.gitignore': T.gitignore,
  'README.md': T.readme1, 'src/index.ts': T.index1, 'src/recipe.ts': T.recipe1,
});
commit(W, 'bo', 20 * D + 3 * H, 'feat: units and conversion', { 'src/units.ts': T.units1 });
commit(W, 'ann', 19 * D + 5 * H, 'docs: usage and development in the README', { 'README.md': T.readme2 });
git(W, ['tag', '-a', 'v0.1.0', '-m', 'Pantry 0.1.0'], as('ann', 19 * D + 4 * H));

checkout(W, '-b', 'feature/search');
commit(W, 'bo', 18 * D + 2 * H, 'feat(search): index recipes by ingredient', { 'src/search.ts': T.search1 });
commit(W, 'bo', 17 * D + 6 * H, 'feat(search): rank by matching ingredients', { 'src/search.ts': T.search2 });
commit(W, 'bo', 16 * D + 1 * H, 'test(search): ranking cases', { 'test/search.test.ts': T.searchTest });
checkout(W, 'main');
commit(W, 'cara', 17 * D, 'fix(units): round converted amounts', { 'src/units.ts': T.units2 });
merge(W, 'ann', 15 * D + 4 * H, 'feature/search', "Merge branch 'feature/search'");

checkout(W, '-b', 'fix/scaling');
commit(W, 'cara', 14 * D + 2 * H, 'fix: scale servings without floating-point noise', { 'src/recipe.ts': T.recipe2 });
checkout(W, 'main');
commit(W, 'ann', 13 * D + 7 * H, 'feat: parse amounts like 3/4', { 'src/parse.ts': T.parse1, 'src/index.ts': T.index2 });
merge(W, 'ann', 13 * D + 2 * H, 'fix/scaling', "Merge branch 'fix/scaling'");
git(W, ['branch', '-q', '-d', 'fix/scaling']);
commit(W, 'ann', 12 * D, 'feat: logo', { 'assets/logo.png': logo(false) });
commit(W, 'eva', 11 * D + 3 * H, 'chore: release 0.2.0', { 'package.json': T.pkg('0.2.0') });
git(W, ['tag', '-a', 'v0.2.0', '-m', 'Pantry 0.2.0'], as('eva', 11 * D + 3 * H));
git(W, ['branch', 'release/0.2']);

checkout(W, '-b', 'feature/shopping-list');
commit(W, 'dan', 10 * D + 2 * H, 'feat(list): shopping list from recipes', { 'src/shopping-list.ts': T.list1 });
commit(W, 'dan', 9 * D + 5 * H, 'wip', { 'src/shopping-list.ts': T.list2 });
commit(W, 'dan', 8 * D + 1 * H, 'fixup! feat(list): shopping list from recipes', { 'src/shopping-list.ts': T.list2fixed });
commit(W, 'dan', 7 * D + 4 * H, 'feat(list): merge duplicate ingredients', { 'src/shopping-list.ts': T.list3 });
checkout(W, 'main');
commit(W, 'eva', 9 * D + 7 * H, 'feat: logo for dark themes', { 'assets/logo.png': logo(true) });
checkout(W, '-b', 'feature/imperial-units');
commit(W, 'cara', 6 * D + 5 * H, 'feat(units): ounces and pounds', { 'src/units.ts': T.unitsImperial });
commit(W, 'cara', 5 * D + 2 * H, 'feat(units): metric equivalents', { 'src/units.ts': T.unitsMetric });
checkout(W, 'main');
commit(W, 'bo', 5 * D + 6 * H, 'feat(units): pinch and dash', { 'src/units.ts': T.unitsPinch });
git(W, ['branch', 'hotfix/unicode-fractions']);

// Pushed: main, the tags, release/0.2, the shopping list and the merged search
// branch (so it can be deleted from origin), each tracking its upstream.
git(W, ['push', '-q', '-u', 'origin', 'main', 'release/0.2', 'feature/shopping-list', 'feature/search']);
git(W, ['push', '-q', 'origin', '--tags']);

// Teammates push while "you" work: origin/main gets two commits, release/0.2
// a patch release, and a branch that only exists on origin.
git(ROOT, ['clone', '-q', ORIGIN, TEAMMATE]);
const M = TEAMMATE;
commit(M, 'bo', 6 * H, 'perf(search): cache the ingredient index', { 'src/search.ts': T.search3 });
commit(M, 'ann', 2 * H, 'fix(search): match ingredients ignoring case', { 'src/search.ts': T.search4 });
checkout(M, 'release/0.2');
commit(M, 'eva', 4 * D, 'fix(search): match ingredients ignoring case (backport)', { 'src/search.ts': T.search2ci });
commit(M, 'eva', 3 * D + 20 * H, 'chore: release 0.2.1', { 'package.json': T.pkg('0.2.1'), 'CHANGELOG.md': T.changelog });
git(M, ['tag', '-a', 'v0.2.1', '-m', 'Pantry 0.2.1'], as('eva', 3 * D + 20 * H));
checkout(M, '-b', 'feature/dark-mode', 'origin/main');
commit(M, 'eva', 2 * D + 5 * H, 'feat(theme): follow the system theme', { 'src/theme.ts': T.theme1 });
commit(M, 'eva', 1 * D + 3 * H, 'feat(theme): remember the chosen theme', { 'src/theme.ts': T.theme2 });
git(M, ['push', '-q', 'origin', 'main', 'release/0.2', 'feature/dark-mode', '--tags']);
rmSync(TEAMMATE, { recursive: true, force: true });

// Local work not pushed yet: one commit on main (so main has diverged from
// origin/main) and one on the shopping list.
checkout(W, 'feature/shopping-list');
commit(W, 'dan', 20 * H, 'feat(list): group by aisle', { 'src/shopping-list.ts': T.list4 });
checkout(W, 'main');
commit(W, 'sam', 3 * H, 'docs: contributing guide', { 'CONTRIBUTING.md': T.contributing });
git(W, ['fetch', '-q', 'origin']);

// The hotfix, checked out in a linked worktree next to the repository.
git(W, ['worktree', 'add', '-q', HOTFIX, 'hotfix/unicode-fractions']);
commit(HOTFIX, 'ann', 1 * D + 6 * H, 'fix(parse): ½, ¼, ¾ and ⅓', { 'src/parse.ts': T.parse2 });

// A stash, then Working Changes: one staged file, one changed, one new.
const clean = args.includes('--clean');
write(W, { 'README.md': T.readme2 + '\n## Tags\n\nRecipes can carry tags (vegetarian, quick...).\n' });
git(W, ['stash', 'push', '-q', '-m', 'idea: tags on recipes'], as('sam', 1 * H));
if (!clean) write(W, { 'src/search.ts': edit(T.search2, 'export function indexByIngredient', '/** Ingredient name → the recipes that use it. */\nexport function indexByIngredient') });
if (!clean) git(W, ['add', 'src/search.ts']);
if (!clean) write(W, {
  'src/recipe.ts': edit(T.recipe2, '  steps: string[];\n', '  steps: string[];\n  tags?: string[];\n'),
  'notes.md': '# Notes\n\n- Ask Eva about the dark logo on the website.\n',
});

// ---------------------------------------------------------------- pictures

if (!args.includes('--no-avatars')) {
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'avatars');
  mkdirSync(dir, { recursive: true });
  for (const p of Object.values(PEOPLE)) writeFileSync(join(dir, `${p.email}.svg`), avatarSvg(p));
  console.log(`Pictures: ${dir} (${Object.values(PEOPLE).map(p => p.email).join(', ')})`);
}

console.log(`Demo repository: ${WORK}
  origin:   ${ORIGIN}
  worktree: ${HOTFIX} (hotfix/unicode-fractions)
Open it with:  code --profile "Graphx demo" "${WORK}"`);
