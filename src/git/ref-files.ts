import { readFile } from 'fs/promises';
import { join } from 'path';
import type { HeadInfo } from './types';

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Where HEAD points, read from the files git keeps (`HEAD`, the loose ref,
 * `packed-refs`) without starting git: spawning costs ~10 ms of this thread
 * on Windows, for a fact two small reads give. `undefined` when the files
 * don't say plainly (reftable's placeholder HEAD, a symbolic ref pointing at
 * another symbolic ref, an unreadable file): ask git instead.
 *
 * @param gitDir the per-worktree gitdir (HEAD lives there)
 * @param commonDir where branches live (same as gitDir outside linked worktrees)
 */
export async function readHeadFromFiles(gitDir: string, commonDir: string): Promise<HeadInfo | undefined> {
  let head: string;
  try {
    head = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim();
  } catch {
    return undefined;
  }
  if (HASH.test(head)) return { detached: true, hash: head };
  const m = /^ref:\s*(refs\/heads\/\S+)$/.exec(head);
  // reftable writes `ref: refs/heads/.invalid` into HEAD; refs live elsewhere.
  if (!m || m[1] === 'refs/heads/.invalid') return undefined;
  const hash = await resolveRefFromFiles(commonDir, m[1]);
  if (hash === undefined) return undefined;
  // Neither loose nor packed: the branch has no commit yet (unborn).
  return { detached: false, hash: hash ?? '' };
}

/** A ref's hash from its loose file or `packed-refs`; null = not there;
 *  undefined = can't tell (symbolic or unreadable). */
async function resolveRefFromFiles(commonDir: string, ref: string): Promise<string | null | undefined> {
  try {
    const loose = (await readFile(join(commonDir, ...ref.split('/')), 'utf8')).trim();
    return HASH.test(loose) ? loose : undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
  }
  let packed: string;
  try {
    packed = await readFile(join(commonDir, 'packed-refs'), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
  for (const line of packed.split('\n')) {
    // "<hash> <ref>"; '#' header and '^<peeled>' lines are skipped.
    const sp = line.indexOf(' ');
    if (sp > 0 && line.slice(sp + 1).trimEnd() === ref) {
      const hash = line.slice(0, sp);
      return HASH.test(hash) ? hash : undefined;
    }
  }
  return null;
}
