import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'child_process';
import { writeFileSync } from 'fs';
import { CatFileReader, CatFileUnavailableError } from '../../cat-file-batch';
import { GitService } from '../../git-service';
import { TempRepo, commit, createTempRepo, runGit, writeFile } from './helpers';

function reader(repoPath: string, mode: 'batch' | 'batch-check', over: { idleMs?: number; timeoutMs?: number; spawn?: () => ReturnType<typeof spawn> } = {}) {
  let spawns = 0;
  const r = new CatFileReader({
    mode,
    idleMs: over.idleMs ?? 60_000,
    timeoutMs: () => over.timeoutMs ?? 10_000,
    spawn: () => {
      spawns++;
      return (over.spawn ?? (() => spawn('git', ['cat-file', `--${mode}`], { cwd: repoPath })))() as never;
    },
  });
  return { r, spawns: () => spawns };
}

describe('CatFileReader', () => {
  let repo: TempRepo;
  const open: CatFileReader[] = [];
  beforeEach(() => { repo = createTempRepo(); });
  afterEach(() => {
    while (open.length) open.pop()?.close();
    repo.cleanup();
  });
  const track = <T extends { r: CatFileReader }>(x: T) => { open.push(x.r); return x; };

  it('answers many requests, in order, from one process', async () => {
    const sha = commit(repo.path, 'c', { 'a.txt': 'alpha\n', 'b.txt': 'beta\n' });
    const { r, spawns } = track(reader(repo.path, 'batch'));

    const [a, missing, b, c] = await Promise.all([
      r.request(`${sha}:a.txt`),
      r.request(`${sha}:nope.txt`),
      r.request(`${sha}:b.txt`),
      r.request('HEAD:a.txt'),
    ]);

    expect(a?.type).toBe('blob');
    expect(a?.data?.toString()).toBe('alpha\n');
    expect(missing).toBeNull();
    expect(b?.data?.toString()).toBe('beta\n');
    expect(c?.oid).toBe(a?.oid);
    expect(spawns()).toBe(1);
  });

  it('reads binary contents byte-exact, including ones that end in a newline or contain NUL', async () => {
    const bytes = Buffer.from([0, 1, 2, 10, 13, 10, 255, 0, 10]);
    writeFileSync(`${repo.path}/bin.dat`, bytes);
    runGit(repo.path, ['add', '-A']);
    runGit(repo.path, ['commit', '-m', 'bin']);
    const { r } = track(reader(repo.path, 'batch'));

    const obj = await r.request('HEAD:bin.dat');
    expect(obj?.data && Buffer.compare(obj.data, bytes)).toBe(0);
    expect(obj?.size).toBe(bytes.length);
  });

  it('skips the contents of an object above maxBytes and stays in step', async () => {
    commit(repo.path, 'c', { 'big.txt': 'x'.repeat(100_000), 'small.txt': 'ok\n' });
    const { r } = track(reader(repo.path, 'batch'));

    const [big, small] = await Promise.all([r.request('HEAD:big.txt', 1000), r.request('HEAD:small.txt', 1000)]);
    expect(big?.size).toBe(100_000);
    expect(big?.data).toBeUndefined();
    expect(small?.data?.toString()).toBe('ok\n');
  });

  it('batch-check gives oid/type/size only', async () => {
    const sha = commit(repo.path, 'c', { 'a.txt': 'alpha\n' });
    const { r } = track(reader(repo.path, 'batch-check'));

    expect(await r.request('HEAD^{commit}')).toEqual({ oid: sha, type: 'commit', size: expect.any(Number) });
    expect(await r.request('HEAD:a.txt')).toMatchObject({ type: 'blob', size: 6 });
    expect(await r.request('HEAD~5')).toBeNull();
  });

  it('sees refs that move while it is running', async () => {
    const first = commit(repo.path, 'first', { 'a.txt': '1\n' });
    const { r } = track(reader(repo.path, 'batch-check'));
    expect((await r.request('main^{commit}'))?.oid).toBe(first);

    const second = commit(repo.path, 'second', { 'a.txt': '2\n' });
    expect((await r.request('main^{commit}'))?.oid).toBe(second);

    runGit(repo.path, ['pack-refs', '--all']);
    runGit(repo.path, ['update-ref', 'refs/heads/main', first]);
    expect((await r.request('main^{commit}'))?.oid).toBe(first);
    runGit(repo.path, ['branch', 'later', second]);
    expect((await r.request('later^{commit}'))?.oid).toBe(second);
  });

  it('refuses names it cannot send, without starting git', async () => {
    const { r, spawns } = track(reader(repo.path, 'batch-check'));
    await expect(r.request('HEAD:a\nb')).rejects.toBeInstanceOf(CatFileUnavailableError);
    await expect(r.request('HEAD:a\r')).rejects.toBeInstanceOf(CatFileUnavailableError);
    expect(CatFileReader.canSend('')).toBe(false);
    expect(spawns()).toBe(0);
  });

  it('closes when idle and starts again on the next request', async () => {
    commit(repo.path, 'c', { 'a.txt': '1\n' });
    const { r, spawns } = track(reader(repo.path, 'batch-check', { idleMs: 20 }));
    await r.request('HEAD');
    await vi.waitFor(() => expect((r as unknown as { proc: unknown }).proc).toBeNull());
    expect(await r.request('HEAD')).not.toBeNull();
    expect(spawns()).toBe(2);
  });

  it('rejects as unavailable when git cannot start, and gives up after repeated failures', async () => {
    const { r, spawns } = track(reader(repo.path, 'batch-check', {
      spawn: () => spawn('git-binary-that-does-not-exist', ['cat-file', '--batch-check'], { cwd: repo.path }),
    }));
    for (let i = 0; i < 3; i++) await expect(r.request('HEAD')).rejects.toBeInstanceOf(CatFileUnavailableError);
    expect(r.disabled).toBe(true);
    await expect(r.request('HEAD')).rejects.toBeInstanceOf(CatFileUnavailableError);
    expect(spawns()).toBe(3);
  });

  it('rejects every waiting request when the process dies, then recovers', async () => {
    commit(repo.path, 'c', { 'a.txt': '1\n' });
    const { r } = track(reader(repo.path, 'batch'));
    await r.request('HEAD');
    const proc = (r as unknown as { proc: { kill(): void } }).proc;
    const waiting = r.request('HEAD:a.txt');
    proc.kill();
    // Either answered before the kill landed, or rejected as unavailable.
    await waiting.catch(err => expect(err).toBeInstanceOf(CatFileUnavailableError));
    expect((await r.request('HEAD:a.txt'))?.data?.toString()).toBe('1\n');
  });
});

describe('GitService object reads through the cat-file reader', () => {
  let repo: TempRepo;
  let svc: GitService;
  /** First word of every one-off git command the service ran. */
  let spawned: string[];
  beforeEach(() => {
    repo = createTempRepo();
    svc = new GitService(repo.path);
    spawned = [];
    const s = svc as unknown as { exec: (args: string[], o?: unknown) => Promise<string> };
    const exec = s.exec.bind(svc);
    s.exec = (args, o) => { spawned.push(args[0]); return exec(args, o); };
  });
  afterEach(() => {
    svc.dispose();
    repo.cleanup();
  });

  it('gives parents for root, normal and merge commits, and none for an unknown commit', async () => {
    const root = commit(repo.path, 'root', { 'a.txt': '1\n' });
    runGit(repo.path, ['checkout', '-b', 'side']);
    const side = commit(repo.path, 'side', { 'b.txt': 'b\n' });
    runGit(repo.path, ['checkout', 'main']);
    const main = commit(repo.path, 'main', { 'a.txt': '2\n' });
    runGit(repo.path, ['merge', '--no-ff', '-m', 'merge', 'side']);
    const merge = runGit(repo.path, ['rev-parse', 'HEAD']).trim();

    const parents = (h: string) => (svc as unknown as { commitParents(h: string): Promise<string[]> }).commitParents(h);
    expect(await parents(root)).toEqual([]);
    expect(await parents(main)).toEqual([root]);
    expect(await parents(merge)).toEqual([main, side]);
    expect(await parents('0'.repeat(40))).toEqual([]);
    expect(spawned).toEqual([]);
  });

  it('counts an octopus merge’s every parent', async () => {
    const base = commit(repo.path, 'base', { 'a.txt': '1\n' });
    const tips: string[] = [];
    for (const name of ['x', 'y', 'z']) {
      runGit(repo.path, ['checkout', '-q', '-b', name, base]);
      tips.push(commit(repo.path, name, { [`${name}.txt`]: `${name}\n` }));
    }
    runGit(repo.path, ['checkout', '-q', 'main']);
    const own = commit(repo.path, 'own', { 'm.txt': 'm\n' });
    runGit(repo.path, ['merge', '-q', '-m', 'octopus', 'x', 'y', 'z']);
    const octopus = runGit(repo.path, ['rev-parse', 'HEAD']).trim();

    const parents = await (svc as unknown as { commitParents(h: string): Promise<string[]> }).commitParents(octopus);
    expect(parents).toEqual([own, ...tips]);
  });

  it('fileExistsAtRef and showCommitDiff content come from the reader', async () => {
    commit(repo.path, 'one', { 'a.txt': 'old\n' });
    const two = commit(repo.path, 'two', { 'a.txt': 'new\n', 'b.txt': 'added\n' });

    expect(await svc.fileExistsAtRef(two, 'b.txt')).toBe(true);
    expect(await svc.fileExistsAtRef(`${two}~1`, 'b.txt')).toBe(false);

    const [a] = await svc.showCommitDiff(two, 'a.txt');
    expect(a.content).toMatchObject({ oldText: 'old\n', newText: 'new\n' });
    const [b] = await svc.showCommitDiff(two, 'b.txt');
    expect(b.content).toMatchObject({ oldText: '', newText: 'added\n' });
    // Only the diffs and the is-it-a-stash check spawned git: no `show`, `log`
    // or `cat-file -e`.
    expect(spawned.filter(c => c !== 'diff' && c !== 'stash')).toEqual([]);
  });

  it('getImageBase64 reads the blob, and rejects a missing path', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    writeFileSync(`${repo.path}/logo.png`, png);
    runGit(repo.path, ['add', '-A']);
    runGit(repo.path, ['commit', '-m', 'logo']);

    expect(await svc.getImageBase64('HEAD', 'logo.png')).toBe(png.toString('base64'));
    await expect(svc.getImageBase64('HEAD', 'nope.png')).rejects.toThrow();
    expect(spawned).toEqual([]);
  });

  it('still reads the index side with a one-off command (never a stale reader)', async () => {
    commit(repo.path, 'one', { 'a.txt': 'committed\n' });
    // Start the readers, then change the index under them.
    expect(await svc.fileExistsAtRef('HEAD', 'a.txt')).toBe(true);
    writeFile(repo.path, 'a.txt', 'staged\n');
    runGit(repo.path, ['add', 'a.txt']);
    writeFile(repo.path, 'a.txt', 'working\n');

    const diff = await svc.getUncommittedFileDiff('a.txt', false);
    expect(diff?.content).toMatchObject({ oldText: 'staged\n', newText: 'working\n' });
  });
});
