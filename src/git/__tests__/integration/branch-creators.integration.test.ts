import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, runGit } from './helpers';

// The picture on a branch row: who the branch is attributed to. git records no
// branch creator, so it is the author of the branch's oldest own commit (first
// parents, down to the default branch), else its tip's author.
describe('GitService integration — branchCreators', () => {
  let repo: TempRepo;
  let svc: GitService;

  // --author: the test env pins GIT_AUTHOR_NAME/EMAIL, which beat user.name/email.
  const commitAs = (name: string, message: string) => {
    runGit(repo.path, ['commit', '--allow-empty', `--author=${name} <${name.toLowerCase()}@example.com>`, '-m', message]);
  };

  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    commit(repo.path, 'base', { 'a.txt': 'a\n' });
    commitAs('Ann', 'main 1');
  });
  afterEach(() => repo.cleanup());

  it('the first own commit\'s author, else the tip\'s', async () => {
    runGit(repo.path, ['checkout', '-q', '-b', 'feature']);
    commitAs('Bob', 'feature 1');
    commitAs('Cyd', 'feature 2');
    runGit(repo.path, ['checkout', '-q', 'main']);
    runGit(repo.path, ['branch', 'fresh']);

    const creators = await svc.branchCreators();
    expect(creators['refs/heads/feature']).toMatchObject({ name: 'Bob', email: 'bob@example.com', source: 'first' });
    expect(creators['refs/heads/fresh']).toMatchObject({ name: 'Ann', source: 'tip' });
    expect(creators['refs/heads/main']).toMatchObject({ name: 'Ann', source: 'tip' });
  });

  it('follows first parents through the default branch merged in', async () => {
    runGit(repo.path, ['checkout', '-q', '-b', 'feature']);
    commitAs('Bob', 'feature 1');
    runGit(repo.path, ['checkout', '-q', 'main']);
    commitAs('Ann', 'main 2');
    runGit(repo.path, ['checkout', '-q', 'feature']);
    runGit(repo.path, ['merge', '--no-ff', '--no-edit', 'main']);
    commitAs('Cyd', 'feature 2');

    expect((await svc.branchCreators())['refs/heads/feature']).toMatchObject({ name: 'Bob', source: 'first' });
  });

  it('a branch merged into the default one has no own commits: its tip author', async () => {
    runGit(repo.path, ['checkout', '-q', '-b', 'done']);
    commitAs('Bob', 'done 1');
    commitAs('Cyd', 'done 2');
    runGit(repo.path, ['checkout', '-q', 'main']);
    runGit(repo.path, ['merge', '--no-ff', '--no-edit', 'done']);

    expect((await svc.branchCreators())['refs/heads/done']).toMatchObject({ name: 'Cyd', source: 'tip' });
  });

  it('takes the remote\'s default branch (origin/HEAD) as the base, and covers remote branches', async () => {
    // `develop` is the default here: main's own commits then count as main's.
    runGit(repo.path, ['checkout', '-q', '-b', 'develop']);
    commitAs('Dee', 'develop 1');
    runGit(repo.path, ['checkout', '-q', '-b', 'topic']);
    commitAs('Eve', 'topic 1');
    runGit(repo.path, ['update-ref', 'refs/remotes/origin/develop', 'develop']);
    runGit(repo.path, ['update-ref', 'refs/remotes/origin/topic', 'topic']);
    runGit(repo.path, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop']);

    const creators = await svc.branchCreators();
    expect(creators['refs/heads/topic']).toMatchObject({ name: 'Eve', source: 'first' });
    expect(creators['refs/remotes/origin/topic']).toMatchObject({ name: 'Eve', source: 'first' });
    expect(creators['refs/heads/develop']).toMatchObject({ name: 'Dee', source: 'tip' });
    expect(creators['refs/remotes/origin/HEAD']).toBeUndefined();
  });

  it('without a default branch, every branch gets its tip author', async () => {
    runGit(repo.path, ['branch', '-m', 'main', 'work']);
    runGit(repo.path, ['checkout', '-q', '-b', 'other']);
    commitAs('Bob', 'other 1');
    const creators = await svc.branchCreators();
    expect(creators['refs/heads/other']).toMatchObject({ name: 'Bob', source: 'tip' });
    expect(creators['refs/heads/work']).toMatchObject({ name: 'Ann', source: 'tip' });
  });
});
