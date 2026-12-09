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

  get localBranches(): BranchInfo[] {
    return this._localBranches;
  }

  get remoteBranches(): BranchInfo[] {
    return this._remoteBranches;
  }

  get currentBranch(): BranchInfo | undefined {
    return this._currentBranch;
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
