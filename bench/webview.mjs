#!/usr/bin/env node
// The webview half of the benchmarks: the built graph webview (webview-ui/dist)
// in headless Chrome, fed the payloads MainPanel would post for a benchmark
// repository, driven over the DevTools protocol (no dependency: Node's
// WebSocket). Measures, per window size:
//   - load: logData to the next painted frame (a first load; a refresh is the same work)
//   - scroll: main-thread work per frame (script / layout / style, from
//     Performance.getMetrics, so independent of vsync) and frame intervals
//   - Load more: a logAppend to the next painted frame
//   - DOM nodes and JS heap after the load
// Writes bench/results/<label>-webview.json.
//
//   npm run build:webview && node bench/webview.mjs [--size 100000 | --repo <path>] [--label x] [--runs 5]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const size = Number(opt('size', '100000'));
const repoPath = opt('repo') ? resolve(opt('repo')) : join(here, '.repos', `synthetic-${size}`);
const label = opt('label', new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
const runs = Number(opt('runs', '5'));
const windows = opt('windows', '200,1000,5000').split(',').map(Number);
const APPEND = 50;
/** --profile: CPU profile of one scroll of the largest window, top functions printed and the .cpuprofile written. */
const profileScroll = args.includes('--profile');

// --dist <dir>: another build of the webview, e.g. an unminified one for profiling
// (cd webview-ui && npx vite build --minify false --outDir dist-bench).
const dist = opt('dist') ? resolve(opt('dist')) : join(root, 'webview-ui', 'dist');
if (!existsSync(join(dist, 'main.js'))) throw new Error('webview-ui/dist/main.js missing: run npm run build:webview first');
if (!existsSync(join(repoPath, '.git'))) throw new Error(`no repository at ${repoPath} (npm run bench -- --sizes ${size} generates it)`);

// ── Payloads, laid out by the same code as the backend bench ──
const outfile = join(here, '.out', 'suite.cjs');
await esbuild.build({
  entryPoints: [join(here, 'suite.ts')], outfile, bundle: true, platform: 'node', format: 'cjs',
  target: 'node20', external: ['vscode'], logLevel: 'warning', mainFields: ['module', 'main'],
});
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_SYSTEM = '/dev/null';
const { webviewPayloads } = createRequire(import.meta.url)(outfile);
const { branchData, logData, append } = await webviewPayloads(repoPath, windows, APPEND);
const payloads = new Map([['branchData', JSON.stringify(branchData)]]);
for (const w of windows) payloads.set(`log-${w}`, JSON.stringify(logData[w]));
if (append) payloads.set('append', JSON.stringify(append));

// ── Static server: the harness, the built webview, the payloads ──
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const codicons = join(root, 'node_modules', '@vscode', 'codicons', 'dist');
const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let body;
  let file;
  if (url === '/' || url === '/harness.html') file = join(here, 'webview', 'harness.html');
  else if (url === '/codicon.css' || url.startsWith('/codicon.')) file = join(codicons, url.slice(1));
  else if (url.startsWith('/dist/')) file = join(dist, url.slice('/dist/'.length));
  else if (url.startsWith('/payload/')) body = payloads.get(url.slice('/payload/'.length).replace(/\.json$/, ''));
  if (file && file.startsWith(root) && existsSync(file)) body = readFileSync(file);
  if (body === undefined) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file ?? '.json')] ?? 'application/octet-stream' });
  res.end(body);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ── Headless Chrome over the DevTools protocol ──
const chromePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && existsSync(p));
if (!chromePath) throw new Error('no Chrome found (set CHROME_PATH)');
const profile = mkdtempSync(join(tmpdir(), 'ggn-bench-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--window-size=1600,1000', '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let err = '';
  chrome.stderr.on('data', d => {
    err += d;
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
    if (m) res(m[1]);
  });
  chrome.on('exit', code => rej(new Error(`Chrome exited (${code}): ${err}`)));
});
const browserPort = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${browserPort}/json/list`)).json();
const page = targets.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 0;
const pending = new Map();
const events = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id !== undefined) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.rej(new Error(`${m.error.message}`)); else p.res(m.result);
  } else events.push(m);
};
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++nextId;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const metrics = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
/** Main-thread work between two metric snapshots, in ms. */
const work = (a, b) => ({
  script: (b.ScriptDuration - a.ScriptDuration) * 1000,
  layout: (b.LayoutDuration - a.LayoutDuration) * 1000,
  style: (b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000,
  task: (b.TaskDuration - a.TaskDuration) * 1000,
});
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Performance.enable');

async function freshPage() {
  await cdp('Page.navigate', { url: `${base}/harness.html` });
  // Ready when the webview has asked for its log.
  for (let i = 0; i < 400; i++) {
    const ready = await evaluate('!!window.__bench && document.querySelector("#app").children.length > 0').catch(() => false);
    if (ready) break;
    await new Promise(r => setTimeout(r, 25));
  }
  await evaluate(`__bench.init('branchData')`);
  await evaluate(`__bench.prefetch(${JSON.stringify([...payloads.keys()])})`);
}

const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const r1 = x => Math.round(x * 10) / 10;

const results = [];
console.log(`webview bench "${label}": ${repoPath.split(/[\\/]/).pop()}, ${runs} runs, ${chromePath.split(/[\\/]/).pop()}`);
for (const w of windows) {
  const loads = [], loadWork = [], scrollWork = [], intervals = [], appends = [], appendWork = [];
  let rows = 0, nodes = 0, heapMB = 0;
  for (let run = 0; run <= runs; run++) {
    await freshPage();
    const m0 = await metrics();
    const loadMs = await evaluate(`__bench.load('log-${w}')`);
    const m1 = await metrics();
    rows = await evaluate('__bench.rows()');
    nodes = await evaluate('__bench.nodes()');
    heapMB = m1.JSHeapUsedSize / 2 ** 20;
    const steps = 120;
    const s0 = await metrics();
    const iv = await evaluate(`__bench.scroll(${steps}, 300)`);
    const s1 = await metrics();
    let ap = null, apWork = null;
    if (w === Math.max(...windows) && payloads.has('append')) {
      const a0 = await metrics();
      ap = await evaluate(`__bench.append('append')`);
      apWork = work(a0, await metrics());
    }
    if (run === 0) continue; // warm-up
    loads.push(loadMs);
    loadWork.push(work(m0, m1));
    const sw = work(s0, s1);
    scrollWork.push({ script: sw.script / steps, layout: sw.layout / steps, style: sw.style / steps, task: sw.task / steps });
    intervals.push(...iv);
    if (ap !== null) { appends.push(ap); appendWork.push(apWork); }
  }
  const med = (list, k) => r1(median(list.map(x => x[k])));
  const sample = {
    window: w, rows, nodes, heapMB: r1(heapMB),
    loadMs: r1(median(loads)), loadScriptMs: med(loadWork, 'script'), loadLayoutMs: med(loadWork, 'layout'), loadStyleMs: med(loadWork, 'style'),
    scrollTaskMsPerFrame: med(scrollWork, 'task'), scrollScriptMsPerFrame: med(scrollWork, 'script'),
    scrollLayoutMsPerFrame: med(scrollWork, 'layout'), scrollStyleMsPerFrame: med(scrollWork, 'style'),
    frameP50: r1(pct(intervals, 0.5)), frameP95: r1(pct(intervals, 0.95)), frameMax: r1(Math.max(...intervals)),
  };
  if (appends.length > 0) Object.assign(sample, { appendMs: r1(median(appends)), appendScriptMs: med(appendWork, 'script'), appendLayoutMs: med(appendWork, 'layout') });
  results.push(sample);
  console.log(`  ${String(w).padStart(5)} rows: load ${sample.loadMs} ms (script ${sample.loadScriptMs}, layout ${sample.loadLayoutMs}, style ${sample.loadStyleMs}); `
    + `scroll/frame ${sample.scrollTaskMsPerFrame} ms (script ${sample.scrollScriptMsPerFrame}, layout ${sample.scrollLayoutMsPerFrame}, style ${sample.scrollStyleMsPerFrame}), `
    + `frames p50 ${sample.frameP50} / p95 ${sample.frameP95} / max ${sample.frameMax} ms; ${nodes} nodes, ${sample.heapMB} MB`
    + (sample.appendMs !== undefined ? `; Load more ${sample.appendMs} ms (script ${sample.appendScriptMs})` : ''));
}

// --files 1000,20000: a commit's changed-files list in the details panel, per size.
if (opt('files')) {
  for (const n of opt('files').split(',').map(Number)) {
    const times = [];
    let nodes = 0;
    for (let run = 0; run <= runs; run++) {
      await freshPage();
      await evaluate(`__bench.load('log-${Math.min(...windows)}')`);
      const ms = await evaluate(`__bench.files(${n})`);
      nodes = await evaluate('__bench.nodes()');
      if (run > 0) times.push(ms);
    }
    if (opt('shot')) {
      const shot = resolve(opt('shot')).replace(/\.png$/, `-files-${n}.png`);
      writeFileSync(shot, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      console.log(`wrote ${shot}`);
    }
    const sample = { files: n, ms: r1(median(times)), nodes };
    results.push(sample);
    console.log(`  ${String(n).padStart(6)} files: details list ${sample.ms} ms, ${nodes} nodes`);
  }
}

// --modal: opening a dialog (the modals are lazy chunks): right after load, and
// once the page has been idle (when they're preloaded).
if (args.includes('--modal')) {
  const cold = [], warm = [];
  for (let run = 0; run <= runs; run++) {
    await freshPage();
    await evaluate(`__bench.load('log-${Math.min(...windows)}')`);
    const c = await evaluate('__bench.modal()');
    await freshPage();
    await evaluate(`__bench.load('log-${Math.min(...windows)}')`);
    await evaluate('new Promise(r => setTimeout(r, 1500))');
    const w = await evaluate('__bench.modal()');
    if (run > 0) { cold.push(c); warm.push(w); }
  }
  const sample = { modalColdMs: r1(median(cold)), modalWarmMs: r1(median(warm)) };
  results.push(sample);
  console.log(`  open a dialog: ${sample.modalColdMs} ms right after load, ${sample.modalWarmMs} ms once idle`);
}

// --diff 1000,3000: a file diff of that many lines in the details panel (plain text: no
// highlighting in the harness).
if (opt('diff')) {
  for (const n of opt('diff').split(',').map(Number)) {
    const times = [];
    const works = [];
    let nodes = 0;
    for (let run = 0; run <= runs; run++) {
      await freshPage();
      await evaluate(`__bench.load('log-${Math.min(...windows)}')`);
      await evaluate('__bench.files(20)');
      await evaluate('__bench.diffPrepare()');
      const m0 = await metrics();
      const ms = await evaluate(`__bench.diffDeliver(${n})`);
      const w = work(m0, await metrics());
      nodes = await evaluate('__bench.nodes()');
      if (process.env.CENSUS && run === 0) console.log(JSON.stringify(await evaluate('__bench.census()')));
      if (process.env.WIDTH && run === 0) console.log('width', await evaluate(`(() => { const p = document.querySelector('.diff-panel'); const a = p.scrollWidth; const st = document.createElement('style'); st.textContent = '.diff-line { content-visibility: visible !important; }'; document.head.append(st); const b = p.scrollWidth; return a + ' vs all laid out ' + b; })()`));
      if (run > 0) { times.push(ms); works.push(w); }
    }
    const pick = k => r1(median(works.map(w => w[k])));
    const sample = { diffLines: n, ms: r1(median(times)), script: pick('script'), layout: pick('layout'), style: pick('style'), nodes };
    results.push(sample);
    console.log(`  ${String(n).padStart(6)}-line diff: ${sample.ms} ms (script ${sample.script}, layout ${sample.layout}, style ${sample.style}), ${nodes} nodes`);
  }
}

// --shot <file.png>: a screenshot of the smallest window after loading (to check the drawing).
if (opt('shot')) {
  await freshPage();
  await evaluate(`__bench.load('log-${Math.min(...windows)}')`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(resolve(opt('shot')), Buffer.from(data, 'base64'));
  console.log(`wrote ${resolve(opt('shot'))}`);
  // And scrolled part-way (the row pool's slots rotated).
  await evaluate('__bench.scroll(7, 301)');
  const scrolled = resolve(opt('shot')).replace(/\.png$/, '-scrolled.png');
  writeFileSync(scrolled, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(`wrote ${scrolled}`);
}

if (profileScroll) {
  const w = Math.max(...windows);
  await freshPage();
  await evaluate(`__bench.load('log-${w}')`);
  await cdp('Profiler.enable');
  await cdp('Profiler.setSamplingInterval', { interval: 100 });
  await cdp('Profiler.start');
  await evaluate('__bench.scroll(120, 300)');
  const { profile } = await cdp('Profiler.stop');
  const pfile = join(here, 'results', `${label}-scroll.cpuprofile`);
  mkdirSync(dirname(pfile), { recursive: true });
  writeFileSync(pfile, JSON.stringify(profile));
  // Self time per function (samples × interval).
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  const self = new Map();
  const dt = profile.timeDeltas;
  profile.samples.forEach((id, i) => {
    const n = byId.get(id);
    const f = n.callFrame;
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  console.log(`\nscroll profile (${w} rows), self time, total ${r1(total)} ms:`);
  for (const [k, v] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${String(r1(v)).padStart(7)} ms  ${k}`);
  console.log(`wrote ${pfile}`);
}

ws.close();
chrome.kill();
server.close();
await new Promise(r => setTimeout(r, 300));
try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold it */ }

mkdirSync(join(here, 'results'), { recursive: true });
const file = join(here, 'results', `${label}-webview.json`);
writeFileSync(file, JSON.stringify({ label, date: new Date().toISOString(), repo: repoPath.split(/[\\/]/).pop(), browser: chromePath.split(/[\\/]/).pop(), runs, results }, null, 2) + '\n');
console.log(`wrote ${file}`);
