import { describe, it, expect } from 'vitest';
import {
  buildBranchGroups,
  buildWorktreeGroup,
  currentBranchAncestors,
  flattenBranches,
  openByDefault,
  remoteShortName,
  type BranchEntry,
  type BranchNode,
} from '../branchTree';

const b = (name: string, over: Partial<BranchEntry> = {}): BranchEntry => ({ name, hash: 'h', current: false, ahead: 0, behind: 0, ...over });

const labels = (nodes: readonly BranchNode[]) => nodes.map(n => n.label);
const children = (n: BranchNode) => (n.kind === 'group' || n.kind === 'folder' ? n.children : []);

describe('branchTree', () => {
  it('groups Local, then each remote by name, including remotes seen only in refs', () => {
    const groups = buildBranchGroups(
      [b('main'), b('upstream/main', { remote: 'upstream' }), b('origin/dev', { remote: 'origin' })],
      [{ name: 'origin', fetchUrl: 'f', pushUrl: 'p' }],
      'Local',
    );
    expect(labels(groups)).toEqual(['Local', 'origin', 'upstream']);
    expect(groups.map(g => g.id)).toEqual(['local', 'remote:origin', 'remote:upstream']);
    const upstream = groups[2];
    expect(upstream.kind === 'group' && upstream.remote).toEqual({ name: 'upstream', fetchUrl: '', pushUrl: '' });
  });

  it('sorts main/master/develop first, then by name, with folders after the branches', () => {
    const [local] = buildBranchGroups(
      [b('zeta'), b('feature/b'), b('Alpha'), b('master'), b('feature/a'), b('develop')],
      [],
      'Local',
    );
    expect(labels(children(local))).toEqual(['develop', 'master', 'Alpha', 'zeta', 'feature']);
    const folder = children(local)[4];
    expect(folder.id).toBe('local/f:feature');
    expect(labels(children(folder))).toEqual(['a', 'b']);
    expect(children(folder)[0].id).toBe('local/b:feature/a');
  });

  it('names remote branches without the remote prefix and leaves out `origin/HEAD`', () => {
    const groups = buildBranchGroups(
      [b('origin', { remote: 'origin' }), b('origin/HEAD', { remote: 'origin' }), b('origin/main', { remote: 'origin' }), b('origin/fix/x', { remote: 'origin' })],
      [{ name: 'origin', fetchUrl: 'f', pushUrl: 'p' }],
      'Local',
    );
    expect(labels(children(groups[1]))).toEqual(['main', 'fix']);
    expect(remoteShortName(b('origin/fix/x', { remote: 'origin' }))).toBe('fix/x');
  });

  it('only the Local group starts open; rows follow what is open', () => {
    const groups = buildBranchGroups([b('main'), b('feat/x'), b('origin/main', { remote: 'origin' })], [], 'Local');
    expect(openByDefault(groups[0])).toBe(true);
    expect(openByDefault(groups[1])).toBe(false);
    const rows = flattenBranches(groups, openByDefault);
    expect(rows.map(r => `${r.depth}:${r.node.label}`)).toEqual(['0:Local', '1:main', '1:feat', '0:origin']);
    expect(rows[1].parent).toBe(0);
    expect(rows[3].parent).toBeUndefined();

    const all = flattenBranches(groups, () => true);
    expect(all.map(r => r.node.label)).toEqual(['Local', 'main', 'feat', 'x', 'origin', 'main']);
    expect(all[3].parent).toBe(2);
  });

  it('finds the group and folders around the current branch', () => {
    const groups = buildBranchGroups([b('main'), b('team/me/work', { current: true })], [], 'Local');
    expect(currentBranchAncestors(groups)).toEqual(['local', 'local/f:team', 'local/f:team/me']);
    expect(currentBranchAncestors(buildBranchGroups([b('main')], [], 'Local'))).toEqual([]);
  });
  describe('the Worktrees group', () => {
    const wt = (path: string, over: Record<string, unknown> = {}) =>
      ({ path, hash: 'abcdef1234', branch: '', detached: false, locked: false, prunable: false, isMain: false, ...over });
    const L = { group: 'Worktrees', add: 'Add Worktree...', prune: 'Prune' };

    it('is there only with linked worktrees', () => {
      expect(buildWorktreeGroup([], undefined, L)).toBeNull();
      expect(buildWorktreeGroup([wt('/repo', { isMain: true, branch: 'main' })], undefined, L)).toBeNull();
    });

    it('lists each folder by name in git\'s order, marks this repository\'s, then the actions', () => {
      const g = buildWorktreeGroup([
        wt('/src/repo', { isMain: true, branch: 'main' }),
        wt('C:\\wt\\topic', { branch: 'topic' }),
        wt('/gone', { prunable: true }),
      ], 'C:\\wt\\topic', L)!;
      expect(g.id).toBe('worktrees');
      expect(openByDefault(g)).toBe(true);
      expect(labels(children(g))).toEqual(['repo', 'topic', 'gone', 'Add Worktree...', 'Prune']);
      expect(children(g).map(n => (n.kind === 'worktree' ? n.here : null))).toEqual([false, true, false, null, null]);
      expect(children(g).map(n => n.kind)).toEqual(['worktree', 'worktree', 'worktree', 'action', 'action']);
    });

    it('takes the main one for this repository when it is not known, and offers Prune only for a missing folder', () => {
      const g = buildWorktreeGroup([wt('/repo', { isMain: true, branch: 'main' }), wt('/wt', { branch: 'topic' })], undefined, L)!;
      expect(children(g).map(n => (n.kind === 'worktree' ? n.here : n.label))).toEqual([true, false, 'Add Worktree...']);
      expect(flattenBranches([g], () => true).map(r => r.depth)).toEqual([0, 1, 1, 1]);
    });
  });
});
