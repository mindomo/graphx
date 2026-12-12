import type { BranchInfo, TagInfo, RemoteInfo, StashEntry, WorktreeInfo, BranchData, HeadInfo } from '../types';

const UNKNOWN_HEAD: HeadInfo = { detached: false, hash: '' };

class BranchStore {
  // Raw: each update replaces the arrays whole (setData), and nothing edits
  // them in place, so deep proxies over hundreds of refs would only cost.
  head = $state.raw<HeadInfo>(UNKNOWN_HEAD);
  branches = $state.raw<BranchInfo[]>([]);
  tags = $state.raw<TagInfo[]>([]);
  remotes = $state.raw<RemoteInfo[]>([]);
  stashes = $state.raw<StashEntry[]>([]);
  worktrees = $state.raw<WorktreeInfo[]>([]);

  // Derived so they only recompute when `branches` changes, not on every
  // access. currentBranch in particular is read many times while building a
  // single context menu, where the old plain-getter Array.find() re-ran each
  // time.
  private _localBranches = $derived(this.branches.filter((b) => !b.remote));
  private _remoteBranches = $derived(this.branches.filter((b) => !!b.remote));
  private _currentBranch = $derived(this.branches.find((b) => b.current));
  private _hereWorktree = $derived.by(() => {
    const local = this.branches.find((b) => b.current && !b.remote);
    const here = this.head.detached
      ? this.worktrees.find((w) => w.detached && !!this.head.hash && w.hash === this.head.hash)
      : local ? this.worktrees.find((w) => !w.detached && w.branch === local.name) : undefined;
    // Not known yet (no head, unborn branch): the main worktree, as before.
    return here ?? this.worktrees.find((w) => w.isMain);
  });
  private _otherWorktrees = $derived(this.worktrees.filter((w) => w !== this._hereWorktree));

  get localBranches(): BranchInfo[] {
    return this._localBranches;
  }

  get remoteBranches(): BranchInfo[] {
    return this._remoteBranches;
  }

  get currentBranch(): BranchInfo | undefined {
    return this._currentBranch;
  }

  /** The worktree this window shows: the one with HEAD's branch (or, detached, HEAD's commit). */
  get hereWorktree(): WorktreeInfo | undefined {
    return this._hereWorktree;
  }

  /** Every worktree but this window's, the main one included when this window is a linked one. */
  get otherWorktrees(): WorktreeInfo[] {
    return this._otherWorktrees;
  }

  /** The other worktree that has `branch` checked out (so it can't be checked out here). */
  worktreeOf(branch: string): WorktreeInfo | undefined {
    return this._otherWorktrees.find((w) => !w.detached && w.branch === branch);
  }

  setData(data: BranchData) {
    this.head = data.head ?? UNKNOWN_HEAD;
    this.branches = data.branches;
    this.tags = data.tags;
    this.remotes = data.remotes;
    this.stashes = data.stashes;
    this.worktrees = data.worktrees ?? [];
  }
}

export const branchStore = new BranchStore();
