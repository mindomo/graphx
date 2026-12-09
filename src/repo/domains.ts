import * as path from 'path';
import { stat, readdir } from 'fs/promises';
import type { WorkingCounts } from '../git/types';

/**
 * The parts of a repository's state that change independently, each re-read
 * on its own:
 * - `refs`: branches, remote branches, tags, HEAD (one for-each-ref);
 * - `stash`: the stash list;
 * - `worktrees`: the linked worktrees;
 * - `remotes`: the configured remotes (and their URLs);
 * - `operation`: a merge/rebase/cherry-pick/revert/bisect in progress;
 * - `workingTree`: the Working Changes counts.
 */
export type RepoDomain = 'refs' | 'stash' | 'worktrees' | 'remotes' | 'operation' | 'workingTree';

export const ALL_DOMAINS: readonly RepoDomain[] = ['refs', 'stash', 'worktrees', 'remotes', 'operation', 'workingTree'];

/** Files in the per-worktree gitdir whose presence marks an operation in progress. */
export const OPERATION_MARKERS = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply'];

/**
 * Which domains a change to `changedPath` (inside the gitdir or the common
 * dir) can affect. Empty for files that don't matter to us (logs/HEAD,
 * FETCH_HEAD, ORIG_HEAD, lock files...).
 */
export function domainsForGitPath(changedPath: string, gitDir: string, commonDir: string): RepoDomain[] {
  const rel = (base: string) => {
    const r = path.relative(base, changedPath);
    return r.startsWith('..') || path.isAbsolute(r) ? null : r.split(path.sep).join('/');
  };
  // Per-worktree files first (in a plain repo gitDir === commonDir).
  const own = rel(gitDir);
  if (own !== null) {
    if (own === 'HEAD') return ['refs'];
    if (own === 'index') return ['workingTree'];
    const top = own.split('/')[0];
    if (OPERATION_MARKERS.includes(top)) return ['operation'];
  }
  const shared = rel(commonDir) ?? own;
  if (shared === null) return [];
  if (shared.endsWith('.lock')) return [];
  if (shared === 'refs/stash' || shared === 'logs/refs/stash') return ['stash'];
  if (shared === 'packed-refs' || shared.startsWith('refs/') || shared === 'refs' || shared.startsWith('reftable/')) return ['refs'];
  // Upstreams live in config too, so branches' tracking info can change.
  if (shared === 'config') return ['remotes', 'refs'];
  if (shared.startsWith('worktrees/')) return ['worktrees'];
  return [];
}

/**
 * Cheap stand-ins (file sizes and mtimes, no git process) for the domains
 * that rarely change: when a domain's fingerprint is the same as last time,
 * its data is too. A missing file fingerprints as '-'.
 */
export async function fingerprint(domain: 'stash' | 'worktrees' | 'remotes' | 'operation', gitDir: string, commonDir: string): Promise<string> {
  switch (domain) {
    case 'stash':
      return (await statKey(path.join(commonDir, 'logs', 'refs', 'stash'))) + '|' + (await statKey(path.join(commonDir, 'refs', 'stash')));
    case 'remotes':
      return statKey(path.join(commonDir, 'config'));
    case 'operation': {
      const keys = await Promise.all(OPERATION_MARKERS.map(m => statKey(path.join(gitDir, m))));
      return keys.join('|');
    }
    case 'worktrees': {
      const dir = path.join(commonDir, 'worktrees');
      let names: string[];
      try {
        names = (await readdir(dir)).sort();
      } catch {
        return '-';
      }
      const parts = await Promise.all(names.map(async n =>
        `${n}:${await statKey(path.join(dir, n, 'HEAD'))}:${await statKey(path.join(dir, n, 'gitdir'))}:${await statKey(path.join(dir, n, 'locked'))}`));
      return parts.join('|');
    }
  }
}

async function statKey(file: string): Promise<string> {
  try {
    const s = await stat(file);
    return `${s.size}@${s.mtimeMs}`;
  } catch {
    return '-';
  }
}

/** The parts of a `vscode.git` Repository's state used for the counts. */
export interface GitExtensionState {
  indexChanges: ReadonlyArray<{ uri: { fsPath: string } }>;
  workingTreeChanges: ReadonlyArray<{ uri: { fsPath: string } }>;
  mergeChanges: ReadonlyArray<{ uri: { fsPath: string } }>;
  /** Only with `git.untrackedChanges: separate` (else they are in workingTreeChanges). */
  untrackedChanges?: ReadonlyArray<{ uri: { fsPath: string } }>;
}

/**
 * The Working Changes counts from VS Code's git extension, which runs
 * `git status -z -uall` itself: the same numbers `git status --porcelain`
 * gives us (GitService.workingCounts), without a process of our own. A
 * conflicted file (mergeChanges) counts as staged and unstaged, as its
 * two-letter status does.
 */
export function countsFromGitExtension(state: GitExtensionState): WorkingCounts {
  const untracked = state.untrackedChanges ?? [];
  const paths = new Set<string>();
  for (const group of [state.indexChanges, state.workingTreeChanges, state.mergeChanges, untracked]) {
    for (const c of group) paths.add(c.uri.fsPath);
  }
  return {
    staged: state.indexChanges.length + state.mergeChanges.length,
    unstaged: state.workingTreeChanges.length + untracked.length + state.mergeChanges.length,
    files: paths.size,
  };
}

/** Structural equality for JSON-like data (the ref lists RepoState compares). */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a).filter(k => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter(k => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}
