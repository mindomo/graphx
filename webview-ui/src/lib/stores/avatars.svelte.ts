import { SvelteMap } from 'svelte/reactivity';
import { getVsCodeApi } from '../vscode-api';

export type AvatarMode = 'online' | 'local' | 'off';

/** 1x1 transparent GIF shown while an avatar is pending or unavailable, so the
 *  layout stays stable and no broken-image icon flashes. */
const TRANSPARENT_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

/**
 * Avatars are fetched and cached by the extension host (see `AvatarCache`),
 * not by this webview. That keeps the renderer from opening a fresh connection
 * to gravatar.com on every render/scroll/window — the socket exhaustion in
 * issue #38.
 *
 * One image per person (fetched at a fixed size and scaled down by CSS), so
 * every avatar slot shares the same cache entry.
 *
 * `url(email)` is meant to be read directly in markup: it returns the
 * cached data URI (reactively, via SvelteMap) and, on the first read for a
 * given key, asks the extension to resolve it: the emails asked for while
 * rendering go out together, in one `getAvatars` message per microtask. While pending or unavailable it
 * returns a transparent pixel so callers can use it as a drop-in `src`.
 */
class AvatarStore {
  // key -> data URI; '' means resolved-but-unavailable (failed fetch).
  private cache = new SvelteMap<string, string>();
  private requested = new Set<string>();
  private queued: string[] = [];

  private ask(email: string): void {
    if (this.queued.push(email) > 1) return;
    queueMicrotask(() => {
      const emails = this.queued.splice(0);
      if (emails.length > 0) getVsCodeApi().postMessage({ type: 'getAvatars', payload: { emails } });
    });
  }

  /** Mirrors `gitGraphPlus.avatars`. Avatars are cached per mode: switching
   *  drops what was resolved under the old one, so they are requested again. */
  mode = $state<AvatarMode>('online');

  /** False when the setting is `off`: no avatar is requested, `url()` hands
   *  back the transparent pixel, and callers show names only. */
  get enabled(): boolean {
    return this.mode !== 'off';
  }

  setMode(mode: AvatarMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.cache.clear();
    this.requested.clear();
  }

  private key(email: string): string {
    return email.trim().toLowerCase();
  }

  url(email: string): string {
    if (!this.enabled) return TRANSPARENT_PIXEL;
    const key = this.key(email);
    const hit = this.cache.get(key);
    if (hit === undefined && !this.requested.has(key)) {
      this.requested.add(key);
      this.ask(email);
    }
    return hit || TRANSPARENT_PIXEL;
  }

  /** Like `url()`, but null while pending or when the person has no picture
   *  (then callers draw their initials, see `Avatar.svelte`). */
  picture(email: string): string | null {
    const url = this.url(email);
    return url === TRANSPARENT_PIXEL ? null : url;
  }

  /** Asks again for every avatar already shown (a picture in the avatar
   *  folder changed). The old images stay up until the new ones arrive. */
  refreshAll(): void {
    if (!this.enabled) return;
    const emails = [...this.cache.keys()];
    if (emails.length > 0) getVsCodeApi().postMessage({ type: 'getAvatars', payload: { emails } });
  }

  /** `mode` is the one the extension resolved the avatar in. A reply that
   *  doesn't match is stale (resolved before a mode switch) and is dropped;
   *  the switch already cleared the key, so it gets requested again. */
  receive(email: string, dataUri: string | null, mode: AvatarMode = this.mode): void {
    if (mode !== this.mode) return;
    this.cache.set(this.key(email), dataUri ?? '');
  }
}

export const avatarStore = new AvatarStore();
