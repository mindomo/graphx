import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, runGit, writeFile } from './helpers';

// The graph's author filter (an avatar's Alt+click): `logPage` with `authors`
// lists only their commits, matched by email on the .mailmap'd identity.
describe('GitService integration — author filter', () => {
  let repo: TempRepo;
  let svc: GitService;

  const commitAs = (name: string, email: string, message: string) => {
    // --author: the test env pins GIT_AUTHOR_NAME/EMAIL, which beat user.name/email.
    runGit(repo.path, ['commit', '--allow-empty', `--author=${name} <${email}>`, '-m', message]);
  };
  const subjects = (commits: Array<{ subject: string }>) => commits.map(c => c.subject);

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    commit(repo.path, 'base', { 'a.txt': 'a\n' });
    commitAs('Jane', 'Jane@Example.com', 'jane 1');
    commitAs('Bob', 'bob@example.com', 'bob 1');
    commitAs('Jane', 'jane@example.com', 'jane 2');
    commitAs('Jo', 'ane@example.com', 'jo 1');
    commitAs('Plus', 'j+x@example.com', 'plus 1');
  });
  afterEach(() => repo.cleanup());

  it('lists only that author, ignoring case and matching the whole address', async () => {
    const page = await svc.logPage({ limit: 50, authors: ['jane@example.com'] });
    expect(subjects(page.commits)).toEqual(['jane 2', 'jane 1']);
    expect(page.hasMore).toBe(false);
  });

  it('takes the address literally (no regex)', async () => {
    const page = await svc.logPage({ limit: 50, authors: ['j+x@example.com'] });
    expect(subjects(page.commits)).toEqual(['plus 1']);
  });

  it('counts every address .mailmap maps to that person', async () => {
    commitAs('Jane Old', 'jane.old@example.com', 'jane old');
    writeFile(repo.path, '.mailmap', 'Jane <jane@example.com> <jane.old@example.com>\n');
    const page = await svc.logPage({ limit: 50, authors: ['jane@example.com'] });
    expect(subjects(page.commits)).toEqual(['jane old', 'jane 2', 'jane 1']);
  });

  it('adds no Working Changes row and no stash rows', async () => {
    writeFile(repo.path, 'a.txt', 'stashed\n');
    runGit(repo.path, ['stash']);
    writeFile(repo.path, 'a.txt', 'dirty\n');
    const page = await svc.logPage({ limit: 50, authors: ['author@example.com'], includeReflog: true });
    expect(subjects(page.commits)).toEqual(['base']);
    expect(page.commits.some(c => c.hash === 'UNCOMMITTED' || c.refs.some(r => r.type === 'stash'))).toBe(false);
  });

  it('pages through the author\'s commits with the cursor', async () => {
    const first = await svc.logPage({ limit: 1, authors: ['jane@example.com'] });
    expect(subjects(first.commits)).toEqual(['jane 2']);
    expect(first.hasMore).toBe(true);
    const next = await first.cursor!.take(5);
    expect(subjects(next.commits)).toEqual(['jane 1']);
    expect(next.hasMore).toBe(false);
  });
});
