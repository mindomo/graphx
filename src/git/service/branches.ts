// Branch changes: checkout, create, delete, rename, merge, reset, upstream.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import type { BranchCreator } from '../types';
import {
  addWalkedCommit, BRANCH_TIPS_FORMAT, computeBranchCreators, CREATOR_LOG_FORMAT, creatorBaseRefs, parseBranchTips, type WalkedCommit,
} from '../branch-creators';

/** Where a fast-forward runs: see `fastForwardPlan`. */
export type FastForwardPlace = { kind: 'ref' } | { kind: 'here' } | { kind: 'worktree'; path: string };

export type FastForwardPlan =
  | { ok: true; upstream: string; place: FastForwardPlace }
  | { ok: false; reason: 'noBranch' | 'noUpstream' }
  | { ok: false; reason: 'diverged' | 'upToDate'; upstream: string }
  | { ok: false; reason: 'missingWorktree'; upstream: string; path: string };

export const branchesMethods = {
  /**
   * Who each branch (local and remote, by full ref) is attributed to, see
   * BranchCreator: one for-each-ref for the tips and their authors, then one
   * first-parent `git log` from every tip, without the default branch's
   * history, streamed (tips and bases go in on stdin, so any number of
   * branches fits). Background priority: nothing waits on it. Without a
   * known default branch every branch gets its tip's author.
   */
  async branchCreators(this: GitService): Promise<Record<string, BranchCreator>> {
    const tips = parseBranchTips(await this.exec(
      ['for-each-ref', `--format=${BRANCH_TIPS_FORMAT}`, 'refs/heads', 'refs/remotes'],
      { priority: 'background' },
    ));
    const bases = creatorBaseRefs(tips);
    const commits = new Map<string, WalkedCommit>();
    if (bases.length > 0) {
      const hashOf = new Map(tips.map(t => [t.ref, t.hash]));
      const starts = [...new Set(tips.filter(t => !t.symref).map(t => t.hash))];
      const stdin = [...starts, ...bases.map(r => `^${hashOf.get(r)}`)].join('\n') + '\n';
      for await (const line of this.execRecords(['log', '--first-parent', '--no-show-signature', `--format=${CREATOR_LOG_FORMAT}`, '--stdin'], '\n', { stdin, priority: 'background' })) {
        addWalkedCommit(commits, line.toString('utf8'));
      }
    }
    return computeBranchCreators(tips, commits);
  },

  async checkout(this: GitService, ref: string, options?: { force?: boolean; merge?: boolean }): Promise<void> {
    this.assertSafeRef(ref, 'checkout');
    const args = ['checkout'];
    if (options?.force) { args.push('--force'); }
    if (options?.merge) { args.push('--merge'); }
    args.push(ref);
    await this.exec(args);
  },

  async clean(this: GitService, directories = true, force = true): Promise<void> {
    const args = ['clean'];
    if (force) { args.push('-f'); }
    if (directories) { args.push('-d'); }
    await this.exec(args);
  },

  async createBranch(this: GitService, name: string, startPoint?: string): Promise<void> {
    this.assertSafeRef(name, 'branch');
    const args = ['branch', name];
    if (startPoint) {
      this.assertSafeRef(startPoint, 'branch');
      args.push(startPoint);
    }
    await this.exec(args);
  },

  async createAndCheckoutBranch(this: GitService, name: string, startPoint?: string, options?: { merge?: boolean }): Promise<void> {
    this.assertSafeRef(name, 'checkout -b');
    const args = ['checkout'];
    if (options?.merge) { args.push('--merge'); }
    args.push('-b', name);
    if (startPoint) {
      this.assertSafeRef(startPoint, 'checkout -b');
      if (await this.isRemoteBranch(startPoint)) {
        args.push('--track');
      }
      args.push(startPoint);
    }
    await this.exec(args);
  },

  async deleteBranch(this: GitService, name: string, force?: boolean): Promise<void> {
    this.assertSafeRef(name, 'branch -d');
    await this.exec(['branch', force ? '-D' : '-d', name]);
  },

  async renameBranch(this: GitService, oldName: string, newName: string): Promise<void> {
    this.assertSafeRef(oldName, 'branch -m');
    this.assertSafeRef(newName, 'branch -m');
    await this.exec(['branch', '-m', oldName, newName]);
  },

  async merge(this: GitService, branch: string, options?: { noFf?: boolean; ffOnly?: boolean; squash?: boolean }): Promise<void> {
    this.assertSafeRef(branch, 'merge');
    const args = ['merge', branch];
    if (options?.noFf) {
      args.push('--no-ff');
    }
    if (options?.ffOnly) {
      args.push('--ff-only');
    }
    if (options?.squash) {
      args.push('--squash');
    }
    await this.exec(args);
    if (options?.squash) {
      await this.exec(['commit', '--no-edit']);
    }
  },

  /**
   * Brings `target` (the upstream, or one of its commits) into the checked-out
   * branch: `ff` moves the branch up and fails rather than make a merge commit,
   * `merge` fast-forwards when it can and otherwise records a merge commit,
   * `rebase` replays the branch's own commits on top. Uncommitted changes are
   * stashed and put back (`--autostash`; on a conflict git keeps them until
   * the merge or rebase ends).
   */
  async integrate(this: GitService, target: string, mode: 'ff' | 'merge' | 'rebase'): Promise<void> {
    this.assertSafeRef(target, 'integrate');
    const args = mode === 'rebase'
      ? ['rebase', '--autostash', target]
      : ['merge', '--autostash', mode === 'ff' ? '--ff-only' : '--no-edit', target];
    await this.exec(args);
  },

  async abortMerge(this: GitService): Promise<void> {
    await this.exec(['merge', '--abort']);
  },

  /** Fast-forward a local branch to a source ref WITHOUT checking it out, via a
   *  local refspec fetch (`git fetch . <src>:<local>`). Because no `+` is used,
   *  git rejects the update when it is not a fast-forward, so diverged local
   *  commits are never clobbered. Works offline against an already-fetched
   *  remote-tracking ref and leaves the working tree / current branch untouched. */
  async fastForwardRef(this: GitService, localBranch: string, sourceRef: string): Promise<void> {
    this.assertSafeRef(localBranch, 'fast-forward');
    this.assertSafeRef(sourceRef, 'fast-forward');
    await this.exec(['fetch', '.', `${sourceRef}:${localBranch}`]);
  },

  /**
   * How local `branch` would be fast-forwarded to its upstream (the
   * already-fetched remote-tracking ref; no network): `ok: false` with the
   * reason it can't, else `place` = where it is checked out. `here` = this
   * worktree's current branch (a merge here); `worktree` = another linked
   * worktree's (git refuses to move a branch checked out anywhere, so the merge
   * runs there); `ref` = nowhere (only the ref moves).
   */
  async fastForwardPlan(this: GitService, branch: string): Promise<FastForwardPlan> {
    const [branches, worktrees] = await Promise.all([this.branches(), this.worktreeList()]);
    const b = branches.find(x => !x.remote && x.name === branch);
    if (!b) return { ok: false, reason: 'noBranch' };
    if (!b.upstream || b.upstreamGone) return { ok: false, reason: 'noUpstream' };
    if (b.ahead > 0) return { ok: false, reason: 'diverged', upstream: b.upstream };
    if (b.behind === 0) return { ok: false, reason: 'upToDate', upstream: b.upstream };
    if (b.current) return { ok: true, upstream: b.upstream, place: { kind: 'here' } };
    const wt = worktrees.find(w => !w.detached && w.branch === branch);
    if (!wt) return { ok: true, upstream: b.upstream, place: { kind: 'ref' } };
    if (wt.prunable) return { ok: false, reason: 'missingWorktree', upstream: b.upstream, path: wt.path };
    return { ok: true, upstream: b.upstream, place: { kind: 'worktree', path: wt.path } };
  },

  /** Carries out a `fastForwardPlan`: never anything but a fast-forward
   *  (`--ff-only`, or a `+`-less refspec), local changes autostashed. */
  async fastForwardBranch(this: GitService, branch: string, upstream: string, place: FastForwardPlace): Promise<void> {
    if (place.kind === 'ref') return this.fastForwardRef(branch, upstream);
    this.assertSafeRef(upstream, 'fast-forward');
    const at = place.kind === 'worktree' ? ['-C', place.path] : [];
    await this.exec([...at, 'merge', '--autostash', '--ff-only', upstream]);
  },

  async setUpstream(this: GitService, localBranch: string, remote: string, remoteBranch: string, options?: { createRemote?: boolean }): Promise<void> {
    this.assertSafeRef(localBranch, 'setUpstream');
    this.assertSafeRef(remote, 'setUpstream');
    this.assertSafeRef(remoteBranch, 'setUpstream');
    if (options?.createRemote) {
      await this.execWithAuthRetry(['push', '-u', remote, `${localBranch}:${remoteBranch}`], remote);
    } else {
      await this.exec(['branch', '--set-upstream-to', `${remote}/${remoteBranch}`, localBranch]);
    }
  },

  async reset(this: GitService, ref: string, mode: 'soft' | 'mixed' | 'hard'): Promise<void> {
    this.assertSafeRef(ref, 'reset');
    await this.exec(['reset', `--${mode}`, ref]);
  },
};
