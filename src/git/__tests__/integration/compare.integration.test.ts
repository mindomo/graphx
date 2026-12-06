import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, runGit } from './helpers';

/**
 * main:    A ── B ── M2          (M2 touches main.txt)
 *           \
 * feature:   F1 ── F2            (F1 adds feat.txt, F2 edits shared.txt)
 */
function forkedRepo(repoPath: string) {
  const a = commit(repoPath, 'A', { 'shared.txt': 'base\n', 'main.txt': 'm0\n' });
  runGit(repoPath, ['checkout', '-b', 'feature']);
  const f1 = commit(repoPath, 'F1', { 'feat.txt': 'new\n' });
  const f2 = commit(repoPath, 'F2', { 'shared.txt': 'feature edit\n' });
  runGit(repoPath, ['checkout', 'main']);
  const b = commit(repoPath, 'B', { 'main.txt': 'm1\n' });
  const m2 = commit(repoPath, 'M2', { 'main.txt': 'm2\n' });
  return { a, b, f1, f2, m2 };
}

describe('GitService integration — branch compare', () => {
  let repo: TempRepo;
  let svc: GitService;

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
  });
  afterEach(() => repo.cleanup());

  it('mergeBase finds the fork point and returns null for unrelated histories', async () => {
    const { a } = forkedRepo(repo.path);
    expect(await svc.mergeBase('main', 'feature')).toBe(a);

    runGit(repo.path, ['checkout', '--orphan', 'island']);
    runGit(repo.path, ['rm', '-rf', '.']);
    commit(repo.path, 'island root', { 'x.txt': 'x\n' });
    expect(await svc.mergeBase('main', 'island')).toBeNull();
  });

  it('aheadBehind counts commits on each side', async () => {
    forkedRepo(repo.path);
    expect(await svc.aheadBehind('main', 'feature')).toEqual({ ahead: 2, behind: 2 });
    expect(await svc.aheadBehind('feature', 'feature')).toEqual({ ahead: 0, behind: 0 });
  });

  it('logRange lists base..compare newest first', async () => {
    const { f1, f2, b, m2 } = forkedRepo(repo.path);
    expect((await svc.logRange('main', 'feature')).map(c => c.hash)).toEqual([f2, f1]);
    expect((await svc.logRange('feature', 'main')).map(c => c.hash)).toEqual([m2, b]);
    expect(await svc.logRange('feature', 'feature')).toEqual([]);
  });

  it('three-dot shows only what the branch added since the split', async () => {
    const { a } = forkedRepo(repo.path);
    const r = await svc.compareRefs('main', 'feature', 'three-dot');
    expect(r.leftRef).toBe(a);
    expect(r.rightRef).toBe('feature');
    expect(r.mergeBase).toBe(a);
    expect(r.files.map(f => `${f.status} ${f.path}`).sort()).toEqual(['A feat.txt', 'M shared.txt']);
    expect(r.ahead).toBe(2);
    expect(r.behind).toBe(2);
    expect(r.aheadCommits.map(c => c.subject)).toEqual(['F2', 'F1']);
    expect(r.behindCommits.map(c => c.subject)).toEqual(['M2', 'B']);
  });

  it('two-dot diffs the two tips, so main-only changes show too', async () => {
    forkedRepo(repo.path);
    const r = await svc.compareRefs('main', 'feature', 'two-dot');
    expect(r.leftRef).toBe('main');
    expect(r.files.map(f => `${f.status} ${f.path}`).sort()).toEqual(['A feat.txt', 'M main.txt', 'M shared.txt']);
  });

  it('three-dot on unrelated histories fails with a clear message', async () => {
    forkedRepo(repo.path);
    runGit(repo.path, ['checkout', '--orphan', 'island']);
    runGit(repo.path, ['rm', '-rf', '.']);
    commit(repo.path, 'island root', { 'x.txt': 'x\n' });
    await expect(svc.compareRefs('main', 'island', 'three-dot')).rejects.toThrow(/no common ancestor/);
    // The tip diff still works.
    const r = await svc.compareRefs('main', 'island', 'two-dot');
    expect(r.files.length).toBeGreaterThan(0);
  });

  it('rejects refs that look like options', async () => {
    await expect(svc.compareRefs('--output=x', 'main', 'two-dot')).rejects.toThrow();
  });
});
