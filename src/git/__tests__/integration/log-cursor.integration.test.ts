import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GitService } from '../../git-service';
import { LogCursor } from '../../log-cursor';
import { createTempRepo, runGit, commit, writeFile, type TempRepo } from './helpers';

const hashes = (cs: Array<{ hash: string }>) => cs.map(c => c.hash);

describe('logPage / LogCursor (Load more reads on from the paused walk)', () => {
  let repo: TempRepo;
  let svc: GitService;

  beforeAll(() => {
    repo = createTempRepo();
    commit(repo.path, 'c0', { 'f.txt': '0' });
    for (let i = 1; i < 30; i++) commit(repo.path, `c${i}`);
    runGit(repo.path, ['checkout', '-q', '-b', 'side', 'HEAD~20']);
    for (let i = 0; i < 5; i++) commit(repo.path, `side${i}`);
    // A stash based deep in history: its row joins a later page.
    runGit(repo.path, ['checkout', '-q', 'main~25']);
    writeFile(repo.path, 'f.txt', 'stashed');
    runGit(repo.path, ['stash', 'push', '-q', '-m', 'deep stash']);
    runGit(repo.path, ['checkout', '-q', 'main']);
    svc = new GitService(repo.path);
  });
  afterAll(() => { svc.dispose(); repo.cleanup(); });

  it('pages join into exactly the full walk, stash row included', async () => {
    const full = await svc.log({ sortOrder: 'topological' });
    const first = await svc.logPage({ limit: 10, sortOrder: 'topological' });
    expect(first.hasMore).toBe(true);
    expect(first.cursor).toBeInstanceOf(LogCursor);
    const all = [...first.commits];
    let more = first.hasMore;
    while (more) {
      const page = await first.cursor!.take(7);
      all.push(...page.commits);
      more = page.hasMore;
    }
    expect(hashes(all)).toEqual(hashes(full));
    expect(all.filter(c => c.refs.some(r => r.type === 'stash'))).toHaveLength(1);
    expect(first.cursor!.alive).toBe(false); // closed at the end of the walk
  });

  it('hasMore is exact, and no cursor is kept when the first page is everything', async () => {
    const total = (await svc.log({ sortOrder: 'topological' })).filter(c => c.hash !== 'UNCOMMITTED' && !c.refs.some(r => r.type === 'stash')).length;
    const exact = await svc.logPage({ limit: total, sortOrder: 'topological' });
    expect(exact.hasMore).toBe(false);
    expect(exact.cursor).toBeNull();
    const short = await svc.logPage({ limit: total - 1, sortOrder: 'topological' });
    expect(short.hasMore).toBe(true);
    const rest = await short.cursor!.take(5);
    expect(rest.commits.filter(c => !c.refs.some(r => r.type === 'stash'))).toHaveLength(1);
    expect(rest.hasMore).toBe(false);
  });

  it('closes itself when unused, which stops git', async () => {
    const args = ['log', '--format=%x01%x02%x03%H', '--topo-order', '--all', '--'];
    const cursor = new LogCursor((svc as unknown as { runner: { records(a: string[], s: string, o: object): AsyncIterable<Buffer> } }).runner.records(args, '\x01\x02\x03', { timeoutMs: 0 }), () => [], 50);
    const page = await cursor.take(3);
    expect(page.hasMore).toBe(true);
    await new Promise(r => setTimeout(r, 120));
    expect(cursor.alive).toBe(false);
    await expect(cursor.take(1)).rejects.toThrow(/closed/);
  });

  it('with reflog commits shown it pages by walking again (no cursor)', async () => {
    const page = await svc.logPage({ limit: 5, sortOrder: 'topological', includeReflog: true });
    expect(page.cursor).toBeNull();
    expect(page.hasMore).toBe(true);
    expect(page.commits.filter(c => c.hash !== 'UNCOMMITTED' && !c.refs.some(r => r.type === 'stash'))).toHaveLength(5);
  });
});
