import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { GitService } from '../../git-service';
import { parseBranches, parseTags } from '../../git-parser';
import { readHeadFromFiles } from '../../ref-files';
import { resolveGitDirs } from '../../../services/file-watcher-helpers';
import { createTempRepo, runGit, commit, type TempRepo } from './helpers';

/** What branches() and tags() returned before they shared one for-each-ref. */
function oldBranchesAndTags(repo: string) {
  const branches = parseBranches(runGit(repo, ['for-each-ref',
    '--format=%(HEAD)%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(refname)',
    'refs/heads', 'refs/remotes']), ['origin']);
  const tags = parseTags(runGit(repo, ['tag', '-l', '--sort=-creatordate',
    '--format=%(refname:short)%00%(if)%(*objectname:short)%(then)%(*objectname:short)%(else)%(objectname:short)%(end)%00%(objecttype)%00%(contents:subject)%00%(contents:body)%01%02%03']));
  return { branches, tags };
}

describe('refsSnapshot (one for-each-ref for branches and tags)', () => {
  let origin: TempRepo;
  let repo: TempRepo;
  let cloneDir: string;

  beforeEach(() => {
    origin = createTempRepo();
    commit(origin.path, 'one', { 'a.txt': '1' });
    runGit(origin.path, ['branch', 'feature']);
    cloneDir = mkdtempSync(join(tmpdir(), 'ggp-refs-'));
    runGit(cloneDir, ['clone', '-q', origin.path, 'c']);
    repo = { path: join(cloneDir, 'c'), cleanup: () => rmSync(cloneDir, { recursive: true, force: true }) };
    runGit(repo.path, ['config', 'user.name', 'T']);
    runGit(repo.path, ['config', 'user.email', 't@x']);
    runGit(repo.path, ['config', 'tag.gpgsign', 'false']);
    runGit(repo.path, ['config', 'commit.gpgsign', 'false']);
  });
  afterEach(() => { repo.cleanup(); origin.cleanup(); });

  it('matches the separate branch and tag listings', async () => {
    commit(repo.path, 'two', { 'b.txt': '2' });
    commit(repo.path, 'three', { 'c.txt': '3' });
    runGit(repo.path, ['branch', 'topic/deep/name']);
    runGit(repo.path, ['branch', '--set-upstream-to=origin/feature', 'topic/deep/name']);
    // Same name as a branch: both get a disambiguating short name.
    runGit(repo.path, ['tag', 'feature']);
    runGit(repo.path, ['tag', '-a', 'v1', '-m', 'Release 1\n\nNotes line\nmore', 'HEAD~1']);
    runGit(repo.path, ['tag', 'release/v2', 'HEAD~2']);
    runGit(repo.path, ['tag', 'light']);
    runGit(repo.path, ['tag', '-a', 'v3', '-m', 'one-liner']);
    // Names git shortens with a prefix: a branch and a tag both named `same`,
    // a branch named `stash` while a stash exists, a local branch shadowing
    // a remote-tracking one.
    runGit(repo.path, ['branch', 'same']);
    runGit(repo.path, ['tag', 'same', 'HEAD~1']);
    runGit(repo.path, ['branch', 'stash']);
    runGit(repo.path, ['branch', 'origin/feature']);
    commit(repo.path, 'dirty', { 'c.txt': 'changed' });
    runGit(repo.path, ['reset', '-q', '--soft', 'HEAD~1']);
    runGit(repo.path, ['stash', 'push', '-q', '-m', 'wip']);

    const svc = new GitService(repo.path);
    const snap = await svc.refsSnapshot();
    expect(snap).toEqual(oldBranchesAndTags(repo.path));
    expect(snap.tags.find(t => t.name === 'v1')?.message).toBe('Release 1\n\nNotes line\nmore');
    expect(snap.branches.find(b => b.name === 'topic/deep/name')).toMatchObject({ upstream: 'remotes/origin/feature', ahead: 2 }); // git's %(upstream:short): the local origin/feature makes it ambiguous
    expect(snap.branches.some(b => b.remote === 'origin' && b.name === 'remotes/origin/feature')).toBe(true); // git's short name, next to the local origin/feature
    svc.dispose();
  });

  it('asks git once when branches() and tags() are called together', async () => {
    const svc = new GitService(repo.path);
    await Promise.all([svc.branches(), svc.tags(), svc.branches()]);
    const forEachRef = svc.getActivityLog().filter(a => a.command.startsWith('git for-each-ref'));
    expect(forEachRef).toHaveLength(1);
    svc.dispose();
  });
});

describe('head() from the ref files', () => {
  let repo: TempRepo;
  beforeEach(() => { repo = createTempRepo(); });
  afterEach(() => repo.cleanup());

  const fromFiles = (path: string) => {
    const { gitDir, commonDir } = resolveGitDirs(path);
    return readHeadFromFiles(gitDir, commonDir);
  };

  it('unborn, on a branch, packed, detached: same as rev-parse, without starting git', async () => {
    expect(await fromFiles(repo.path)).toEqual({ detached: false, hash: '' });
    const c1 = commit(repo.path, 'one');
    expect(await fromFiles(repo.path)).toEqual({ detached: false, hash: c1 });
    runGit(repo.path, ['pack-refs', '--all']);
    expect(await fromFiles(repo.path)).toEqual({ detached: false, hash: c1 });
    const c2 = commit(repo.path, 'two');
    runGit(repo.path, ['checkout', '-q', '--detach', c1]);
    expect(await fromFiles(repo.path)).toEqual({ detached: true, hash: c1 });

    const svc = new GitService(repo.path);
    expect(await svc.head()).toEqual({ detached: true, hash: c1 });
    runGit(repo.path, ['checkout', '-q', 'main']);
    expect(await svc.head()).toEqual({ detached: false, hash: c2 });
    expect(svc.getActivityLog().some(a => a.command.startsWith('git rev-parse'))).toBe(false);
    svc.dispose();
  });

  it('in a linked worktree: its own HEAD, the shared branches', async () => {
    const c1 = commit(repo.path, 'one');
    const wtDir = mkdtempSync(join(tmpdir(), 'ggp-wt-'));
    const wt = join(wtDir, 'wt');
    try {
      runGit(repo.path, ['worktree', 'add', '-q', '-b', 'side', wt]);
      const c2 = commit(wt, 'on side');
      expect(await fromFiles(wt)).toEqual({ detached: false, hash: c2 });
      expect(await fromFiles(repo.path)).toEqual({ detached: false, hash: c1 });
    } finally {
      rmSync(wtDir, { recursive: true, force: true });
    }
  });
});
