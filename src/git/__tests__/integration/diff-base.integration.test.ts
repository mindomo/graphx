import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, runGit } from './helpers';

describe('GitService integration — resolveDiffBaseRef', () => {
  let repo: TempRepo;
  let svc: GitService;

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
  });
  afterEach(() => repo.cleanup());

  it('resolves a non-root commit to its first parent as a full SHA', async () => {
    const first = commit(repo.path, 'first', { 'a.txt': '1\n' });
    const second = commit(repo.path, 'second', { 'a.txt': '2\n' });

    const base = await svc.resolveDiffBaseRef(second);

    // A plain object name — no `~1` shorthand — that markdown-diff tools accept.
    expect(base).toBe(first);
    expect(base).toMatch(/^[0-9a-f]{40}$/);
  });

  it('resolves a root commit (no parent) to the empty tree object', async () => {
    const root = commit(repo.path, 'root', { 'a.txt': '1\n' });
    const emptyTree = runGit(repo.path, ['mktree'], '').trim();

    const base = await svc.resolveDiffBaseRef(root);

    expect(base).toBe(emptyTree);
  });

  it('commitShortStat counts files and lines against the first parent, or everything for a root commit', async () => {
    const root = commit(repo.path, 'root', { 'a.txt': '1\n2\n3\n' });
    const second = commit(repo.path, 'second', { 'a.txt': '1\nx\n3\n', 'b.txt': 'new\n' });

    expect(await svc.commitShortStat(root)).toEqual({ files: 1, additions: 3, deletions: 0 });
    expect(await svc.commitShortStat(second)).toEqual({ files: 2, additions: 2, deletions: 1 });
  });

  it('commitNumstat and diffNumstat count lines per file, keyed by path', async () => {
    const root = commit(repo.path, 'root', { 'a.txt': '1\n2\n3\n' });
    const second = commit(repo.path, 'second', { 'a.txt': '1\nx\n3\n', 'b.txt': 'new\n' });

    expect(await svc.commitNumstat(root)).toEqual({ 'a.txt': { additions: 3, deletions: 0 } });
    const expected = { 'a.txt': { additions: 1, deletions: 1 }, 'b.txt': { additions: 1, deletions: 0 } };
    expect(await svc.commitNumstat(second)).toEqual(expected);
    expect(await svc.diffNumstat(root, second)).toEqual(expected);
  });

  it('resolveCommits gives each ref’s commit (an annotated tag peeled), and throws for an unknown ref', async () => {
    const first = commit(repo.path, 'first', { 'a.txt': '1\n' });
    runGit(repo.path, ['branch', 'old']);
    runGit(repo.path, ['tag', '-a', 'v1', '-m', 'v1']);
    const second = commit(repo.path, 'second', { 'a.txt': '2\n' });

    expect(await svc.resolveCommits(['old', 'HEAD', 'v1'])).toEqual([first, second, first]);
    await expect(svc.resolveCommits(['old', 'nope'])).rejects.toThrow();
  });

  it('getEmptyTreeRef returns the repo hash algorithm empty tree object', async () => {
    commit(repo.path, 'root', { 'a.txt': '1\n' });
    const emptyTree = runGit(repo.path, ['mktree'], '').trim();

    expect(await svc.getEmptyTreeRef()).toBe(emptyTree);
  });
});
