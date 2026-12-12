import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, currentBranch, head, runGit } from './helpers';

// "Fast-Forward to <upstream>" on a local branch: where it is checked out
// decides how (only the ref / a merge here / a merge in its worktree).
describe('GitService integration — fastForwardPlan / fastForwardBranch', () => {
  let repo: TempRepo;
  let svc: GitService;
  let wtParent: string;
  let init: string;
  let upstreamTip: string;
  const rev = (ref: string) => runGit(repo.path, ['rev-parse', ref]).trim();
  const samePath = (a: string, b: string) => realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase();

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    wtParent = mkdtempSync(join(tmpdir(), 'ggp-ff-wt-'));
    // topic tracks origin/topic, which is one commit ahead of it; main (checked
    // out) has no upstream. No network: the remote-tracking ref is written directly.
    init = commit(repo.path, 'init', { 'a.txt': 'a\n' });
    runGit(repo.path, ['remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    runGit(repo.path, ['branch', 'topic']);
    upstreamTip = commit(repo.path, 'upstream work', { 'b.txt': 'b\n' });
    runGit(repo.path, ['update-ref', 'refs/remotes/origin/topic', upstreamTip]);
    runGit(repo.path, ['reset', '--hard', init]);
    runGit(repo.path, ['branch', '--set-upstream-to=origin/topic', 'topic']);
  });
  afterEach(() => {
    repo.cleanup();
    try { rmSync(wtParent, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('moves only the ref when the branch is checked out nowhere', async () => {
    writeFileSync(join(repo.path, 'a.txt'), 'local edit\n');
    const plan = await svc.fastForwardPlan('topic');
    expect(plan).toEqual({ ok: true, upstream: 'origin/topic', place: { kind: 'ref' } });
    if (!plan.ok) return;
    await svc.fastForwardBranch('topic', plan.upstream, plan.place);
    expect(rev('topic')).toBe(upstreamTip);
    expect(currentBranch(repo.path)).toBe('main');
    expect(head(repo.path)).toBe(init);
    expect(readFileSync(join(repo.path, 'a.txt'), 'utf8')).toBe('local edit\n');
  });

  it('merges here when it is the current branch, keeping local changes', async () => {
    runGit(repo.path, ['checkout', 'topic']);
    writeFileSync(join(repo.path, 'a.txt'), 'local edit\n');
    const plan = await svc.fastForwardPlan('topic');
    expect(plan).toEqual({ ok: true, upstream: 'origin/topic', place: { kind: 'here' } });
    if (!plan.ok) return;
    await svc.fastForwardBranch('topic', plan.upstream, plan.place);
    expect(head(repo.path)).toBe(upstreamTip);
    expect(existsSync(join(repo.path, 'b.txt'))).toBe(true);
    expect(readFileSync(join(repo.path, 'a.txt'), 'utf8')).toBe('local edit\n');
  });

  it('merges in the other worktree when the branch is checked out there', async () => {
    const wt = join(wtParent, 'wt');
    runGit(repo.path, ['worktree', 'add', wt, 'topic']);
    // git itself refuses to move it from here.
    expect(() => runGit(repo.path, ['fetch', '.', 'origin/topic:topic'])).toThrow();

    const plan = await svc.fastForwardPlan('topic');
    expect(plan.ok && plan.place.kind).toBe('worktree');
    if (!plan.ok || plan.place.kind !== 'worktree') return;
    expect(samePath(plan.place.path, wt)).toBe(true);
    expect(await svc.isDirty(plan.place.path)).toBe(false);
    writeFileSync(join(wt, 'a.txt'), 'edit in worktree\n');
    expect(await svc.isDirty(plan.place.path)).toBe(true);

    await svc.fastForwardBranch('topic', plan.upstream, plan.place);
    expect(rev('topic')).toBe(upstreamTip);
    expect(existsSync(join(wt, 'b.txt'))).toBe(true);
    expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('edit in worktree\n');
    // This worktree is untouched.
    expect(currentBranch(repo.path)).toBe('main');
    expect(existsSync(join(repo.path, 'b.txt'))).toBe(false);
  });

  it('refuses a diverged branch, one already up to date, and one without upstream', async () => {
    expect(await svc.fastForwardPlan('main')).toEqual({ ok: false, reason: 'noUpstream' });
    expect(await svc.fastForwardPlan('nope')).toEqual({ ok: false, reason: 'noBranch' });

    runGit(repo.path, ['checkout', 'topic']);
    commit(repo.path, 'own work', { 'c.txt': 'c\n' });
    expect(await svc.fastForwardPlan('topic')).toEqual({ ok: false, reason: 'diverged', upstream: 'origin/topic' });

    runGit(repo.path, ['reset', '--hard', upstreamTip]);
    expect(await svc.fastForwardPlan('topic')).toEqual({ ok: false, reason: 'upToDate', upstream: 'origin/topic' });
  });

  it('refuses when the worktree holding the branch is gone', async () => {
    const wt = join(wtParent, 'wt');
    runGit(repo.path, ['worktree', 'add', wt, 'topic']);
    rmSync(wt, { recursive: true, force: true });
    const plan = await svc.fastForwardPlan('topic');
    expect(plan).toMatchObject({ ok: false, reason: 'missingWorktree', upstream: 'origin/topic' });
  });
});
