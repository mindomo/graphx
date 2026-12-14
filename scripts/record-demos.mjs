#!/usr/bin/env node
// Records the README's clips in a clean VS Code, without anyone at the mouse.
//
//   node scripts/record-demos.mjs [clip|shot|gifs|shots...] [--vsix <file>] [--out resources] [--keep] [--shot]
//
// For each clip it builds the demo repository (scripts/make-demo-repo.mjs),
// starts VS Code with its own empty settings and extensions folders, Graphx
// installed from a .vsix (packaged from this checkout unless --vsix is
// given), and the remote debugging port open. It then drives the window
// through the DevTools protocol (mouse moves, hovers, clicks, keys, also
// inside Graphx's webviews), draws its own cursor (the synthetic input doesn't
// move the real one), records the page with Page.startScreencast, and turns
// the frames into <out>/<clip>.gif with ffmpeg (the Source Control clips
// cropped to the activity bar and side bar, where everything happens) (and an .mp4 of the take in
// the temporary folder, kept with --keep). The README's screenshots are made
// the same way (SHOTS below: set up, then <out>/<shot>.png at twice the
// size, without the cursor). `gifs` names every clip, `shots` every
// screenshot; with no name it makes them all.
//
// The window can sit behind others: the screencast records the page, not the
// screen. Your own VS Code, settings and avatar folder are not touched.
//
//   --shot   set the clip up, save <out>/<clip>-setup.png and stop (no recording)
//   --keep   keep the temporary folder (frames, VS Code profile)
//   --demo   where to build the demo repository (default: <drive>/graphx-demo,
//            a path the clips can show; deleted afterwards)
//
// Needs ffmpeg on PATH and the VS Code `code` command (or VSCODE_EXE).
// scripts/recording-demos.md lists the clips and what each shows.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = name => args.includes(`--${name}`);
const valued = new Set(['--vsix', '--out', '--width', '--height', '--demo']);
const named = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));

const OUT = resolve(opt('out', join(repo, 'resources')));
// The demo repository's folder shows in the clips (worktree paths): keep it
// short and free of user names.
const DEMO = resolve(opt('demo', join(parse(repo).root, 'graphx-demo')));
const WIDTH = Number(opt('width', 1280));
const HEIGHT = Number(opt('height', 760));
const GIF_WIDTH = 1280;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ALT = 1, CTRL = 2, SHIFT = 8;
/** execFileSync that fails with the command's own output. */
function run(cmd, cmdArgs, options = {}) {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  } catch (err) {
    throw new Error(`${cmd} ${cmdArgs.join(' ')}\n${err.stdout ?? ''}${err.stderr ?? ''}`.trim(), { cause: err });
  }
}

// ---------------------------------------------------------------- VS Code

function findVsCode() {
  if (process.env.VSCODE_EXE) return process.env.VSCODE_EXE;
  const cmd = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['code'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
  const root = resolve(dirname(cmd), '..');
  return process.platform === 'win32' ? join(root, 'Code.exe') : join(root, 'code');
}
/** VS Code's CLI script (code.cmd runs Code.exe on it with ELECTRON_RUN_AS_NODE). */
function findCli(exe) {
  const root = dirname(exe);
  const cmd = join(root, 'bin', 'code.cmd');
  if (existsSync(cmd)) {
    const m = /%~dp0\.\.\\([^"]*cli\.js)/.exec(readFileSync(cmd, 'utf8'));
    if (m) return join(root, m[1]);
  }
  return join(root, 'resources', 'app', 'out', 'cli.js');
}
/** Our environment minus anything that would make Code.exe talk to the VS Code we may run inside. */
function cleanEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(VSCODE_|ELECTRON_)/i.test(k)) env[k] = v;
  return { ...env, ...extra };
}

const SETTINGS = {
  'workbench.colorTheme': 'Default Dark Modern',
  'window.zoomLevel': 0,
  'window.restoreWindows': 'none',
  'window.commandCenter': false,
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.enableExperiments': false,
  'workbench.layoutControl.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.editor.empty.hint': 'hidden',
  'chat.disableAIFeatures': true,
  'chat.commandCenter.enabled': false,
  'editor.minimap.enabled': false,
  'breadcrumbs.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.ignoreRecommendations': true,
  'extensions.autoCheckUpdates': false,
  'extensions.autoUpdate': false,
  'workbench.sash.hoverDelay': 60000,
  'git.autofetch': false,
  'git.openRepositoryInParentFolders': 'never',
  'security.workspace.trust.enabled': false,
};

// ---------------------------------------------------------------- DevTools protocol

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
  }
  open() {
    return new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
      this.ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`));
          else p.res(m.result);
        } else for (const fn of this.listeners) fn(m);
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej, method }));
  }
  on(fn) { this.listeners.push(fn); }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

async function waitFor(what, fn, timeoutMs = 60_000, everyMs = 250) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------- one VS Code session

class App {
  constructor(tmp) {
    this.tmp = tmp;
    this.contexts = new Map(); // `${session}:${id}` → { session, id, frameId, origin }
    this.mouse = { x: WIDTH / 2, y: HEIGHT / 2 };
    this.frames = null;
  }

  async start(exe, folder, env, scale = 1) {
    const port = 9300 + Math.floor(Math.random() * 600);
    this.proc = spawn(exe, [
      '--user-data-dir', join(this.tmp, 'profile'),
      '--extensions-dir', join(this.tmp, 'extensions'),
      `--remote-debugging-port=${port}`,
      '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-telemetry',
      // The demo project has no node_modules: no "cannot find module" errors in the status bar.
      '--disable-extension', 'vscode.typescript-language-features',
      '--disable-features=CalculateNativeWinOcclusion',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--new-window', folder,
    ], { env, stdio: 'ignore' });
    const version = await waitFor('the debugging port', async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).json());
    this.cdp = new Cdp(version.webSocketDebuggerUrl);
    await this.cdp.open();
    this.cdp.on(m => this.#event(m));

    const page = await waitFor('the workbench', async () => {
      const { targetInfos } = await this.cdp.send('Target.getTargets');
      return targetInfos.find(t => t.type === 'page' && /workbench\.html/.test(t.url));
    });
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    this.wb = sessionId;
    await this.#instrument(sessionId);
    await this.cdp.send('Page.enable', {}, sessionId);

    await waitFor('the workbench to render', () => this.wbEval(`!!document.querySelector('.monaco-workbench .part.sidebar')`));
    // A fixed page size, whatever the window or the screen's scaling: the
    // recording is exactly WIDTH x HEIGHT.
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: scale, mobile: false }, sessionId);
    await this.wbEval(`window.dispatchEvent(new Event('resize'))`);
    await sleep(500);
    await this.wbEval(CURSOR_JS);
  }

  async #instrument(session) {
    await this.cdp.send('Runtime.enable', {}, session);
    await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session);
  }

  #event(m) {
    const { method, params, sessionId } = m;
    if (method === 'Runtime.executionContextCreated') {
      const c = params.context;
      if (c.auxData?.isDefault) this.contexts.set(`${sessionId}:${c.id}`, { session: sessionId, id: c.id, frameId: c.auxData.frameId, origin: c.origin });
    } else if (method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(`${sessionId}:${params.executionContextId}`);
    } else if (method === 'Runtime.executionContextsCleared') {
      for (const [k, c] of this.contexts) if (c.session === sessionId) this.contexts.delete(k);
    } else if (method === 'Target.attachedToTarget') {
      this.#instrument(params.sessionId).catch(() => {});
    } else if (method === 'Page.screencastFrame' && this.frames) {
      const file = join(this.frames.dir, `f${String(this.frames.list.length).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(params.data, 'base64'));
      this.frames.list.push({ file, ts: params.metadata.timestamp });
      this.cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(() => {});
    }
  }

  async evalIn(ctx, expression) {
    const r = await this.cdp.send('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true }, ctx.session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async wbEval(expression) {
    const r = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.wb);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /**
   * The webview whose document matches `test` (an expression), with its
   * offset in the workbench: the webview's outer iframe (found by the
   * webview id in its src) plus the inner content frame's position in it.
   */
  async webview(test, timeoutMs = 60_000) {
    return waitFor(`a webview with ${test}`, async () => {
      for (const ctx of this.contexts.values()) {
        if (ctx.session === this.wb && !ctx.origin.startsWith('vscode-webview')) continue;
        const href = await this.evalIn(ctx, `(${test}) ? location.href : ''`).catch(() => '');
        if (!href) continue;
        const id = new URL(href).searchParams.get('id');
        const outer = await this.iframeRect(id);
        if (!outer || outer.w === 0) continue;
        let inner = { x: 0, y: 0 };
        for (const o of this.contexts.values()) {
          if (o === ctx || !o.origin.startsWith('vscode-webview')) continue;
          const r = await this.evalIn(o, `(() => {
            if (!location.href.includes(${JSON.stringify(`id=${id}`)})) return null;
            const f = document.getElementById('active-frame');
            if (!f) return null;
            const r = f.getBoundingClientRect();
            return { x: r.x, y: r.y };
          })()`).catch(() => null);
          if (r) { inner = r; break; }
        }
        return new Webview(this, ctx, id, inner);
      }
      return null;
    }, timeoutMs);
  }

  /** Where the webview `id`'s outer iframe is in the workbench now. */
  iframeRect(id) {
    return this.wbEval(`(() => {
      const f = [...document.querySelectorAll('iframe')].find(f => f.src.includes(${JSON.stringify(`id=${id}`)}));
      if (!f) return null;
      const r = f.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    })()`);
  }

  // ---- input

  async #mouse(type, x, y, extra = {}) {
    await this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra }, this.wb);
  }
  async moveTo(x, y, ms = 650, onStep) {
    if (process.env.RECORD_TRACE) console.log(`  move ${Math.round(x)},${Math.round(y)}`);
    const from = { ...this.mouse };
    const steps = Math.max(1, Math.round(ms / 16));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; // ease in-out
      const px = from.x + (x - from.x) * e;
      const py = from.y + (y - from.y) * e;
      const start = Date.now();
      await Promise.all([this.#mouse('mouseMoved', px, py), this.wbEval(`window.__demoCursor(${px}, ${py})`), onStep?.(px, py)]);
      await sleep(Math.max(0, 16 - (Date.now() - start)));
    }
    this.mouse = { x, y };
  }
  async click(x, y, { modifiers = 0, count = 1, ms, button = 'left' } = {}) {
    if (x !== undefined) await this.moveTo(x, y, ms);
    ({ x, y } = this.mouse);
    await this.wbEval(`window.__demoClick(${x}, ${y})`);
    const buttons = button === 'right' ? 2 : 1;
    for (let n = 1; n <= count; n++) {
      await this.#mouse('mousePressed', x, y, { button, buttons, clickCount: n, modifiers });
      await sleep(70);
      await this.#mouse('mouseReleased', x, y, { button, buttons: 0, clickCount: n, modifiers });
      if (n < count) await sleep(90);
    }
  }
  /** Presses the left button at one point, moves to another and lets go (a real drag, e.g. a selection). */
  async drag(from, to, ms = 600) {
    await this.moveTo(from.x, from.y, ms);
    await this.#mouse('mousePressed', from.x, from.y, { button: 'left', buttons: 1, clickCount: 1 });
    const steps = Math.max(1, Math.round(ms / 16));
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps, y = from.y + ((to.y - from.y) * i) / steps;
      await Promise.all([this.#mouse('mouseMoved', x, y, { button: 'left', buttons: 1 }), this.wbEval(`window.__demoCursor(${x}, ${y})`)]);
      await sleep(16);
    }
    await this.#mouse('mouseReleased', to.x, to.y, { button: 'left', buttons: 0, clickCount: 1 });
    this.mouse = { ...to };
  }
  /** Scrolls what is under the cursor, in a few steps (negative = up). */
  async wheel(deltaY, steps = 6) {
    for (let i = 0; i < steps; i++) {
      await this.#mouse('mouseWheel', this.mouse.x, this.mouse.y, { deltaX: 0, deltaY: deltaY / steps });
      await sleep(40);
    }
  }

  /**
   * Drags one element of a webview onto another with the page's own drag
   * events (synthetic input doesn't start a native drag) and a copy of the
   * dragged element following the cursor.
   */
  async dragLabel(view, fromExpr, toExpr) {
    const from = await view.point(fromExpr);
    const to = await view.point(toExpr);
    const o = await view.origin();
    await this.moveTo(from.x, from.y, 800);
    await sleep(300);
    await view.eval(`(() => {
      const src = ${fromExpr};
      window.__drag = { src, dt: new DataTransfer() };
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__drag.dt }));
      const r = src.getBoundingClientRect();
      const ghost = src.cloneNode(true);
      Object.assign(ghost.style, { position: 'fixed', left: '0', top: '0', margin: '0', opacity: '0.8', pointerEvents: 'none', zIndex: '99999', width: r.width + 'px' });
      document.body.append(ghost);
      window.__drag.ghost = ghost;
      window.__drag.grab = { dx: ${from.x - o.x} - r.left, dy: ${from.y - o.y} - r.top };
      return true;
    })()`);
    const ox = o.x, oy = o.y;
    await this.moveTo(to.x, to.y, 1300, (px, py) => view.eval(`(() => {
      const d = window.__drag;
      d.ghost.style.transform = 'translate(' + (${px - ox} - d.grab.dx) + 'px,' + (${py - oy} - d.grab.dy) + 'px)';
      const over = document.elementFromPoint(${px - ox}, ${py - oy});
      if (over) over.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: d.dt, clientX: ${px - ox}, clientY: ${py - oy} }));
      return true;
    })()`));
    await sleep(500);
    await view.eval(`(() => {
      const d = window.__drag;
      const target = ${toExpr};
      const init = { bubbles: true, cancelable: true, dataTransfer: d.dt, clientX: ${to.x - ox}, clientY: ${to.y - oy} };
      target.dispatchEvent(new DragEvent('dragover', init));
      target.dispatchEvent(new DragEvent('drop', init));
      d.src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: d.dt }));
      d.ghost.remove();
      delete window.__drag;
      return true;
    })()`);
  }

  async key(key, { code = key, keyCode, modifiers = 0, text } = {}) {
    const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
    await this.cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...base }, this.wb);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.wb);
  }
  async type(text, perCharMs = 70) {
    for (const ch of text) {
      await this.cdp.send('Input.insertText', { text: ch }, this.wb);
      await sleep(perCharMs);
    }
  }
  /** Workbench element's centre (an expression giving an Element). */
  async wbPoint(elementExpr) {
    return waitFor(`workbench element ${elementExpr}`, () => this.wbEval(`(() => {
      const el = ${elementExpr};
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    })()`), 15_000);
  }

  // ---- layout (before recording: no cursor shown)

  /** Opens or closes a side bar section by its title ("Changes", "Graph", "Graphx"). */
  async section(title, open) {
    await waitFor(`section ${title}`, () => this.wbEval(`(() => {
      const h = [...document.querySelectorAll('.part.sidebar .pane-header')]
        .find(h => h.querySelector('.title')?.textContent.trim() === ${JSON.stringify(title)});
      if (!h) return false;
      if ((h.getAttribute('aria-expanded') === 'true') !== ${open}) h.click();
      return true;
    })()`), 15_000);
  }
  /** Drags the side bar's edge so the side bar is `width` wide. */
  async sideBarWidth(width) {
    const edge = await this.wbEval(`(() => {
      const bar = document.querySelector('.part.sidebar').getBoundingClientRect();
      const sash = [...document.querySelectorAll('.monaco-sash.vertical')]
        .map(s => s.getBoundingClientRect()).find(r => Math.abs(r.x + r.width / 2 - bar.right) < 6 && r.height > 200);
      return sash ? { x: sash.x + sash.width / 2, y: sash.y + sash.height / 2, left: bar.left } : null;
    })()`);
    if (!edge) return;
    await this.#mouse('mouseMoved', edge.x, edge.y);
    await this.#mouse('mousePressed', edge.x, edge.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) await this.#mouse('mouseMoved', edge.x + ((edge.left + width - edge.x) * i) / 10, edge.y, { button: 'left', buttons: 1 });
    await this.#mouse('mouseReleased', edge.left + width, edge.y, { button: 'left', buttons: 0, clickCount: 1 });
    // A click on the empty editor area: the edge otherwise stays highlighted.
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.#mouse(type, WIDTH * 0.75, HEIGHT * 0.5, type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
  }

  // ---- recording

  async startRecording(dir) {
    mkdirSync(dir, { recursive: true });
    this.frames = { dir, list: [] };
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 }, this.wb);
    this.recordStart = Date.now() / 1000;
  }
  async stopRecording() {
    await this.cdp.send('Page.stopScreencast', {}, this.wb);
    const end = Date.now() / 1000;
    const { list } = this.frames;
    this.frames = null;
    return { list, end };
  }
  async screenshot(file, { hideCursor = false } = {}) {
    if (hideCursor) await this.wbEval(`window.__demoCursor(-200, -200)`);
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.wb);
    writeFileSync(file, Buffer.from(data, 'base64'));
  }

  async close() {
    try {
      await Promise.race([this.cdp?.send('Browser.close'), sleep(3000)]);
    } catch { /* already closing */ }
    this.cdp?.close();
    const exited = new Promise(r => this.proc?.once('exit', r));
    if (this.proc?.exitCode === null) {
      await Promise.race([exited, sleep(5000)]);
      if (this.proc.exitCode === null) {
        if (process.platform === 'win32') {
          try { execFileSync('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
        } else this.proc.kill('SIGKILL');
      }
    }
    await sleep(1000); // let Windows release the profile's files
  }
}

class Webview {
  constructor(app, ctx, id, inner) {
    this.app = app;
    this.ctx = ctx;
    this.id = id;
    this.inner = inner;
  }
  eval(expression) { return this.app.evalIn(this.ctx, expression); }
  /** The webview's top-left in the workbench, read again each time (views move when the layout changes). */
  async origin() {
    const r = await this.app.iframeRect(this.id);
    return { x: r.x + this.inner.x, y: r.y + this.inner.y };
  }
  /** Centre (or `at` = [fx, fy] fractions) of the element an expression gives, in workbench coordinates. */
  async point(elementExpr, { at = [0.5, 0.5], timeoutMs = 15_000 } = {}) {
    const p = await waitFor(`webview element ${elementExpr}`, () => this.eval(`(() => {
      const el = ${elementExpr};
      if (!el) return null;
      el.scrollIntoView?.({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return r.width ? { x: r.x + r.width * ${at[0]}, y: r.y + r.height * ${at[1]} } : null;
    })()`), timeoutMs);
    const o = await this.origin();
    return { x: o.x + p.x, y: o.y + p.y };
  }
}

/** `[...document.querySelectorAll(sel)].find(el => el.textContent includes text)` as an expression. */
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
const rowOf = subject => `${byText('.commit-row', subject)}`;

// The cursor the recording shows: a white arrow, and a ring on each click.
// No innerHTML: the workbench enforces Trusted Types.
const CURSOR_JS = `(() => {
  if (window.__demoCursor) return true;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '24'); svg.setAttribute('height', '24'); svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M3 2 L3 19 L7.6 15 L10.8 21.6 L13.6 20.4 L10.5 13.8 L16.6 13.8 Z');
  path.setAttribute('fill', '#ffffff'); path.setAttribute('stroke', '#111111');
  path.setAttribute('stroke-width', '1.3'); path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  const cursor = document.createElement('div');
  Object.assign(cursor.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none',
    transform: 'translate(-100px, -100px)', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.5))' });
  cursor.append(svg);
  const ring = document.createElement('div');
  Object.assign(ring.style, { position: 'fixed', left: '0', top: '0', width: '30px', height: '30px', margin: '-15px 0 0 -15px',
    borderRadius: '50%', border: '2px solid rgba(255, 200, 60, .95)', background: 'rgba(255, 200, 60, .25)',
    zIndex: '2147483646', pointerEvents: 'none', opacity: '0' });
  document.body.append(ring, cursor);
  window.__demoCursor = (x, y) => { cursor.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; };
  window.__demoClick = (x, y) => {
    ring.style.left = x + 'px'; ring.style.top = y + 'px';
    ring.animate([{ opacity: 1, transform: 'scale(.35)' }, { opacity: 0, transform: 'scale(1.3)' }], { duration: 500, easing: 'ease-out' });
  };
  return true;
})()`;

// ---------------------------------------------------------------- clips

/** Source Control with only Graphx open, the side bar 470 px wide; returns the graph webview. */
async function sourceControlGraph(app) {
  await app.key('G', { code: 'KeyG', keyCode: 71, modifiers: CTRL | SHIFT });
  await app.section('Changes', false);
  await app.section('Graph', false);
  await app.section('Graphx', true);
  await app.sideBarWidth(470);
  await sleep(800);
  return app.webview(`document.querySelector('.scope-bar') && document.querySelectorAll('.commit-row').length > 3`);
}
/** The editor graph, opened from the Command Palette, with the side bar hidden; returns its webview. */
async function editorGraph(app) {
  // Source Control set up first, though hidden: a merge conflict shows it again,
  // then with only its Changes open.
  await app.key('G', { code: 'KeyG', keyCode: 71, modifiers: CTRL | SHIFT });
  await app.section('Graph', false);
  await app.section('Graphx', false);
  const test = `document.querySelector('.toolbar') && document.querySelectorAll('.commit-row').length > 3`;
  let graph;
  // Graphx registers its commands once it has started: try again until the
  // Command Palette finds this one.
  for (let attempt = 1; !graph; attempt++) {
    await sleep(1500);
    await app.key('F1', { code: 'F1', keyCode: 112 });
    await sleep(700);
    await app.type('Graphx: Open Graph in Editor', 0);
    await sleep(900);
    await app.key('Enter', { code: 'Enter', keyCode: 13, text: '\r' });
    graph = await app.webview(test, 15_000).catch(err => {
      if (attempt >= 4) throw err;
      return app.key('Escape', { code: 'Escape', keyCode: 27 }).then(() => undefined);
    });
  }
  await app.key('b', { code: 'KeyB', keyCode: 66, modifiers: CTRL }); // hide the side bar
  await sleep(1200);
  return graph;
}
/** Opens the sidebar graph's branch picker. */
async function openPicker(app, graph) {
  const scope = await graph.point(`document.querySelector('.scope-button')`);
  await app.click(scope.x, scope.y, { ms: 700 });
  await sleep(900);
}
const option = text => byText('[role="option"]', text);
const menuItem = text => byText('.context-menu [role="menuitem"]', text);

const CLIPS = {
  /** The graph in Source Control: incoming/outgoing, hover cards, files in place, All branches. */
  main: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      // Ann's picture on her commit: her card.
      const ann = await graph.point(`${rowOf('match ingredients ignoring case')}?.querySelector('.avatar-hit')`);
      await app.moveTo(ann.x, ann.y, 900);
      await sleep(1900);
      // The upstream label: its card.
      const label = await graph.point(byText('.ref-badge', 'origin/main'));
      await app.moveTo(label.x, label.y, 700);
      await sleep(1700);
      // A commit's files open under its row (clicked right of the label's
      // card, which hides once the pointer has left the label).
      const row = await graph.point(rowOf('cache the ingredient index'), { at: [0.72, 0.5] });
      await app.moveTo(row.x, row.y, 700);
      await sleep(450);
      await app.click();
      await sleep(2600);
      const close = await graph.point(`document.querySelector('button[aria-label="Close (Esc)"]')`);
      await app.click(close.x, close.y, { ms: 700 });
      await sleep(600);
      // All branches.
      await openPicker(app, graph);
      const all = await graph.point(option('All branches'));
      await app.click(all.x, all.y, { ms: 600 });
      await sleep(2600);
    },
  },

  /** Bringing fetched commits in: the ↓ chip's menu, Rebase. */
  incoming: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      const chip = await graph.point(`document.querySelector('.count-chip.behind')`);
      await app.moveTo(chip.x, chip.y, 900);
      await sleep(1600);
      await app.click();
      await sleep(1200);
      const rebase = await graph.point(menuItem('Rebase main onto origin/main'));
      await app.moveTo(rebase.x, rebase.y, 600);
      await sleep(700);
      await app.click();
      // Done when nothing is left to pull.
      await waitFor('the rebase', () => graph.eval(`!document.querySelector('.count-chip.behind')`), 30_000);
      await app.moveTo(app.mouse.x - 160, app.mouse.y + 140, 700);
      await sleep(2800);
    },
  },

  /** Working Changes opened in place: staged and unstaged files, a diff, maximize. */
  working_changes: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      const row = await graph.point(`document.querySelector('.wip-label')`);
      await app.click(row.x, row.y, { ms: 900 });
      await sleep(2400);
      const list = await graph.point(`document.querySelector('button[aria-label="View as List"], button[aria-label="View as list"]')`);
      await app.click(list.x, list.y, { ms: 700 });
      await sleep(1300);
      const max = await graph.point(`document.querySelector('button[aria-label="Maximize"]')`);
      await app.click(max.x, max.y, { ms: 700 });
      await sleep(1800);
      const restore = await graph.point(`document.querySelector('button[aria-label="Restore (Esc)"]')`);
      await app.click(restore.x, restore.y, { ms: 600 });
      await sleep(1800);
    },
  },

  /** Worktrees in the branch picker: another worktree's history, the filter, back. */
  worktrees: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      await openPicker(app, graph);
      await sleep(600);
      const wt = await graph.point(option('pantry-hotfix'));
      await app.moveTo(wt.x, wt.y, 800);
      await sleep(900);
      await app.click();
      await sleep(2600);
      await openPicker(app, graph);
      await app.type('feat', 140);
      await sleep(1800);
      const shopping = await graph.point(option('feature/shopping-list'));
      await app.click(shopping.x, shopping.y, { ms: 700 });
      await sleep(2400);
      await openPicker(app, graph);
      const back = await graph.point(option('This branch'));
      await app.click(back.x, back.y, { ms: 600 });
      await sleep(2000);
    },
  },

  /** A branch compared with the current one, from the picker's ⇄ button. */
  compare: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      await openPicker(app, graph);
      const branch = await graph.point(option('feature/shopping-list'), { at: [0.3, 0.5] });
      await app.moveTo(branch.x, branch.y, 800);
      await sleep(700);
      const compare = await graph.point(`document.querySelector('button.row-compare[aria-label="Compare feature/shopping-list with main"]')`);
      await app.moveTo(compare.x, compare.y, 500);
      await sleep(1200);
      await app.click();
      await sleep(3200);
    },
  },

  /** Alt+click a picture: only that person's commits. */
  author: {
    crop: 'sidebar',
    async setup(app) {
      const graph = await sourceControlGraph(app);
      await openPicker(app, graph);
      const all = await graph.point(option('All branches'));
      await app.click(all.x, all.y, { ms: 1 });
      await sleep(1500);
      return { graph };
    },
    async run(app, { graph }) {
      await sleep(900);
      const bo = await graph.point(`${rowOf('cache the ingredient index')}?.querySelector('.avatar-hit')`);
      await app.moveTo(bo.x, bo.y, 1000);
      await sleep(1800);
      await app.click(undefined, undefined, { modifiers: ALT });
      await sleep(2800);
      const back = await graph.point(`document.querySelector('.author-back')`);
      await app.click(back.x, back.y, { ms: 800 });
      await sleep(2000);
    },
  },

  /** Deleting a merged branch, with its remote copy. */
  delete_branch: {
    crop: 'sidebar',
    setup: async app => ({ graph: await sourceControlGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      await openPicker(app, graph);
      const branch = await graph.point(option('feature/search'));
      await app.moveTo(branch.x, branch.y, 800);
      await sleep(500);
      await app.click(undefined, undefined, { button: 'right' });
      await sleep(1000);
      const del = await graph.point(menuItem('Delete Branch'));
      await app.click(del.x, del.y, { ms: 700 });
      await sleep(1300);
      const remote = await graph.point(byText('label', 'Also delete remote branch'));
      await app.click(remote.x, remote.y, { ms: 700 });
      await sleep(2200);
      const ok = await graph.point(`document.querySelector('.danger-btn')`);
      await app.click(ok.x, ok.y, { ms: 700 });
      await waitFor('the delete', () => graph.eval(`!${byText('.ref-badge', 'feature/search')}`), 30_000);
      await sleep(2200);
    },
  },

  /** Editor graph: drag a branch label onto another, merge, and the conflict. */
  drag_merge: {
    demoArgs: ['--clean'],
    setup: async app => ({ graph: await editorGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      await app.dragLabel(graph, byText('.ref-badge', 'feature/imperial-units'), `[...document.querySelectorAll('.commit-row .ref-badge:not(.wip-branch)')].find(el => el.textContent.trim() === 'main')`);
      await sleep(1200);
      const merge = await graph.point(menuItem("Merge 'feature/imperial-units' into 'main'"));
      await app.click(merge.x, merge.y, { ms: 700 });
      await sleep(4000);
    },
  },

  /** Editor graph: check out a branch, then clean it up with an interactive rebase. */
  interactively_rebase: {
    demoArgs: ['--clean'],
    setup: async app => ({ graph: await editorGraph(app) }),
    async run(app, { graph }) {
      await sleep(900);
      const label = await graph.point(`[...document.querySelectorAll('.ref-badge')].find(el => el.textContent.trim() === 'feature/shopping-list')`);
      await app.click(label.x, label.y, { ms: 900, count: 2 });
      await waitFor('the checkout', () => graph.eval(`!!document.querySelector('.badge-head')?.textContent.includes('feature/shopping-list')`), 20_000);
      await sleep(1500);
      const base = await graph.point(rowOf('chore: release 0.2.0'), { at: [0.45, 0.5] });
      await app.moveTo(base.x, base.y, 800);
      await app.click(undefined, undefined, { button: 'right' });
      await sleep(1000);
      const irb = await graph.point(menuItem('Interactively Rebase'));
      await app.click(irb.x, irb.y, { ms: 700 });
      await sleep(1600);
      // Autosquash has already set the fixup! commit; the wip one is melded too.
      for (const subject of ['fixup! feat(list)', 'wip']) {
        const todo = `[...document.querySelectorAll('.todo-item')].find(el => el.querySelector('.todo-subject')?.textContent.trim().startsWith(${JSON.stringify(subject)}))`;
        if (await graph.eval(`${todo}?.querySelector('.action-badge')?.textContent.trim().toLowerCase().startsWith('fixup')`)) continue;
        const badge = await graph.point(`${todo}?.querySelector('.action-badge')`);
        await app.click(badge.x, badge.y, { ms: 700 });
        await sleep(700);
        const fixup = await graph.point(byText('.action-option', 'discard message'));
        await app.click(fixup.x, fixup.y, { ms: 500 });
        await sleep(900);
      }
      const start = await graph.point(byText('button', 'Start Rebase'));
      await app.click(start.x, start.y, { ms: 700 });
      // Done when the rewritten commit shows next to the original (still on origin).
      await waitFor('the rebase', () => graph.eval(`[...document.querySelectorAll('.commit-row')].filter(el => el.textContent.includes('shopping list from recipes') && !el.textContent.includes('fixup!')).length === 2`), 30_000);
      await sleep(900);
      // Back to the top, where the rewritten branch is.
      const top = await graph.point(rowOf('docs: contributing guide'), { at: [0.5, 0.5] });
      await app.moveTo(top.x, top.y, 600);
      await app.wheel(-900);
      await sleep(2600);
    },
  },
};

// ---------------------------------------------------------------- screenshots

/** A commit row, by its whole subject. */
const rowExact = subject => `[...document.querySelectorAll('.commit-row')].find(el => [...el.querySelectorAll('*')].some(c => c.childElementCount === 0 && c.textContent.trim() === ${JSON.stringify(subject)}))`;
/** A ref label, by its whole name (not the Working Changes row's). */
const label = name => `[...document.querySelectorAll('.commit-row .ref-badge:not(.wip-branch)')].find(el => el.textContent.trim() === ${JSON.stringify(name)})`;
/** Waits until the webview's text contains `text`. */
const untilText = (graph, text, ms = 20_000) => waitFor(`"${text}"`, () => graph.eval(`document.body.innerText.includes(${JSON.stringify(text)})`), ms);

/** Opens a commit's Changes in the editor graph's details panel and one of its files. */
async function openFile(app, graph, subject, file) {
  const row = await graph.point(rowExact(subject), { at: [0.45, 0.5] });
  await app.click(row.x, row.y, { ms: 300 });
  await sleep(1200);
  if (await graph.eval(`!!${byText('.top-tab', 'Changes')} && !${byText('.top-tab', 'Changes')}.classList.contains('active')`)) {
    const tab = await graph.point(byText('.top-tab', 'Changes'));
    await app.click(tab.x, tab.y, { ms: 300 });
    await sleep(600);
  }
  const f = await graph.point(`document.querySelector('[data-file-key=${JSON.stringify(file)}]')`);
  await app.click(f.x, f.y, { ms: 300 });
  await sleep(1800);
}
async function diffMode(app, graph, mode) {
  const b = await graph.point(byText('.diff-mode-toggle button', mode));
  await app.click(b.x, b.y, { ms: 300 });
  await sleep(1000);
}
/** Opens the toolbar's Settings menu and one of its items. */
async function settingsItem(app, graph, item) {
  const gear = await graph.point(`document.querySelector('button[aria-label="Settings"]')`);
  await app.click(gear.x, gear.y, { ms: 300 });
  await sleep(600);
  const it = await graph.point(byText('.settings-dropdown .flow-dropdown-item', item));
  await app.click(it.x, it.y, { ms: 300 });
  await sleep(1500);
}
async function viewTab(app, graph, name) {
  const tab = await graph.point(byText('.view-tab', name));
  await app.click(tab.x, tab.y, { ms: 300 });
  await sleep(2500);
}

/**
 * The README's screenshots, all in the editor graph of the clean demo
 * repository. `prepare(git)` runs in the demo repository before VS Code starts.
 */
const SHOTS = {
  stats: { run: (app, { graph }) => viewTab(app, graph, 'Stats') },
  reflog: { run: (app, { graph }) => viewTab(app, graph, 'Reflog') },

  diff: {
    async run(app, { graph }) {
      await openFile(app, graph, 'perf(search): cache the ingredient index', 'src/search.ts');
      await diffMode(app, graph, 'Side by Side');
    },
  },
  diff_reverse: {
    async run(app, { graph }) {
      await openFile(app, graph, 'perf(search): cache the ingredient index', 'src/search.ts');
      await diffMode(app, graph, 'Inline');
      // The first hunk's added lines selected from the gutter, then its button.
      const gutters = `[...[...document.querySelectorAll('.diff-hunk')][0].querySelectorAll('.diff-line.diff-add .line-gutter')]`;
      const from = await graph.point(`${gutters}[0]`);
      const to = await graph.point(`${gutters}.at(-1)`);
      await app.drag(from, to);
      await sleep(500);
      const btn = await graph.point(`document.querySelector('.hunk-lines-btn')`);
      await app.moveTo(btn.x, btn.y, 300);
      await sleep(800);
    },
  },
  image_diff: {
    async run(app, { graph }) {
      await openFile(app, graph, 'feat: logo for dark themes', 'assets/logo.png');
      const expand = await graph.point(`document.querySelector('button[aria-label="Expand panel"]')`);
      await app.click(expand.x, expand.y, { ms: 300 });
      await sleep(800);
      const swipe = await graph.point(byText('.image-diff-toolbar button', 'Swipe'));
      await app.click(swipe.x, swipe.y, { ms: 300 });
      await sleep(1200);
    },
  },

  reset: {
    async run(app, { graph }) {
      const row = await graph.point(rowExact('feat(units): pinch and dash'), { at: [0.45, 0.5] });
      await app.click(row.x, row.y, { ms: 300, button: 'right' });
      await sleep(700);
      const item = await graph.point(menuItem("Reset 'main' to Here"));
      await app.click(item.x, item.y, { ms: 300 });
      await untilText(graph, 'Reset Branch to Revision');
      await sleep(800);
    },
  },
  remotes: {
    prepare: git => git('remote', 'add', 'upstream', 'https://git.example.com/kitchen/pantry.git'),
    run: (app, { graph }) => settingsItem(app, graph, 'Manage Remotes'),
  },
  user_details: { run: (app, { graph }) => settingsItem(app, graph, 'User Details') },

  conflict_detect: {
    async run(app, { graph }) {
      const l = await graph.point(label('feature/imperial-units'));
      await app.click(l.x, l.y, { ms: 300, button: 'right' });
      await sleep(700);
      const item = await graph.point(menuItem("Merge into 'main'"));
      await app.click(item.x, item.y, { ms: 300 });
      await untilText(graph, 'Merge conflict in');
      await sleep(800);
    },
  },
  conflict: {
    async run(app, { graph }) {
      await app.dragLabel(graph, label('feature/imperial-units'), label('main'));
      await sleep(1000);
      const merge = await graph.point(menuItem("Merge 'feature/imperial-units' into 'main'"));
      await app.click(merge.x, merge.y, { ms: 300 });
      await untilText(graph, 'Merge Conflict');
      await sleep(2500);
    },
  },

  bisect: {
    // Bad at main, good at v0.1.0, one step marked good.
    prepare(git) {
      git('bisect', 'start', 'main', 'v0.1.0');
      git('bisect', 'good');
    },
    async run(app, { graph }) {
      await untilText(graph, 'Bisect in Progress');
      await sleep(800);
    },
  },
  gitflow: {
    // git-flow itself isn't needed for the menu: an alias answers `git flow version`.
    prepare(git) {
      git('config', 'alias.flow', '!echo 1.12.3');
      git('branch', 'develop', 'main');
      for (const [k, v] of [['branch.master', 'main'], ['branch.develop', 'develop'], ['prefix.feature', 'feature/'],
        ['prefix.release', 'release/'], ['prefix.hotfix', 'hotfix/'], ['prefix.versiontag', 'v']]) git('config', `gitflow.${k}`, v);
    },
    async run(app, { graph }) {
      const chevron = await graph.point(`document.querySelector('.split-chevron')`);
      await app.click(chevron.x, chevron.y, { ms: 300 });
      await sleep(700);
      const flow = await graph.point(byText('.flow-submenu-trigger', 'Git Flow'));
      await app.moveTo(flow.x, flow.y, 300);
      await sleep(900);
      const finish = await graph.point(byText('.flow-submenu-trigger', 'Finish Feature'));
      // Across into the submenu first, then down: the pointer stays on the menu.
      await app.moveTo(finish.x, flow.y, 300);
      await app.moveTo(finish.x, finish.y, 300);
      await sleep(900);
    },
  },
};
for (const [name, shot] of Object.entries(SHOTS)) {
  CLIPS[name] = { demoArgs: ['--clean'], setup: async app => ({ graph: await editorGraph(app) }), ...shot, shot: true };
}

// ---------------------------------------------------------------- frames → GIF

function encode(frames, end, name, mp4, crop) {
  const { list } = frames;
  if (list.length === 0) throw new Error('no frames recorded');
  const dir = dirname(list[0].file);
  const lines = ['ffconcat version 1.0'];
  list.forEach((f, i) => {
    const next = i + 1 < list.length ? list[i + 1].ts : end;
    lines.push(`file '${f.file.replace(/\\/g, '/')}'`, `duration ${Math.max(0.001, next - f.ts).toFixed(4)}`);
  });
  lines.push(`file '${list.at(-1).file.replace(/\\/g, '/')}'`);
  const concat = join(dir, 'frames.txt');
  writeFileSync(concat, lines.join('\n') + '\n');
  mkdirSync(OUT, { recursive: true });
  const gif = join(OUT, `${name}.gif`);
  const ff = a => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a], { stdio: 'inherit' });
  const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const cut = crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},` : '';
  ff(['-f', 'concat', '-safe', '0', '-i', concat, '-vf', `fps=30,${cut}${even},format=yuv420p`, '-c:v', 'libx264', '-crf', '18', '-movflags', '+faststart', mp4]);
  ff(['-i', mp4, '-vf', `fps=12,scale='min(${GIF_WIDTH},iw)':-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=256[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, '-loop', '0', gif]);
  return { mp4, gif };
}

// ---------------------------------------------------------------- main

const groups = {
  gifs: Object.keys(CLIPS).filter(n => !CLIPS[n].shot),
  shots: Object.keys(CLIPS).filter(n => CLIPS[n].shot),
};
const clips = (named.length ? named : ['gifs', 'shots']).flatMap(n => groups[n] ?? [n]);
for (const c of clips) if (!CLIPS[c]) { console.error(`unknown clip: ${c} (have: ${Object.keys(CLIPS).join(', ')})`); process.exit(2); }

const exe = findVsCode();
const cli = findCli(exe);
// The long path: git never reports the 8.3 form (C:\\Users\\ABCDEF~1\\...).
const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'graphx-record-')));
console.log(`VS Code: ${exe}\nWork folder: ${tmp}`);

let vsix = opt('vsix');
if (!vsix) {
  console.log('Building and packaging Graphx...');
  run('npm', ['run', 'build'], { cwd: repo, shell: process.platform === 'win32' });
  vsix = join(tmp, 'graphx.vsix');
  run('npx', ['vsce', 'package', '-o', vsix], { cwd: repo, shell: process.platform === 'win32' });
}
vsix = resolve(vsix);

let failed = false;
for (const name of clips) {
  const clip = CLIPS[name];
  const dir = join(tmp, name);
  const xdg = join(dir, 'xdg');
  console.log(`\n[${name}] demo repository`);
  run(process.execPath, [join(repo, 'scripts', 'make-demo-repo.mjs'), DEMO, '--force', ...(clip.demoArgs ?? [])],
    { env: { ...process.env, XDG_CONFIG_HOME: xdg } });
  // Your own git config stays out of VS Code (the User Details dialog shows it).
  const gitconfig = join(dir, 'gitconfig');
  writeFileSync(gitconfig, '');
  clip.prepare?.((...a) => run('git', a, { cwd: join(DEMO, 'pantry'), env: { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' } }));
  mkdirSync(join(dir, 'profile', 'User'), { recursive: true });
  writeFileSync(join(dir, 'profile', 'User', 'settings.json'), JSON.stringify(SETTINGS, null, 2));
  run(exe, [cli, '--user-data-dir', join(dir, 'profile'), '--extensions-dir', join(dir, 'extensions'), '--install-extension', vsix],
    { env: cleanEnv({ ELECTRON_RUN_AS_NODE: '1' }) });

  const app = new App(dir);
  try {
    console.log(`[${name}] starting VS Code`);
    await app.start(exe, join(DEMO, 'pantry'), cleanEnv({ XDG_CONFIG_HOME: xdg, GIT_CONFIG_GLOBAL: gitconfig }), clip.shot ? 2 : 1);
    const state = await clip.setup(app);
    await sleep(1500);
    if (clip.shot && !flag('shot')) {
      await clip.run(app, state);
      await sleep(600);
      mkdirSync(OUT, { recursive: true });
      await app.screenshot(join(OUT, `${name}.png`), { hideCursor: true });
      console.log(`[${name}] ${join(OUT, `${name}.png`)}`);
      continue;
    }
    if (flag('shot')) {
      mkdirSync(OUT, { recursive: true });
      await app.screenshot(join(OUT, `${name}-setup.png`));
      console.log(`[${name}] ${join(OUT, `${name}-setup.png`)}`);
      continue;
    }
    // Side bar clips: below the title bar, from the left edge to the side bar's.
    const crop = clip.crop === 'sidebar' ? await app.wbEval(`(() => {
      const bar = document.querySelector('.part.sidebar').getBoundingClientRect();
      const top = Math.round(document.querySelector('.part.titlebar')?.getBoundingClientRect().bottom ?? 0);
      const even = n => Math.floor(n / 2) * 2;
      return { x: 0, y: even(top), w: even(bar.right), h: even(${HEIGHT} - top) };
    })()`) : null;
    await app.moveTo(crop ? crop.w * 0.7 : WIDTH * 0.62, HEIGHT * 0.45, 1);
    console.log(`[${name}] recording`);
    await app.startRecording(join(dir, 'frames'));
    await clip.run(app, state);
    const { list, end } = await app.stopRecording();
    console.log(`[${name}] ${list.length} frames, encoding`);
    const { gif, mp4 } = encode({ list }, end, name, join(dir, `${name}.mp4`), crop);
    console.log(`[${name}] ${gif}${flag('keep') ? `\n[${name}] ${mp4}` : ''}`);
  } catch (err) {
    failed = true;
    console.error(`[${name}] failed: ${err.stack ?? err}`);
    try { await app.screenshot(join(tmp, `${name}-error.png`)); console.error(`[${name}] screenshot: ${join(tmp, `${name}-error.png`)}`); } catch { /* no window */ }
  } finally {
    await app.close();
  }
}
rmSync(DEMO, { recursive: true, force: true });
if (!flag('keep') && !failed) rmSync(tmp, { recursive: true, force: true });
else console.log(`Kept: ${tmp}`);
process.exit(failed ? 1 : 0);
