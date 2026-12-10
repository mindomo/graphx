import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, head, runGit, writeFile } from './helpers';

// Bringing fetched commits into the checked-out branch (the sidebar graph's ↓ chip,
// the upstream label, the incoming bar, an incoming commit's menu). `up` stands in for
// the upstream: integrate works on any already-fetched ref, offline.
describe('GitService integration — integrate', () => {
  let repo: TempRepo;
  let svc: GitService;
  let base: string;

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    base = commit(repo.path, 'base', { 'shared.txt': 'one\n', 'mine.txt': 'mine\n' });
    runGit(repo.path, ['branch', 'up']);
    runGit(repo.path, ['checkout', 'up']);
    commit(repo.path, 'incoming 1', { 'shared.txt': 'one\ntwo\n' });
    commit(repo.path, 'incoming 2', { 'other.txt': 'x\n' });
    runGit(repo.path, ['checkout', 'main']);
  });
  afterEach(() => repo.cleanup());

  const upTip = () => runGit(repo.path, ['rev-parse', 'up']).trim();
  const parents = (ref = 'HEAD') => runGit(repo.path, ['log', '-1', '--format=%P', ref]).trim().split(/\s+/).filter(Boolean);

  it('ff moves the branch up and keeps uncommitted changes', async () => {
    writeFile(repo.path, 'mine.txt', 'edited, not committed\n');
    await svc.integrate('up', 'ff');
    expect(head(repo.path)).toBe(upTip());
    expect(readFileSync(join(repo.path, 'mine.txt'), 'utf8')).toBe('edited, not committed\n');
    expect(runGit(repo.path, ['stash', 'list']).trim()).toBe('');
  });

  it('ff refuses a branch that has diverged, and changes nothing', async () => {
    const own = commit(repo.path, 'mine', { 'mine.txt': 'committed\n' });
    await expect(svc.integrate('up', 'ff')).rejects.toThrow();
    expect(head(repo.path)).toBe(own);
  });

  it('merge joins a diverged branch with a merge commit, without an editor', async () => {
    const own = commit(repo.path, 'mine', { 'mine.txt': 'committed\n' });
    await svc.integrate('up', 'merge');
    expect(parents()).toEqual([own, upTip()]);
  });

  it('merge up to an incoming commit brings in only that far', async () => {
    const first = runGit(repo.path, ['rev-parse', 'up~1']).trim();
    await svc.integrate(first, 'merge');
    expect(head(repo.path)).toBe(first);
  });

  it('rebase replays the branch\'s own commits on top, keeping uncommitted changes', async () => {
    commit(repo.path, 'mine', { 'mine.txt': 'committed\n' });
    writeFile(repo.path, 'scratch.txt', 'untracked stays\n');
    writeFile(repo.path, 'mine.txt', 'committed\nand edited\n');
    await svc.integrate('up', 'rebase');
    expect(parents()).toEqual([upTip()]);
    expect(runGit(repo.path, ['log', '-1', '--format=%s']).trim()).toBe('mine');
    expect(readFileSync(join(repo.path, 'mine.txt'), 'utf8')).toBe('committed\nand edited\n');
    void base;
  });

  it('rejects a target that could be read as an option', async () => {
    await expect(svc.integrate('--abort', 'merge')).rejects.toThrow();
  });
});
