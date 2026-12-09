// vitest setup for the webview project. Runs before every webview test file.
//
// The webview production code calls `acquireVsCodeApi()` — a global injected
// by the VS Code webview host. In a jsdom/happy-dom test environment that
// global doesn't exist, so any module that imports `vscode-api.ts` (most of
// the modals do) blows up at module-eval time. We install a recording stub
// so tests can both render those components and inspect the messages they
// send back to the extension.

interface PostedMessage { data: unknown; }
declare global {
  var __postedMessages: PostedMessage[];
  function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): unknown; setState(s: unknown): void };
}

globalThis.__postedMessages = [];

(globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
  postMessage(msg: unknown) {
    globalThis.__postedMessages.push({ data: msg });
  },
  getState() { return undefined; },
  setState(_s: unknown) { /* noop */ },
});

// Svelte 5's transition runtime calls element.animate() on mount/destroy of
// any element inside an {#if} block. Older happy-dom had no Web Animations API
// (calls threw); happy-dom 21 has one whose cancel() rejects `finished`, which
// Svelte cancels on destroy, so every torn-down transition became an unhandled
// rejection. Tests don't assert on animation, so always use a no-op stub with
// the bits Svelte reads (cancel, finished, onfinish).
if (typeof Element !== 'undefined') {
  (Element.prototype as unknown as { animate: () => unknown }).animate = function () {
    return {
      cancel() {},
      finish() {},
      pause() {},
      play() {},
      reverse() {},
      addEventListener() {},
      removeEventListener() {},
      finished: Promise.resolve(),
      onfinish: null,
      oncancel: null,
      currentTime: 0,
      playbackRate: 1,
    };
  };
}

// Each test gets a fresh outbox so assertions don't see leftovers from a
// previous file's setup. Use `globalThis` rather than module-scope so the
// helper survives the cross-file boundary vitest puts between tests.
import { beforeAll, beforeEach } from 'vitest';
import { uiPrefs } from '../lib/stores/uiPrefs.svelte';
import { preloadLazy } from '../lib/lazy';
import '../lib/lazy-modals';

// The modals and the markdown lexer are lazy chunks; loaded up front (after the
// test file's imports registered theirs), they render as synchronously as the
// static imports they replaced, so tests can open one and query it at once.
beforeAll(() => preloadLazy());
beforeEach(() => {
  globalThis.__postedMessages = [];
  uiPrefs.reset();
});

export {};
