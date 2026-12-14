import { describe, it, expect, vi, beforeEach } from 'vitest';

const win = vi.hoisted(() => ({ showInformationMessage: vi.fn() }));
vi.mock('vscode', () => ({ window: win, l10n: { t: (s: string) => s } }));

import { GitError } from '../../git/git-error';
import type { RemoteBranchMergeState } from '../../git/types';
import { assertMerged, branchesFeature } from '../branches';
import type { FeatureContext } from '../context';

const TIP = 'a'.repeat(40);
const MERGED: RemoteBranchMergeState = { state: 'merged', into: 'origin/main', tip: TIP };
const UNMERGED: RemoteBranchMergeState = { state: 'unmerged', into: 'origin/main', tip: TIP, unmerged: 2 };

function setup(state: RemoteBranchMergeState, opts: { upstream?: string } = {}) {
  const git = {
    remoteBranchMergeState: vi.fn(async () => state),
    deleteRemoteBranch: vi.fn(async () => ''),
    deleteBranch: vi.fn(async () => {}),
    worktreeRemove: vi.fn(async () => {}),
    branches: vi.fn(async () => [{ name: 'feat', current: false, ahead: 0, behind: 0, hash: 'h', upstream: opts.upstream }]),
    remotes: vi.fn(async () => [{ name: 'origin', fetchUrl: '', pushUrl: '' }]),
    pushRemoteOr: vi.fn(async () => 'origin'),
  };
  const post = vi.fn();
  const ctx = { git, post, refreshAll: vi.fn(async () => {}) } as unknown as FeatureContext;
  return { git, post, handlers: branchesFeature(ctx).handlers };
}

describe('assertMerged', () => {
  it('returns the tip to lease on when merged or rebase-merged', () => {
    expect(assertMerged(MERGED, 'origin', 'feat')).toBe(TIP);
    expect(assertMerged({ ...MERGED, state: 'equivalent' }, 'origin', 'feat')).toBe(TIP);
  });

  it('throws, saying why, otherwise', () => {
    expect(() => assertMerged(UNMERGED, 'origin', 'feat')).toThrow('remoteBranchNotMerged');
    expect(() => assertMerged({ state: 'unknown', reason: 'isDefault', tip: TIP }, 'origin', 'main')).toThrow('remoteBranchIsDefault');
    expect(() => assertMerged({ state: 'unknown', reason: 'noDefault', tip: TIP }, 'origin', 'feat')).toThrow('remoteBranchNoDefault');
    expect(() => assertMerged({ state: 'unknown', reason: 'missing' }, 'origin', 'feat')).toThrow('remoteBranchNotFetched');
  });
});

describe('deleteRemoteBranch handler', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('deletes a merged branch, leased on the commit it checked', async () => {
    const { git, handlers } = setup(MERGED);
    await handlers.deleteRemoteBranch({ type: 'deleteRemoteBranch', payload: { remote: 'origin', name: 'feat' } });
    expect(git.remoteBranchMergeState).toHaveBeenCalledWith('feat', 'origin');
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith('feat', 'origin', { expect: TIP });
  });

  it('refuses an unmerged branch without force', async () => {
    const { git, handlers } = setup(UNMERGED);
    await expect(handlers.deleteRemoteBranch({ type: 'deleteRemoteBranch', payload: { remote: 'origin', name: 'feat' } }))
      .rejects.toThrow('remoteBranchNotMerged');
    expect(git.deleteRemoteBranch).not.toHaveBeenCalled();
  });

  it('deletes an unmerged branch with force, unchecked', async () => {
    const { git, handlers } = setup(UNMERGED);
    await handlers.deleteRemoteBranch({ type: 'deleteRemoteBranch', payload: { remote: 'origin', name: 'feat', force: true } });
    expect(git.remoteBranchMergeState).not.toHaveBeenCalled();
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith('feat', 'origin', { expect: undefined });
  });

  it('reports a remote that moved since the last fetch', async () => {
    const { git, handlers } = setup(MERGED);
    git.deleteRemoteBranch.mockRejectedValueOnce(new GitError(' ! [rejected]        (delete) -> feat (stale info)', 1, []));
    await expect(handlers.deleteRemoteBranch({ type: 'deleteRemoteBranch', payload: { remote: 'origin', name: 'feat' } }))
      .rejects.toThrow('remoteBranchMoved');
  });
});

describe('deleteBranch handler with "Also delete remote branch"', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const msg = (force = false) => ({ type: 'deleteBranch' as const, payload: { name: 'feat', force, deleteRemote: true } });

  it('checks the upstream before deleting anything, and stops when it is unmerged', async () => {
    const { git, handlers } = setup(UNMERGED, { upstream: 'origin/feat' });
    await expect(handlers.deleteBranch(msg())).rejects.toThrow('remoteBranchNotMerged');
    expect(git.deleteBranch).not.toHaveBeenCalled();
    expect(git.deleteRemoteBranch).not.toHaveBeenCalled();
  });

  it('deletes both when the upstream is merged', async () => {
    const { git, handlers } = setup(MERGED, { upstream: 'origin/feat' });
    await handlers.deleteBranch(msg());
    expect(git.deleteBranch).toHaveBeenCalledWith('feat', false);
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith('feat', 'origin', { expect: TIP });
  });

  it('force (-D) deletes both without checking', async () => {
    const { git, handlers } = setup(UNMERGED, { upstream: 'origin/feat' });
    await handlers.deleteBranch(msg(true));
    expect(git.remoteBranchMergeState).not.toHaveBeenCalled();
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith('feat', 'origin', { expect: undefined });
  });

  it('leaves an unfetched guessed copy (no upstream) alone, still deleting the local branch', async () => {
    const { git, handlers } = setup({ state: 'unknown', reason: 'missing' });
    await handlers.deleteBranch(msg());
    expect(git.deleteBranch).toHaveBeenCalled();
    expect(git.deleteRemoteBranch).not.toHaveBeenCalled();
  });
});
