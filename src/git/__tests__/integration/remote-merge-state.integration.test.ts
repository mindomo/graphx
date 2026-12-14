import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { GitError } from '../../git-error';
import { TempRepo, commit, createTempRepo, runGit } from './helpers';

// Deleting a remote branch only when its work is in the remote's default
// branch: remoteBranchMergeState reads the remote-tracking refs (merged,
// rebase-merged via git cherry, unmerged, no answer), and deleteRemoteBranch's
// lease refuses a delete when the remote moved since the last fetch.
describe('GitService integration — remoteBranchMergeState / leased delete', () => {
  let work: TempRepo;
  let bare: TempRepo;
  let svc: GitService;
  const rev = (ref: string) => runGit(work.path, ['rev-parse', ref]).trim();
  const remoteHeads = () => runGit(bare.path, ['for-each-ref', '--format=%(refname)', 'refs/heads']);

  /** `feat` off main with two commits, pushed; main pushed; origin/HEAD → origin/main. */
  beforeEach(() => {
    work = createTempRepo();
    bare = createTempRepo({ bare: true });
    svc = new GitService(work.path);
    commit(work.path, 'init', { 'a.txt': 'a\n' });
    runGit(work.path, ['remote', 'add', 'origin', bare.path]);
    runGit(work.path, ['checkout', '-b', 'feat']);
    commit(work.path, 'b', { 'b.txt': 'b\n' });
    commit(work.path, 'c', { 'c.txt': 'c\n' });
    runGit(work.path, ['checkout', 'main']);
    runGit(work.path, ['push', 'origin', 'main', 'feat']);
    runGit(work.path, ['remote', 'set-head', 'origin', 'main']);
  });
  afterEach(() => {
    work.cleanup();
    bare.cleanup();
  });

  it('is unmerged while main lacks its commits, counting them', async () => {
    expect(await svc.remoteBranchMergeState('feat', 'origin')).toEqual({
      state: 'unmerged', into: 'origin/main', tip: rev('origin/feat'), unmerged: 2,
    });
  });

  it('is merged once a merge commit brings it into main', async () => {
    runGit(work.path, ['merge', '--no-ff', '--no-edit', 'feat']);
    runGit(work.path, ['push', 'origin', 'main']);
    expect(await svc.remoteBranchMergeState('feat', 'origin')).toEqual({ state: 'merged', into: 'origin/main', tip: rev('origin/feat') });
  });

  it('is equivalent when its commits were rebased onto main (git cherry)', async () => {
    commit(work.path, 'main moves', { 'm.txt': 'm\n' });
    runGit(work.path, ['cherry-pick', 'feat~1', 'feat']);
    runGit(work.path, ['push', 'origin', 'main']);
    expect((await svc.remoteBranchMergeState('feat', 'origin')).state).toBe('equivalent');

    // One more commit on the branch that main doesn't have.
    runGit(work.path, ['checkout', 'feat']);
    commit(work.path, 'd', { 'd.txt': 'd\n' });
    runGit(work.path, ['push', 'origin', 'feat']);
    expect(await svc.remoteBranchMergeState('feat', 'origin')).toMatchObject({ state: 'unmerged', unmerged: 1 });
  });

  it('falls back to main/master when the remote has no HEAD', async () => {
    runGit(work.path, ['remote', 'set-head', 'origin', '--delete']);
    expect(await svc.remoteBranchMergeState('feat', 'origin')).toMatchObject({ state: 'unmerged', into: 'origin/main' });
  });

  it('gives no answer for the default branch itself, an unfetched branch, or a remote with no default', async () => {
    expect(await svc.remoteBranchMergeState('main', 'origin')).toMatchObject({ state: 'unknown', reason: 'isDefault' });
    expect(await svc.remoteBranchMergeState('nope', 'origin')).toEqual({ state: 'unknown', reason: 'missing' });

    // A second remote of which only feat was fetched: no HEAD, no main.
    runGit(work.path, ['remote', 'add', 'fork', bare.path]);
    runGit(work.path, ['fetch', 'fork', 'feat:refs/remotes/fork/feat']);
    expect(await svc.remoteBranchMergeState('feat', 'fork')).toMatchObject({ state: 'unknown', reason: 'noDefault' });
  });

  it('deletes when the remote is still where the check saw it', async () => {
    runGit(work.path, ['merge', '--no-ff', '--no-edit', 'feat']);
    runGit(work.path, ['push', 'origin', 'main']);
    const state = await svc.remoteBranchMergeState('feat', 'origin');
    await svc.deleteRemoteBranch('feat', 'origin', { expect: state.tip });
    expect(remoteHeads()).not.toContain('refs/heads/feat');
  });

  it('refuses the delete (stale info) when someone pushed to it since the last fetch', async () => {
    const seen = rev('origin/feat');
    const other = createTempRepo();
    try {
      runGit(other.path, ['remote', 'add', 'origin', bare.path]);
      runGit(other.path, ['fetch', 'origin']);
      runGit(other.path, ['checkout', '-b', 'feat', 'origin/feat']);
      commit(other.path, 'pushed elsewhere', { 'e.txt': 'e\n' });
      runGit(other.path, ['push', 'origin', 'feat']);
    } finally {
      other.cleanup();
    }
    const err = await svc.deleteRemoteBranch('feat', 'origin', { expect: seen }).catch(e => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).stderr).toMatch(/stale info/);
    expect(remoteHeads()).toContain('refs/heads/feat');
  });

  it('rejects an expected commit that is not a hash', async () => {
    await expect(svc.deleteRemoteBranch('feat', 'origin', { expect: '--force' })).rejects.toThrow('Invalid commit');
    expect(remoteHeads()).toContain('refs/heads/feat');
  });
});
