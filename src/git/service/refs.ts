// Reading refs: branches, HEAD, tags, remotes, stashes, and resolving revisions.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import type { CatFileObject } from '../cat-file-batch';
import { GitError } from '../git-error';
import { parseBranches, parseTags, parseRemotes, parseStashList } from '../git-parser';
import type { BranchInfo, TagInfo, RemoteInfo, StashEntry, HeadInfo } from '../types';

export const refsMethods = {
  /**
   * Returns raw `git log --graph` output alongside structured commit data.
   * The graph characters are parsed to determine exact column positions.
   */
  async branches(this: GitService): Promise<BranchInfo[]> {
    return this.dedupe('branches', async () => {
      // for-each-ref rather than `git branch -a`: the latter also prints the
      // HEAD state as a pseudo-branch ("(HEAD detached at …)", "(no branch,
      // rebasing main)"), which is display text, not a ref. HEAD state comes
      // from head() instead.
      const [raw, remoteNames] = await Promise.all([
        this.exec([
          'for-each-ref',
          '--format=%(HEAD)%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(refname)',
          'refs/heads', 'refs/remotes',
        ]),
        this.getRemoteNames(),
      ]);
      return parseBranches(raw, remoteNames);
    });
  },

  /**
   * Where HEAD points: its full hash, and whether it is detached (also true
   * while a rebase or bisect is in progress). An unborn HEAD (no commits yet)
   * reports `{ detached: false, hash: '' }`.
   */
  async head(this: GitService): Promise<HeadInfo> {
    return this.dedupe('head', async () => {
      try {
        const out = await this.exec(['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], { silent: true });
        const [hash = '', ref = ''] = out.trim().split('\n');
        return { detached: ref.trim() === 'HEAD', hash: hash.trim() };
      } catch {
        return { detached: false, hash: '' };
      }
    });
  },

  /**
   * Resolve the repository's default ("main") branch as a local branch name.
   * Tries origin/HEAD first (e.g. refs/remotes/origin/main → "main") and only
   * accepts it if that local branch exists, then falls back to the first of
   * main / master / develop that exists locally. Returns null if none match.
   */
  async defaultBranch(this: GitService): Promise<string | null> {
    const locals = new Set((await this.branches()).filter(b => !b.remote).map(b => b.name));
    try {
      const ref = (await this.exec(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
      // ref looks like "origin/main"; strip the remote prefix.
      const slash = ref.indexOf('/');
      const name = slash >= 0 ? ref.slice(slash + 1) : ref;
      if (name && locals.has(name)) return name;
    } catch {
      // No origin/HEAD configured — fall through to local fallback.
    }
    for (const candidate of ['main', 'master', 'develop']) {
      if (locals.has(candidate)) return candidate;
    }
    return null;
  },

  async tags(this: GitService): Promise<TagInfo[]> {
    return this.dedupe('tags', async () => {
      const raw = await this.exec([
        'tag', '-l', '--sort=-creatordate', '--format=%(refname:short)%00%(if)%(*objectname:short)%(then)%(*objectname:short)%(else)%(objectname:short)%(end)%00%(objecttype)%00%(contents:subject)%00%(contents:body)%01%02%03',
      ]);
      return parseTags(raw);
    });
  },

  async remotes(this: GitService): Promise<RemoteInfo[]> {
    return this.dedupe('remotes', async () => {
      const raw = await this.exec(['remote', '-v']);
      return parseRemotes(raw);
    });
  },

  async stashList(this: GitService): Promise<StashEntry[]> {
    return this.dedupe('stashList', async () => {
      try {
        const raw = await this.exec([
          'stash', 'list', '--format=%gd%x00%gs%x00%aI%x00%P%x00%H',
        ]);
        return parseStashList(raw);
      } catch (err) {
        console.warn('Git Graph Next: failed to list stashes:', err instanceof Error ? err.message : err);
        return [];
      }
    });
  },

  /**
   * Check if a ref is a remote branch.
   */
  async isRemoteBranch(this: GitService, ref: string): Promise<boolean> {
    // Remote names may contain '/', so test every remote as a prefix.
    const remoteNames = await this.getRemoteNames();
    return remoteNames.some(r => ref.startsWith(r + '/') && ref.length > r.length + 1);
  },

  /** The commit each ref points at (full hashes, in order); throws if one does not resolve. */
  async resolveCommits(this: GitService, refs: string[]): Promise<string[]> {
    for (const ref of refs) this.assertSafeRef(ref, 'rev-parse');
    // Runs on every file-watcher refresh (Compare Branches), so via the reader.
    const objs = await Promise.all(refs.map(r => this.lookupObject('batch-check', `${r}^{commit}`)));
    if (objs.every(o => o !== undefined)) {
      const missing = refs.findIndex((_, i) => objs[i] === null);
      if (missing !== -1) {
        throw new GitError(`fatal: bad revision '${refs[missing]}^{commit}'`, 128, ['rev-parse', ...refs.map(r => `${r}^{commit}`)]);
      }
      return objs.map(o => (o as CatFileObject).oid);
    }
    const out =await this.exec(['rev-parse', ...refs.map(r => `${r}^{commit}`)], { silent: true });
    return out.split('\n').map(l => l.trim()).filter(Boolean);
  },

  /** The best common ancestor of two refs, or null when they share no history. */
  async mergeBase(this: GitService, ref1: string, ref2: string): Promise<string | null> {
    this.assertSafeRef(ref1, 'merge-base');
    this.assertSafeRef(ref2, 'merge-base');
    try {
      return (await this.exec(['merge-base', ref1, ref2], { silent: true })).trim() || null;
    } catch {
      // Exit 1 with no output: unrelated histories.
      return null;
    }
  },

  /**
   * How far `compare` has moved relative to `base`: `ahead` counts commits on
   * `compare` that `base` lacks, `behind` the reverse
   * (`git rev-list --left-right --count base...compare`).
   */
  async aheadBehind(this: GitService, base: string, compare: string): Promise<{ ahead: number; behind: number }> {
    this.assertSafeRef(base, 'rev-list');
    this.assertSafeRef(compare, 'rev-list');
    const raw = await this.exec(['rev-list', '--left-right', '--count', `${base}...${compare}`]);
    const [left, right] = raw.trim().split(/\s+/).map(n => Number.parseInt(n, 10));
    return { behind: Number.isFinite(left) ? left : 0, ahead: Number.isFinite(right) ? right : 0 };
  },

  async localBranchExists(this: GitService, name: string): Promise<boolean> {
    this.assertSafeRef(name, 'branch exists');
    try {
      await this.exec(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { silent: true });
      return true;
    } catch {
      return false;
    }
  },

  async assertLocalBranchExists(this: GitService, name: string, operation: string): Promise<void> {
    if (await this.localBranchExists(name)) return;
    throw new GitError(`${operation} reported success, but branch '${name}' was not created.`, 1, []);
  },

  /**
   * `hash` shortened the way git abbreviates it (`%h`, `rev-parse --short`):
   * `core.abbrev`, or by default a length that grows with the repository so
   * short hashes stay unique. The length is read once per repo.
   */
  async shortHash(this: GitService, hash: string): Promise<string> {
    this.abbrevLength ??= this.exec(['rev-parse', '--short', 'HEAD'], { silent: true })
      .then(out => { const n = out.trim().length; return n >= 4 && n <= 40 ? n : 7; })
      .catch(() => 7);
    return hash.slice(0, await this.abbrevLength);
  },
};
