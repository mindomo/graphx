import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitService } from '../../git-service';
import { createTempRepo, runGit, commit, type TempRepo } from './helpers';

describe('tags as walk start points', () => {
  let repo: TempRepo;
  let svc: GitService;
  let reachableTagged: string;
  let orphanTagged: string;

  beforeEach(() => {
    repo = createTempRepo();
    runGit(repo.path, ['config', 'tag.gpgsign', 'false']);
    commit(repo.path, 'root');
    reachableTagged = commit(repo.path, 'on main');
    runGit(repo.path, ['tag', 'v1']);
    runGit(repo.path, ['tag', '-a', 'v1-annotated', '-m', 'annotated']);
    // A tag on a branch that is then deleted: only the tag reaches it.
    runGit(repo.path, ['checkout', '-q', '-b', 'gone']);
    orphanTagged = commit(repo.path, 'only tagged');
    runGit(repo.path, ['tag', '-a', 'orphan', '-m', 'kept by the tag']);
    runGit(repo.path, ['checkout', '-q', 'main']);
    runGit(repo.path, ['branch', '-D', 'gone']);
    svc = new GitService(repo.path);
  });
  afterEach(() => { svc.dispose(); repo.cleanup(); });

  it('unreachableTagRefs lists only the tags no branch or HEAD reaches', async () => {
    expect(await svc.unreachableTagRefs()).toEqual(['refs/tags/orphan']);
    runGit(repo.path, ['tag', '-d', 'orphan']);
    expect(await svc.unreachableTagRefs()).toEqual([]);
  });

  it('walks every tag by default, only the given tags with tagRefs, and keeps tag decorations', async () => {
    const hashes = (cs: Array<{ hash: string }>) => cs.map(c => c.hash);
    expect(hashes(await svc.log())).toContain(orphanTagged);

    const without = await svc.log({ tagRefs: [] });
    expect(hashes(without)).not.toContain(orphanTagged);
    const tagged = without.find(c => c.hash === reachableTagged)!;
    expect(tagged.refs.filter(r => r.type === 'tag').map(r => r.name).sort()).toEqual(['v1', 'v1-annotated']);

    expect(hashes(await svc.log({ tagRefs: await svc.unreachableTagRefs() }))).toContain(orphanTagged);
  });
});
