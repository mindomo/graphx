import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { RepoState, type RepoReader, type RepoChange } from '../repo-state';
import { countsFromGitExtension, domainsForGitPath, sameData } from '../domains';
import type { BranchInfo } from '../../git/types';

const branch = (name: string, hash: string, current = false): BranchInfo =>
  ({ name, hash, current, ahead: 0, behind: 0, upstreamGone: false });

function stubReader() {
  const data = {
    branches: [branch('main', 'aaa', true)],
    head: { detached: false, hash: 'a'.repeat(40) },
    counts: { staged: 0, unstaged: 1, files: 1 },
  };
  const calls = { refs: 0, head: 0, stash: 0, worktrees: 0, remotes: 0, status: 0 };
  const git: RepoReader = {
    rootPath: '/repo',
    refsSnapshot: async () => { calls.refs++; return { branches: data.branches.map(b => ({ ...b })), tags: [] }; },
    head: async () => { calls.head++; return { ...data.head }; },
    remotes: async () => { calls.remotes++; return []; },
    stashList: async () => { calls.stash++; return []; },
    worktreeList: async () => { calls.worktrees++; return []; },
    workingCounts: async () => { calls.status++; return { ...data.counts }; },
  };
  return { git, data, calls };
}

describe('RepoState', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ggp-rs-')); mkdirSync(join(dir, 'logs', 'refs'), { recursive: true }); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const make = (externalCounts?: () => { staged: number; unstaged: number; files: number } | undefined) => {
    const s = stubReader();
    const state = new RepoState({ git: s.git, gitDir: dir, commonDir: dir, externalCounts });
    const changes: RepoChange[] = [];
    state.onDidChange(c => changes.push(c));
    return { ...s, state, changes };
  };

  it('caches reads, and shares one read between concurrent callers', async () => {
    const { state, calls } = make();
    await Promise.all([state.branches(), state.tags(), state.head(), state.branches()]);
    await state.branches();
    expect(calls.refs).toBe(1);
    expect(calls.head).toBe(1);
  });

  it('refresh reports refs only when they really changed', async () => {
    const { state, data, changes } = make();
    await state.snapshot();
    expect(await state.refresh(['refs'])).toEqual(new Set());
    expect(changes).toHaveLength(0);

    data.branches = [branch('main', 'bbb', true)];
    const changed = await state.refresh(['refs'], { origin: 'me' });
    expect([...changed].sort()).toEqual(['refs', 'worktrees']);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ origin: 'me', verified: true });
    expect((await state.branches())[0].hash).toBe('bbb');
  });

  it('stash: re-read only when its files changed', async () => {
    const { state, calls } = make();
    await state.stashList();
    expect(await state.refresh(['stash'])).toEqual(new Set());
    await state.stashList();
    expect(calls.stash).toBe(1);

    writeFileSync(join(dir, 'logs', 'refs', 'stash'), 'x\n');
    expect(await state.refresh(['stash'])).toEqual(new Set(['stash']));
    await state.stashList();
    expect(calls.stash).toBe(2);
  });

  it('freshStashList re-reads a changed stash, and the refresh still reports it', async () => {
    const { state, calls } = make();
    await state.stashList();
    writeFileSync(join(dir, 'logs', 'refs', 'stash'), 'x\n');
    await state.freshStashList();
    expect(calls.stash).toBe(2);
    expect(await state.refresh(['stash'])).toEqual(new Set(['stash']));
    await state.stashList();
    expect(calls.stash).toBe(2);
  });

  it('an operation marker appearing is reported even when not asked for', async () => {
    const { state } = make();
    await state.refresh(['refs']);
    writeFileSync(join(dir, 'MERGE_HEAD'), 'a'.repeat(40));
    expect(await state.refresh(['refs'])).toContain('operation');
  });

  it('working tree: compares counts; external counts need no git status', async () => {
    const local = make();
    await local.state.workingCounts();
    expect(await local.state.refresh(['workingTree'])).toEqual(new Set());
    local.data.counts = { staged: 1, unstaged: 1, files: 2 };
    expect(await local.state.refresh(['workingTree'])).toEqual(new Set(['workingTree']));
    expect(local.calls.status).toBe(3);

    let ext = { staged: 0, unstaged: 0, files: 0 };
    const viaExt = make(() => ext);
    expect(await viaExt.state.workingCounts()).toEqual(ext);
    ext = { staged: 2, unstaged: 0, files: 2 };
    expect(await viaExt.state.refresh(['workingTree'])).toEqual(new Set(['workingTree']));
    expect(viaExt.calls.status).toBe(0);
  });

  it('invalidate without demand runs no git and passes the change on unverified', async () => {
    const { state, calls, changes } = make();
    await state.branches();
    state.invalidate(['refs']);
    expect(changes).toEqual([expect.objectContaining({ verified: false })]);
    expect(calls.refs).toBe(1);
    await state.branches();
    expect(calls.refs).toBe(2);
  });

  it('invalidate with demand verifies: an echo of nothing emits nothing', async () => {
    const { state, calls, changes } = make();
    const hold = state.keepFresh();
    await state.snapshot();
    state.invalidate(['refs']);
    await vi.waitFor(() => expect(calls.refs).toBe(2));
    await state.refresh([]);
    expect(changes).toHaveLength(0);
    hold.dispose();
  });

  it('force reports what was asked for even when unchanged (manual Refresh)', async () => {
    const { state } = make();
    await state.snapshot();
    expect([...await state.refresh(['refs', 'stash'], { force: true })].sort()).toEqual(['refs', 'stash']);
  });

  it('tagRefsForLog: none at first, probes in the background, re-walks when a tag was missed', async () => {
    const s = stubReader();
    let found: string[] = ['refs/tags/orphan'];
    let probes = 0;
    const git: RepoReader = { ...s.git,
      refsSnapshot: async () => ({ branches: s.data.branches, tags: [{ name: 'orphan', hash: 'abc', isAnnotated: true }] }),
      unreachableTagRefs: async () => { probes++; return found; } };
    const state = new RepoState({ git, gitDir: dir, commonDir: dir });
    const changes: RepoChange[] = [];
    state.onDidChange(c => changes.push(c));

    expect(await state.tagRefsForLog()).toEqual([]);
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect([...changes[0].domains]).toEqual(['refs']);
    // Known now: answered from the cache, no second probe.
    expect(await state.tagRefsForLog()).toEqual(['refs/tags/orphan']);
    await state.refresh(['refs']);
    expect(await state.tagRefsForLog()).toEqual(['refs/tags/orphan']);
    expect(probes).toBe(1);

    // Refs change: the old answer is used meanwhile; a probe finding the same emits nothing.
    s.data.branches = [branch('main', 'ccc', true)];
    found = ['refs/tags/orphan'];
    await state.refresh(['refs']);
    changes.length = 0;
    expect(await state.tagRefsForLog()).toEqual(['refs/tags/orphan']);
    await vi.waitFor(() => expect(probes).toBe(2));
    await new Promise(r => setTimeout(r, 0));
    expect(changes).toHaveLength(0);
  });

  it('tagRefsForLog: undefined (walk every tag) when the reader cannot probe; [] without tags', async () => {
    const { state } = make();
    expect(await state.tagRefsForLog()).toBeUndefined();
    const s = stubReader();
    const probing = new RepoState({ git: { ...s.git, unreachableTagRefs: async () => ['x'] }, gitDir: dir, commonDir: dir });
    await probing.branches();
    expect(await probing.tagRefsForLog()).toEqual([]);
  });

  it('not live (autoRefresh off): every read goes to git', async () => {
    const { state, calls } = make();
    state.setLive(false);
    await state.branches();
    await state.branches();
    expect(calls.refs).toBe(2);
  });
});

describe('domainsForGitPath', () => {
  const g = join('r', '.git');
  const wt = join(g, 'worktrees', 'w');
  it('classifies the files git writes', () => {
    expect(domainsForGitPath(join(g, 'HEAD'), g, g)).toEqual(['refs']);
    expect(domainsForGitPath(join(g, 'index'), g, g)).toEqual(['workingTree']);
    expect(domainsForGitPath(join(g, 'refs', 'heads', 'a'), g, g)).toEqual(['refs']);
    expect(domainsForGitPath(join(g, 'packed-refs'), g, g)).toEqual(['refs']);
    expect(domainsForGitPath(join(g, 'reftable', 'tables.list'), g, g)).toEqual(['refs']);
    expect(domainsForGitPath(join(g, 'refs', 'stash'), g, g)).toEqual(['stash']);
    expect(domainsForGitPath(join(g, 'config'), g, g)).toEqual(['remotes', 'refs']);
    expect(domainsForGitPath(join(g, 'MERGE_HEAD'), g, g)).toEqual(['operation']);
    expect(domainsForGitPath(join(g, 'rebase-merge', 'done'), g, g)).toEqual(['operation']);
    expect(domainsForGitPath(join(g, 'worktrees', 'x', 'HEAD'), g, g)).toEqual(['worktrees']);
    expect(domainsForGitPath(join(g, 'refs', 'heads', 'a.lock'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'FETCH_HEAD'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'refspec'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'objects', 'aa', 'bb'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'hooks', 'pre-commit'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'worktrees-backup'), g, g)).toEqual([]);
    expect(domainsForGitPath(join(g, 'logs', 'HEAD'), g, g)).toEqual([]);
    expect(domainsForGitPath(join('elsewhere', 'x'), g, g)).toEqual([]);
  });
  it('in a linked worktree: its own HEAD and index, the shared refs', () => {
    expect(domainsForGitPath(join(wt, 'HEAD'), wt, g)).toEqual(['refs']);
    expect(domainsForGitPath(join(wt, 'index'), wt, g)).toEqual(['workingTree']);
    expect(domainsForGitPath(join(g, 'refs', 'heads', 'a'), wt, g)).toEqual(['refs']);
  });
});

describe('countsFromGitExtension', () => {
  const f = (p: string) => ({ uri: { fsPath: p } });
  it('matches git status counting', () => {
    expect(countsFromGitExtension({
      indexChanges: [f('a'), f('b')],
      workingTreeChanges: [f('b'), f('c')],
      mergeChanges: [f('d')],
      untrackedChanges: [f('e')],
    })).toEqual({ staged: 3, unstaged: 4, files: 5 });
  });
});

describe('sameData', () => {
  it('ignores undefined keys and key order', () => {
    expect(sameData({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameData([{ x: [1, 2] }], [{ x: [1, 2] }])).toBe(true);
    expect(sameData([1], [2])).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, c: 2 })).toBe(false);
  });
});

describe('RepoState.branchCreators', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ggp-rs-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('walks once per set of branch tips, again when a branch moves or the walk failed', async () => {
    const s = stubReader();
    let walks = 0;
    let fail = false;
    s.git.branchCreators = async () => {
      walks++;
      if (fail) throw new Error('boom');
      return { 'refs/heads/main': { name: 'Ann', email: 'ann@x', date: 1, source: 'tip' as const } };
    };
    const state = new RepoState({ git: s.git, gitDir: dir, commonDir: dir });

    expect(await state.branchCreators()).toHaveProperty(['refs/heads/main']);
    await Promise.all([state.branchCreators(), state.branchCreators()]);
    expect(walks).toBe(1);

    // Re-read, same tips: still cached.
    await state.refresh(['refs']);
    await state.branchCreators();
    expect(walks).toBe(1);

    s.data.branches = [branch('main', 'bbb', true)];
    await state.refresh(['refs']);
    fail = true;
    await expect(state.branchCreators()).rejects.toThrow('boom');
    fail = false;
    await state.branchCreators();
    expect(walks).toBe(3);
  });

  it('is empty when the reader can\'t tell', async () => {
    const s = stubReader();
    const state = new RepoState({ git: s.git, gitDir: dir, commonDir: dir });
    expect(await state.branchCreators()).toEqual({});
  });
});
