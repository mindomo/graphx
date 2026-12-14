// Remotes and the network: fetch, pull, push, remote config, remote branches and tags.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { GitError } from '../git-error';
import type { RemoteBranchMergeState } from '../types';

export const remotesMethods = {
  async fetch(this: GitService, remote?: string, options?: { prune?: boolean }): Promise<string> {
    const args = ['fetch'];
    if (remote) {
      args.push(remote);
    } else {
      args.push('--all');
    }
    if (options?.prune) {
      args.push('--prune');
    }
    args.push('--progress');
    return this.execWithAuthRetry(args, remote);
  },

  async pull(this: GitService, remote?: string, branch?: string, options?: { rebase?: boolean }): Promise<string> {
    const args = ['pull'];
    if (options?.rebase) {
      args.push('--rebase');
    }
    if (remote) {
      args.push(remote);
      if (branch) {
        args.push(branch);
      }
    }
    return this.execWithAuthRetry(args, remote);
  },

  async push(this: GitService, remote?: string, branch?: string, options?: { force?: 'with-lease' | 'force'; setUpstream?: boolean }): Promise<string> {
    const args = ['push'];
    if (options?.force === 'force') {
      args.push('--force');
    } else if (options?.force === 'with-lease') {
      args.push('--force-with-lease');
    }
    if (options?.setUpstream) {
      args.push('-u');
    }
    if (remote) {
      args.push(remote);
      if (branch) {
        // Use full refspec to avoid ambiguity when tag and branch names collide
        args.push(`refs/heads/${branch}`);
      }
    }
    return this.execWithAuthRetry(args, remote);
  },

  /**
   * Pushes the current branch, used by the PushModal (which sends no
   * remote/branch when it detects an upstream) and by "push after
   * rebase/merge/…" follow-up actions. Mirrors the PushModal convention: when
   * the branch has an upstream we push with no remote/refspec (git resolves it
   * from the upstream); when it doesn't, we set upstream (-u) on the default
   * remote (origin if present, else the first remote). With no remotes
   * configured the push is skipped.
   *
   * `git branch -m old new` keeps the upstream config pointing at the old
   * branch (`branch.new.merge = refs/heads/old`), so a bare `git push` fails
   * with "The upstream branch of your current branch does not match". In that
   * case publish the renamed branch under its real name and retarget the
   * upstream (-u), which also makes later bare pushes work.
   */
  async pushCurrentBranch(this: GitService, options?: { force?: 'with-lease' | 'force' }): Promise<{ pushed: boolean; reason?: 'no-remote' }> {
    const current = (await this.branches()).find(b => b.current);
    if (!current) {
      throw new GitError('No current branch to push (detached HEAD)', null, []);
    }
    if (current.upstream) {
      const renamedRemote = await this.renamedUpstreamRemote(current.name);
      if (renamedRemote) {
        await this.push(renamedRemote, current.name, { force: options?.force, setUpstream: true });
        return { pushed: true };
      }
      await this.push(undefined, undefined, { force: options?.force });
      return { pushed: true };
    }
    const remote = await this.defaultPushRemote();
    if (!remote) {
      return { pushed: false, reason: 'no-remote' };
    }
    await this.push(remote, current.name, { force: options?.force, setUpstream: true });
    return { pushed: true };
  },

  /**
   * When a bare `git push` of `branch` would be refused because its upstream
   * ref is named differently (e.g. after `git branch -m`, #97), returns the
   * upstream's remote so the caller can publish under the local name instead.
   * Returns null when a bare push is fine:
   * - the upstream ref has the same name, or the upstream is a local branch;
   * - `push.default` is anything but `simple` (or unset): `upstream`/`tracking`
   *   push to the differently named upstream on purpose, and the rest
   *   (`current`/`matching`/`nothing`) never check the upstream name.
   * Remote and ref come from git (`%(upstream:remotename)`/`remoteref`), not
   * from splitting `origin/x`, since remote names may contain '/'.
   */
  async renamedUpstreamRemote(this: GitService, branch: string): Promise<string | null> {
    const pushDefault = (await this.exec(['config', '--get', 'push.default'], { silent: true }).catch(() => '')).trim();
    if (pushDefault && pushDefault !== 'simple') return null;
    const up = await this.upstreamOf(branch);
    if (!up || up.remote === '.') return null;
    return up.remoteRef === `refs/heads/${branch}` ? null : up.remote;
  },

  /** The upstream remote and ref of a local branch, or null when it has none. */
  async upstreamOf(this: GitService, branch: string): Promise<{ remote: string; remoteRef: string } | null> {
    const out = (await this.exec(
      ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`],
      { silent: true },
    ).catch(() => '')).trim();
    const [remote, remoteRef] = out.split('\0');
    return remote && remoteRef ? { remote, remoteRef } : null;
  },

  /**
   * Pushes the current branch only up to `hash` (an ancestor of HEAD), leaving
   * the later commits local: `git push <remote> <hash>:<ref>`.
   * With `remote` the target is `<remote>/<current branch>`. Without it the
   * target is the upstream, the way a plain push of the branch would resolve it
   * (a renamed branch goes to its own name, see renamedUpstreamRemote), or the
   * default remote when there is no upstream.
   * A commit source can't set an upstream, so there is no -u here.
   */
  async pushCommit(this: GitService, hash: string, remote?: string, options?: { force?: 'with-lease' | 'force' }): Promise<{ pushed: boolean; reason?: 'no-remote' }> {
    this.assertSafeRef(hash, 'push');
    const current = (await this.branches()).find(b => b.current);
    if (!current) {
      throw new GitError('No current branch to push (detached HEAD)', null, []);
    }
    let targetRemote = remote;
    let targetRef = `refs/heads/${current.name}`;
    if (!targetRemote && current.upstream) {
      const up = await this.upstreamOf(current.name);
      if (up) {
        targetRemote = up.remote;
        if (!(await this.renamedUpstreamRemote(current.name))) targetRef = up.remoteRef;
      }
    }
    if (!targetRemote) {
      const fallback = await this.defaultPushRemote();
      if (!fallback) return { pushed: false, reason: 'no-remote' };
      targetRemote = fallback;
    }
    this.assertSafeRef(targetRemote, 'push');
    const args = ['push'];
    if (options?.force === 'force') args.push('--force');
    else if (options?.force === 'with-lease') args.push('--force-with-lease');
    args.push(targetRemote, `${hash}:${targetRef}`);
    await this.execWithAuthRetry(args, targetRemote);
    return { pushed: true };
  },

  /**
   * Publishes a specific branch to the default remote with -u, used by the
   * "publish to remote" follow-up when creating a branch. Works whether or not
   * the branch is currently checked out. Skipped when no remotes are configured.
   */
  async publishBranch(this: GitService, name: string): Promise<{ pushed: boolean; reason?: 'no-remote' }> {
    this.assertSafeRef(name, 'push -u');
    const remote = await this.defaultPushRemote();
    if (!remote) {
      return { pushed: false, reason: 'no-remote' };
    }
    await this.push(remote, name, { setUpstream: true });
    return { pushed: true };
  },

  /**
   * The remote a plain `git push` would go to, in git's own order:
   * `branch.<current>.pushRemote`, `remote.pushDefault`,
   * `branch.<current>.remote`, then `origin`. Where git would give up (none of
   * those name a configured remote) the first remote is used, so a repo whose
   * only remote isn't called origin still works. Null when there are no remotes.
   */
  async defaultPushRemote(this: GitService): Promise<string | null> {
    const remotes = await this.getRemoteNames();
    if (remotes.length === 0) {
      return null;
    }
    const config = async (key: string) =>
      (await this.exec(['config', '--get', key], { silent: true }).catch(() => '')).trim();
    const branch = (await this.exec(['symbolic-ref', '--short', '-q', 'HEAD'], { silent: true }).catch(() => '')).trim();
    const candidates = [
      branch ? await config(`branch.${branch}.pushRemote`) : '',
      await config('remote.pushDefault'),
      branch ? await config(`branch.${branch}.remote`) : '',
      'origin',
    ];
    // A candidate may be a URL or '.' (the local repo); only a named remote counts.
    return candidates.find(c => c && remotes.includes(c)) ?? remotes[0];
  },

  /** `remote`, or the default push remote; throws when the repo has none. */
  async pushRemoteOr(this: GitService, remote: string | undefined, context: string): Promise<string> {
    if (remote) {
      this.assertSafeRef(remote, context);
      return remote;
    }
    const r = await this.defaultPushRemote();
    if (!r) throw new GitError('No remote configured', null, []);
    return r;
  },

  async addRemote(this: GitService, name: string, url: string): Promise<void> {
    this.assertSafeRef(name, 'remote add');
    this.assertSafeRemoteUrl(url);
    await this.exec(['remote', 'add', name, url]);
    this.cachedRemoteNames = null;
  },

  /** Accept the URL forms git itself takes for a remote (git-clone(1) "GIT
   *  URLS"): a `scheme://` URL on a built-in transport, the scp-like
   *  `[user@]host:path` (including ~/.ssh/config aliases), and a local path.
   *  Refused: anything git could read as an option, control characters, the
   *  `<transport>::<address>` remote-helper syntax (`ext::` runs a command),
   *  and `scheme://` on a scheme git would hand to a `git-remote-<scheme>`
   *  helper. */
  assertSafeRemoteUrl(this: GitService, url: string): void {
    if (typeof url !== 'string' || url.trim().length === 0) {
      throw new GitError('Invalid remote URL', null, []);
    }
    if (url.startsWith('-')) {
      throw new GitError(`Remote URL must not start with '-': ${url}`, null, []);
    }
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(url)) {
      throw new GitError('Remote URL contains control characters', null, []);
    }
    const helper = url.match(/^([A-Za-z0-9][A-Za-z0-9+.-]*)::/);
    if (helper) {
      throw new GitError(`Unsupported remote URL transport: ${helper[1]}`, null, []);
    }
    const m = url.match(/^([a-z][a-z0-9+.-]*):\/\//i);
    if (m) {
      const allowed = new Set(['http', 'https', 'git', 'ssh', 'git+ssh', 'ssh+git', 'ftp', 'ftps', 'file']);
      if (!allowed.has(m[1].toLowerCase())) {
        throw new GitError(`Unsupported remote URL scheme: ${m[1]}`, null, []);
      }
    }
    // Otherwise it is scp-like (a ':' before any '/') or a local path, both
    // of which git resolves without a remote helper.
  },

  async getRemoteUrl(this: GitService, remote: string): Promise<string> {
    this.assertSafeRef(remote, 'remote get-url');
    const raw = await this.exec(['remote', 'get-url', remote]);
    return raw.trim();
  },

  async removeRemote(this: GitService, name: string): Promise<void> {
    this.assertSafeRef(name, 'remote remove');
    await this.exec(['remote', 'remove', name]);
    this.cachedRemoteNames = null;
  },

  /** Point an existing remote at a new URL (fetch and push both follow it,
   *  unless a separate pushurl is configured). */
  async setRemoteUrl(this: GitService, name: string, url: string): Promise<void> {
    this.assertSafeRef(name, 'remote set-url');
    this.assertSafeRemoteUrl(url);
    await this.exec(['remote', 'set-url', name, url]);
  },

  async pushTag(this: GitService, name: string, remote?: string): Promise<string> {
    this.assertSafeRef(name, 'push refs/tags');
    const r = await this.pushRemoteOr(remote, 'push refs/tags');
    return this.execWithAuthRetry(['push', r, `refs/tags/${name}`], r);
  },

  async pushTagToAllRemotes(this: GitService, name: string): Promise<void> {
    this.assertSafeRef(name, 'push refs/tags');
    const remotes = await this.getRemoteNames();
    for (const r of remotes) {
      await this.execWithAuthRetry(['push', r, `refs/tags/${name}`], r);
    }
  },

  async pushAllTags(this: GitService, remote?: string): Promise<string> {
    const r = await this.pushRemoteOr(remote, 'push --tags');
    return this.execWithAuthRetry(['push', r, '--tags'], r);
  },

  /**
   * Deletes `name` on the remote. `expect`: the commit the branch must still
   * be at there (`--force-with-lease`), so a check made against the
   * remote-tracking ref can't delete commits pushed since the last fetch; git
   * then refuses with "stale info".
   */
  async deleteRemoteBranch(this: GitService, name: string, remote?: string, options?: { expect?: string }): Promise<string> {
    this.assertSafeRef(name, 'push --delete');
    const r = await this.pushRemoteOr(remote, 'push --delete');
    const args = ['push'];
    if (options?.expect) {
      if (!/^[0-9a-f]{40,64}$/i.test(options.expect)) throw new GitError(`Invalid commit: ${options.expect}`, null, []);
      args.push(`--force-with-lease=refs/heads/${name}:${options.expect}`);
    }
    args.push(r, '--delete', name);
    return this.execWithAuthRetry(args, r);
  },

  /**
   * Whether `<remote>/<name>`'s work is already in `<remote>`'s default
   * branch, from the remote-tracking refs (no network): its tip in that
   * branch's history, else `git cherry` (commits merged as other commits with
   * the same patch, as a rebase merge leaves them). The default branch is
   * `<remote>/HEAD`, else the first of main / master / trunk / develop on that
   * remote. Squash merges are not recognised (`unmerged`).
   */
  async remoteBranchMergeState(this: GitService, name: string, remote: string): Promise<RemoteBranchMergeState> {
    this.assertSafeRef(name, 'cherry');
    this.assertSafeRef(remote, 'cherry');
    const prefix = `refs/remotes/${remote}/`;
    const raw = await this.exec(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', prefix], { priority: 'interactive' });
    const refs = new Map<string, { hash: string; symref: string }>();
    for (const line of raw.split('\n')) {
      const [ref = '', hash = '', symref = ''] = line.split('\0');
      if (ref.startsWith(prefix) && hash) refs.set(ref, { hash: hash.trim(), symref: symref.trim() });
    }
    const ref = prefix + name;
    const tip = refs.get(ref)?.hash;
    if (!tip) return { state: 'unknown', reason: 'missing' };

    const headTarget = refs.get(`${prefix}HEAD`)?.symref;
    const into = headTarget && refs.has(headTarget)
      ? headTarget
      : ['main', 'master', 'trunk', 'develop'].map(n => prefix + n).find(r => refs.has(r));
    if (!into) return { state: 'unknown', reason: 'noDefault', tip };
    const intoShort = `${remote}/${into.slice(prefix.length)}`;
    if (into === ref) return { state: 'unknown', reason: 'isDefault', tip, into: intoShort };

    // `git cherry <into> <tip>`: one line per non-merge commit of the branch
    // that `into` doesn't have, `-` when `into` has one with the same patch.
    // None at all: the tip is in its history (or what it adds is only merge
    // commits, which bring nothing of its own).
    const lines = (await this.exec(['cherry', into, tip], { priority: 'interactive' })).split('\n').map(l => l.trim()).filter(Boolean);
    const unmerged = lines.filter(l => l.startsWith('+')).length;
    if (unmerged > 0) return { state: 'unmerged', into: intoShort, tip, unmerged };
    return { state: lines.length > 0 ? 'equivalent' : 'merged', into: intoShort, tip };
  },

  async deleteRemoteTag(this: GitService, name: string, remote?: string): Promise<string> {
    this.assertSafeRef(name, 'push :refs/tags');
    const r = await this.pushRemoteOr(remote, 'push :refs/tags');
    return this.execWithAuthRetry(['push', r, `:refs/tags/${name}`], r);
  },

  async deleteTagFromAllRemotes(this: GitService, name: string): Promise<void> {
    this.assertSafeRef(name, 'push :refs/tags');
    const remotes = await this.getRemoteNames();
    const errors: unknown[] = [];
    for (const r of remotes) {
      try {
        await this.execWithAuthRetry(['push', r, `:refs/tags/${name}`], r);
      } catch (err) {
        // A tag that was never pushed to this remote makes git fail with
        // "remote ref does not exist" — that's already the desired end state,
        // so skip it and keep deleting from the remaining remotes. Anything
        // else (auth, network) is collected and surfaced after every remote
        // has been attempted, so one bad remote can't block the others.
        if (err instanceof GitError && /remote ref does not exist/i.test(err.stderr)) {
          continue;
        }
        errors.push(err);
      }
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      // Surface every failing remote, not just the first, so one error doesn't
      // hide the others.
      throw new AggregateError(errors, `Failed to delete tag from ${errors.length} remotes`);
    }
  },
};
