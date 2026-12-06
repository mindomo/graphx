import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Profile pictures the user keeps on disk, one file per email:
 * `~/.config/git/avatars/<email>.<png|jpg|jpeg|gif|webp|svg>` (following git's
 * own config dir, so `$XDG_CONFIG_HOME/git/avatars` when that is set). They win
 * over Gravatar/GitHub and over the generated avatar, and never touch the network.
 *
 * Commit emails are attacker-controlled (anyone can author a commit as
 * `../../x`), so no path is ever built from one: the folder is listed, and an
 * email is only matched against the names of files that are really in it.
 */

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
/** When both `a@x.png` and `a@x.jpg` exist, the earlier type wins. */
const TYPE_ORDER = Object.keys(IMAGE_TYPES);

/** Larger files are ignored, so a full-size photo can't bloat the webview. */
export const MAX_AVATAR_BYTES = 1024 * 1024;
/** Cap on files considered, so a huge folder can't stall a refresh. */
const MAX_FILES = 5000;
/** A listing is reused this long, so a graph load's burst of lookups lists once. */
const LISTING_TTL_MS = 1000;

/** `$XDG_CONFIG_HOME/git/avatars`, else `~/.config/git/avatars` (git's own rule). */
export function defaultAvatarDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config');
  return path.join(configHome, 'git', 'avatars');
}

/** The file name (without extension) an email is stored under, or null when the
 *  email can't name a file: lowercased, and never containing a path separator. */
export function avatarFileStem(email: string): string | null {
  const stem = email.trim().toLowerCase();
  if (!stem || stem.length > 254 || !stem.includes('@')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[/\\\u0000-\u001f]/.test(stem) || stem.includes('..')) return null;
  return stem;
}

interface AvatarFile { name: string; mtimeMs: number; size: number }
interface Listing { at: number; byStem: Map<string, AvatarFile>; signature: string }

export class AvatarFolder {
  private listing: Listing | null = null;
  private pending: Promise<Listing> | null = null;
  // `name|mtime|size` -> data URI, so an unchanged file is read once.
  private images = new Map<string, string>();

  constructor(readonly dir: string = defaultAvatarDir(), private readonly now: () => number = Date.now) {}

  /** The picture for `email` as a data URI, or null when the folder has none. */
  async get(email: string): Promise<string | null> {
    const stem = avatarFileStem(email);
    if (!stem) return null;
    const file = (await this.list(false)).byStem.get(stem);
    if (!file || file.size > MAX_AVATAR_BYTES) return null;
    const key = `${file.name}|${file.mtimeMs}|${file.size}`;
    const cached = this.images.get(key);
    if (cached) return cached;
    try {
      const data = await fs.readFile(path.join(this.dir, file.name));
      if (data.length === 0 || data.length > MAX_AVATAR_BYTES) return null;
      const uri = `data:${IMAGE_TYPES[path.extname(file.name).toLowerCase()]};base64,${data.toString('base64')}`;
      this.images.set(key, uri);
      return uri;
    } catch {
      return null;
    }
  }

  /** Changes whenever a picture is added, removed, renamed or replaced. */
  async signature(): Promise<string> {
    return (await this.list(true)).signature;
  }

  private list(fresh: boolean): Promise<Listing> {
    if (!fresh && this.listing && this.now() - this.listing.at < LISTING_TTL_MS) {
      return Promise.resolve(this.listing);
    }
    if (!this.pending) {
      this.pending = this.readListing().finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  private async readListing(): Promise<Listing> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).slice(0, MAX_FILES);
    } catch {
      names = []; // No folder (the usual case) means no pictures.
    }
    const files: AvatarFile[] = [];
    await Promise.all(names.map(async name => {
      if (!IMAGE_TYPES[path.extname(name).toLowerCase()]) return;
      try {
        const st = await fs.stat(path.join(this.dir, name));
        if (st.isFile()) files.push({ name, mtimeMs: st.mtimeMs, size: st.size });
      } catch { /* vanished or unreadable: skip */ }
    }));
    const rank = (f: AvatarFile) => TYPE_ORDER.indexOf(path.extname(f.name).toLowerCase());
    files.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const byStem = new Map<string, AvatarFile>();
    for (const f of files) {
      const stem = f.name.slice(0, -path.extname(f.name).length).toLowerCase();
      if (!byStem.has(stem)) byStem.set(stem, f);
    }
    const signature = files.map(f => `${f.name}:${f.mtimeMs}:${f.size}`).sort().join('\n');
    // Drop images of files that changed or went away.
    const live = new Set(files.map(f => `${f.name}|${f.mtimeMs}|${f.size}`));
    for (const key of this.images.keys()) if (!live.has(key)) this.images.delete(key);
    this.listing = { at: this.now(), byStem, signature };
    return this.listing;
  }
}
