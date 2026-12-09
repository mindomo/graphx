/**
 * Code loaded on first use, in its own chunk, so the bundles' start-up code
 * doesn't hold it: the modal dialogs (lazy-modals.ts) and the markdown lexer.
 *
 * `lazy(load)` returns a getter: the loaded value once it has loaded (so
 * `{#await get() then X}` renders at once from then on), a promise until then.
 * The apps call `preloadLazy()` when idle after the first paint, so nothing
 * waits when first opened; tests call it before rendering.
 */

const loaders: Array<() => unknown> = [];

export function lazy<T>(load: () => Promise<{ default: T }>): () => T | Promise<T> {
  let loaded: T | undefined;
  let pending: Promise<T> | undefined;
  const get = (): T | Promise<T> => loaded ?? (pending ??= load().then(
    m => (loaded = m.default),
    // A failed load (a chunk missing after an update) is retried next time.
    (err: unknown) => { pending = undefined; throw err; },
  ));
  loaders.push(get);
  return get;
}

/** Loads everything registered with `lazy` so far. */
export function preloadLazy(): Promise<unknown> {
  return Promise.all(loaders.map(load => load()));
}

/** `preloadLazy` once the page is idle. */
export function preloadLazyWhenIdle(): void {
  const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1000));
  idle(() => { void preloadLazy().catch(() => {}); });
}
