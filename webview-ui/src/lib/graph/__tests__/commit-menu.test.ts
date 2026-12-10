import { describe, it, expect, beforeEach, vi } from 'vitest';
import { commitMenuItems, uncommittedMenuItems, type CommitMenuActions, type CommitMenuContext } from '../commit-menu';
import { branchStore } from '../../stores/branches.svelte';
import { commitStore } from '../../stores/commits.svelte';
import { uiStore } from '../../stores/ui.svelte';
import type { Commit, Ref } from '../../types';
import type { MenuItem } from '../../../components/common/ContextMenu.svelte';

function commit(hash: string, refs: Ref[] = [], parents: string[] = []): Commit {
  return {
    hash, abbreviatedHash: hash.slice(0, 7),
    author: { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00Z' },
    committer: { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00Z' },
    subject: `subject ${hash}`, parents, refs,
  };
}

function context(over: Partial<CommitMenuContext> = {}) {
  const actions = Object.fromEntries([
    'closeMenu', 'withMessages', 'checkout', 'checkoutRemote', 'checkoutDetached', 'squash', 'selectionRebase',
    'cherryPick', 'rebaseOnto', 'interactiveRebase', 'reset', 'revert', 'autosquash', 'bisectSelectBad',
    'bisectStart', 'bisectCancelSelect', 'setMergeCollapsed',
  ].map(k => [k, vi.fn()])) as unknown as { [K in keyof CommitMenuActions]: ReturnType<typeof vi.fn> } & CommitMenuActions;
  const ctx: CommitMenuContext = {
    compact: false, displayCommits: [], localBranchMap: new Map(), currentBranchCommits: new Set(),
    currentBranchLocalOnly: new Set(), bisectBadCommit: null, mergeFoldState: { anyExpanded: false, anyCollapsed: false },
    foldOf: () => undefined, foldKindOf: () => undefined, foldLabel: () => 'fold', actions, ...over,
  };
  return { ctx, actions };
}

const labels = (items: MenuItem[]) => items.map(i => (i.separator ? '---' : i.label));
const find = (items: MenuItem[], label: string) => items.find(i => i.label === label)!;

beforeEach(() => {
  branchStore.branches = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h1' }];
  branchStore.head = { detached: false, hash: 'h1', name: 'main' } as typeof branchStore.head;
  branchStore.remotes = [];
  branchStore.stashes = [];
  branchStore.worktrees = [];
  uiStore.multiSelectArmed = false;
  uiStore.selectedCommitHashes = [];
  uiStore.pinnedHash = null;
  commitStore.commits = [];
});

describe('commitMenuItems', () => {
  it('offers a branch submenu, then the commit actions, routed to the graph', () => {
    const c = commit('c1', [{ type: 'branch', name: 'feature' }]);
    const { ctx, actions } = context();
    const items = commitMenuItems(c, ctx);
    expect(items[0].label).toBe('feature');
    expect(labels(items[0].children!)).toContain('Checkout');
    find(items[0].children!, 'Checkout').action();
    expect(actions.checkout).toHaveBeenCalledWith('feature');

    // Not on the current branch: rebase onto it is offered; reset is (not HEAD).
    const rebase = items.find(i => /^Rebase/.test(i.label) && !/Interactive/i.test(i.label));
    rebase!.action();
    expect(actions.rebaseOnto).toHaveBeenCalledWith('c1');
    items.find(i => /^Reset/.test(i.label))!.action();
    expect(actions.reset).toHaveBeenCalledWith('c1');
    items.find(i => /^Cherry/.test(i.label))!.action();
    expect(actions.cherryPick).toHaveBeenCalledWith(['c1']);
    items.find(i => /^Revert/.test(i.label))!.action();
    expect(actions.revert).toHaveBeenCalledWith('c1');
  });

  it('leads an incoming commit\'s menu with bringing the branch up to it', () => {
    const bringIn = vi.fn();
    const { ctx } = context({ incomingItems: (hash) => (hash === 'in1' ? [{ label: 'Fast-forward main to this commit', action: bringIn }] : []) });
    const items = commitMenuItems(commit('in1'), ctx);
    expect(labels(items).slice(0, 2)).toEqual(['Fast-forward main to this commit', '---']);
    items[0].action();
    expect(bringIn).toHaveBeenCalled();
    expect(labels(commitMenuItems(commit('other'), ctx))[0]).not.toBe('Fast-forward main to this commit');
  });

  it('leaves revert, interactive rebase and bisect out for reflog-only commits', () => {
    const c = { ...commit('c1'), unreachable: true };
    const items = commitMenuItems(c, context().ctx);
    expect(items.some(i => /^Revert/.test(i.label))).toBe(false);
    expect(items.some(i => /interactive/i.test(i.label))).toBe(false);
    expect(items.some(i => /bisect/i.test(i.label) || /bad/i.test(i.label))).toBe(false);
  });

  it('starts a bisect from the commit picked as bad', () => {
    const { ctx, actions } = context({ bisectBadCommit: 'bad1' });
    const items = commitMenuItems(commit('good1'), ctx);
    const start = items.find(i => /good/i.test(i.label))!;
    start.action();
    expect(actions.bisectStart).toHaveBeenCalledWith('bad1', 'good1');
  });

  it('shows the selection menu when the commit is part of a multi-selection', () => {
    const a = commit('a', [], ['b']);
    const b = commit('b');
    uiStore.multiSelectArmed = true;
    uiStore.selectedCommitHashes = ['a', 'b'];
    const { ctx, actions } = context({ displayCommits: [a, b] });
    const items = commitMenuItems(a, ctx);
    const pick = items.find(i => /^Cherry/.test(i.label))!;
    pick.action();
    // Oldest first.
    expect(actions.cherryPick).toHaveBeenCalledWith(['b', 'a']);
    expect(items.some(i => /^Revert/.test(i.label))).toBe(false);
  });

  it('offers this fold and the fold-all items, only outside a pinned reveal', () => {
    const { ctx, actions } = context({
      foldOf: () => 'expanded', mergeFoldState: { anyExpanded: true, anyCollapsed: false },
      foldLabel: () => 'Collapse Merge',
    });
    const items = commitMenuItems(commit('m1'), ctx);
    find(items, 'Collapse Merge').action();
    expect(actions.setMergeCollapsed).toHaveBeenCalledWith('m1', true);
    uiStore.pinnedHash = 'm1';
    expect(labels(commitMenuItems(commit('m1'), ctx))).not.toContain('Collapse Merge');
  });
});

describe('uncommittedMenuItems', () => {
  it('offers amend on HEAD, closing the menu and asking for the message first', () => {
    const head = commit('h1', [{ type: 'head', name: 'main' }]);
    commitStore.commits = [head];
    const { ctx, actions } = context();
    const items = uncommittedMenuItems(ctx);
    expect(items).toHaveLength(1); // nothing to stash
    items[0].action();
    expect(actions.closeMenu).toHaveBeenCalled();
    expect(actions.withMessages.mock.calls[0][0]).toEqual([head]);
  });

  it('is empty with no changes and no HEAD commit', () => {
    expect(uncommittedMenuItems(context().ctx)).toEqual([]);
  });
});
