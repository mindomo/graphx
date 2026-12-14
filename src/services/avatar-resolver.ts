// Answers a webview's `getAvatars` (the graph webviews, the Branches view):
// the user's picture folder first, then the Gravatar cache (online mode),
// shared by every webview so a picture is fetched once.
import type { AvatarMode } from '../utils/config';
import { AvatarCache } from './avatar-cache';
import { AvatarFolder } from './avatar-folder';

export type ResolvedAvatar = { email: string; dataUri: string | null };

let cacheDir: string | undefined;
let cache: AvatarCache | undefined;
let folder: AvatarFolder | undefined;

/** Directory for the persistent avatar cache (typically under globalStorage). */
export function setAvatarCacheDir(dir: string): void {
  cacheDir = dir;
}

function avatarCache(): AvatarCache {
  cache ??= new AvatarCache(cacheDir ?? null);
  return cache;
}

/** Profile pictures in ~/.config/git/avatars (one file per email). */
export function avatarFolder(): AvatarFolder {
  folder ??= new AvatarFolder();
  return folder;
}

/**
 * The avatars of `emails` in `mode`, sent as they resolve: those settling
 * together go out in one `send` (the folder and the cache answer at once, a
 * Gravatar fetch when it lands, without holding the others back). `dataUri`
 * null = no picture: the webview draws the person's initials.
 */
export async function resolveAvatars(emails: readonly string[], mode: AvatarMode, send: (avatars: ResolvedAvatar[]) => void): Promise<void> {
  const ready: ResolvedAvatar[] = [];
  let flushQueued = false;
  const flush = () => {
    flushQueued = false;
    if (ready.length > 0) send(ready.splice(0));
  };
  await Promise.all(emails.map(async email => {
    // A picture in ~/.config/git/avatars wins in both modes (no network).
    const fromFolder = mode === 'off' ? null : await avatarFolder().get(email).catch(() => null);
    const dataUri = fromFolder
      ?? (mode === 'online' ? await avatarCache().get(email).catch(() => null) : null);
    ready.push({ email, dataUri });
    if (!flushQueued) { flushQueued = true; setImmediate(flush); }
  }));
  flush();
}
