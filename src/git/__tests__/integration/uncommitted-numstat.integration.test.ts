import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { GitService } from '../../git-service';
import { countAddedLines } from '../../service/diff';
import { TempRepo, commit, createTempRepo, runGit, writeFile } from './helpers';

// The sidebar's Working Changes list: lines added/removed per file, staged and not.
describe('GitService integration — uncommittedNumstat', () => {
  let repo: TempRepo;
  let svc: GitService;

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    commit(repo.path, 'base', { 'a.txt': 'one\ntwo\nthree\n', 'gone.txt': 'x\ny\n' });
  });
  afterEach(() => repo.cleanup());

  it('counts the index against HEAD and the working tree against the index, untracked files from disk', async () => {
    writeFile(repo.path, 'a.txt', 'one\nTWO\nthree\nfour\n');
    runGit(repo.path, ['add', 'a.txt']);
    writeFile(repo.path, 'a.txt', 'one\nTWO\nthree\nfour\nfive\n');
    runGit(repo.path, ['rm', '-q', 'gone.txt']);
    writeFile(repo.path, 'dir/new.txt', 'l1\nl2\nno newline');
    writeFileSync(join(repo.path, 'blob.bin'), Buffer.from([1, 0, 2, 10]));

    const stats = await svc.uncommittedNumstat(['dir/new.txt', 'blob.bin', 'missing.txt']);
    expect(stats.staged).toEqual({ 'a.txt': { additions: 2, deletions: 1 }, 'gone.txt': { additions: 0, deletions: 2 } });
    expect(stats.unstaged).toEqual({
      'a.txt': { additions: 1, deletions: 0 },
      'dir/new.txt': { additions: 3, deletions: 0 },
      'blob.bin': null,
    });
  });

  it('refuses paths outside the repository', async () => {
    const stats = await svc.uncommittedNumstat(['../outside.txt', '--help']);
    expect(stats.unstaged).toEqual({});
  });
});

describe('countAddedLines', () => {
  it('counts like git: a last line without a newline counts, NUL means binary', () => {
    const b = (s: string) => new TextEncoder().encode(s);
    expect(countAddedLines(b(''))).toEqual({ additions: 0, deletions: 0 });
    expect(countAddedLines(b('a\n'))).toEqual({ additions: 1, deletions: 0 });
    expect(countAddedLines(b('a\nb'))).toEqual({ additions: 2, deletions: 0 });
    expect(countAddedLines(b('a\r\nb\r\n'))).toEqual({ additions: 2, deletions: 0 });
    expect(countAddedLines(new Uint8Array([97, 0, 10]))).toBeNull();
  });
});
