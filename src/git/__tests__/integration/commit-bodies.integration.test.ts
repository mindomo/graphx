import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GitService } from '../../git-service';
import { createTempRepo, commit, type TempRepo } from './helpers';

describe('GitService.commitBodies (bodies the graph payloads leave out)', () => {
  let repo: TempRepo;
  let svc: GitService;
  let withBody: string;
  let without: string;

  beforeAll(() => {
    repo = createTempRepo();
    without = commit(repo.path, 'only a subject', { 'a.txt': 'a' });
    withBody = commit(repo.path, 'subject line\n\nFirst paragraph.\n\nSecond, with ünicode.\n', { 'a.txt': 'b' });
    svc = new GitService(repo.path);
  });
  afterAll(() => { svc.dispose(); repo.cleanup(); });

  it('gives each commit the body the walk would have (%b, trimmed)', async () => {
    const bodies = await svc.commitBodies([withBody, without]);
    expect(bodies).toEqual({ [withBody]: 'First paragraph.\n\nSecond, with ünicode.', [without]: '' });
    const fromLog = await svc.log({ sortOrder: 'topological' });
    expect(fromLog.find(c => c.hash === withBody)!.body).toBe(bodies[withBody]);
  });

  it('leaves out a hash git does not know, and still answers the rest', async () => {
    const bodies = await svc.commitBodies([withBody, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', 'not a hash']);
    expect(Object.keys(bodies)).toEqual([withBody]);
  });
});
