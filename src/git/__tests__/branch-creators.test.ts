import { describe, it, expect } from 'vitest';
import {
  addWalkedCommit, computeBranchCreators, creatorBaseRefs, parseBranchTips, type BranchTip, type WalkedCommit,
} from '../branch-creators';

const tip = (ref: string, hash: string, over: Partial<BranchTip> = {}): BranchTip =>
  ({ ref, hash, symref: '', name: `tip-of-${hash}`, email: `${hash}@tip`, date: 1, ...over });

/** child → parent chains: `walk(['c3','c2','c1'])` = c3's first parent is c2, c2's is c1, c1's is `root`. */
function walk(map: Map<string, WalkedCommit>, chain: string[], root = '', author = (h: string) => h): void {
  chain.forEach((h, i) => map.set(h, { parent: chain[i + 1] ?? root, name: author(h), email: `${author(h)}@x`, date: i }));
}

describe('parseBranchTips', () => {
  it('reads refs, symrefs and the tip author, dropping the email brackets', () => {
    const raw = [
      'refs/heads/main\0aaa\0\0Ann\0<ann@x>\x001700000000',
      'refs/remotes/origin/HEAD\0aaa\0refs/remotes/origin/main\0Ann\0<ann@x>\x001700000000',
      '',
    ].join('\n');
    expect(parseBranchTips(raw)).toEqual([
      { ref: 'refs/heads/main', hash: 'aaa', symref: '', name: 'Ann', email: 'ann@x', date: 1700000000 },
      { ref: 'refs/remotes/origin/HEAD', hash: 'aaa', symref: 'refs/remotes/origin/main', name: 'Ann', email: 'ann@x', date: 1700000000 },
    ]);
  });
});

describe('addWalkedCommit', () => {
  it('keeps only the first parent', () => {
    const m = new Map<string, WalkedCommit>();
    addWalkedCommit(m, 'm1\0p1 p2\0Bo\0bo@x\x0042');
    addWalkedCommit(m, 'r\0\0Ro\0ro@x\x001');
    expect(m.get('m1')).toEqual({ parent: 'p1', name: 'Bo', email: 'bo@x', date: 42 });
    expect(m.get('r')?.parent).toBe('');
  });
});

describe('creatorBaseRefs', () => {
  it('takes each remote HEAD and the local branch of the same name', () => {
    const tips = [
      tip('refs/heads/main', 'a'), tip('refs/heads/topic', 'b'),
      tip('refs/remotes/origin/main', 'a'),
      tip('refs/remotes/origin/HEAD', 'a', { symref: 'refs/remotes/origin/main' }),
    ];
    expect(creatorBaseRefs(tips).sort()).toEqual(['refs/heads/main', 'refs/remotes/origin/main']);
  });

  it('without a remote HEAD, the first of main / master / trunk / develop there is', () => {
    expect(creatorBaseRefs([tip('refs/heads/develop', 'd'), tip('refs/heads/master', 'm'), tip('refs/remotes/up/master', 'm')]).sort())
      .toEqual(['refs/heads/master', 'refs/remotes/up/master']);
    expect(creatorBaseRefs([tip('refs/remotes/origin/main', 'm'), tip('refs/heads/x', 'x')])).toEqual(['refs/remotes/origin/main']);
  });

  it('is empty when no default branch is known', () => {
    expect(creatorBaseRefs([tip('refs/heads/work', 'w')])).toEqual([]);
  });
});

describe('computeBranchCreators', () => {
  it('attributes a branch to the author of its oldest own commit', () => {
    const commits = new Map<string, WalkedCommit>();
    walk(commits, ['f3', 'f2', 'f1'], 'm1', h => ({ f3: 'Cy', f2: 'Bo', f1: 'Al' }[h]!));
    const out = computeBranchCreators([tip('refs/heads/feature', 'f3')], commits);
    expect(out['refs/heads/feature']).toEqual({ name: 'Al', email: 'Al@x', date: 2, source: 'first' });
  });

  it('a branch with no commits of its own gets its tip author', () => {
    const out = computeBranchCreators([tip('refs/heads/main', 'm1', { name: 'Ann', email: 'ann@x', date: 9 })], new Map());
    expect(out['refs/heads/main']).toEqual({ name: 'Ann', email: 'ann@x', date: 9, source: 'tip' });
  });

  it('shares chain walks (a local branch and its upstream, stacked branches)', () => {
    const commits = new Map<string, WalkedCommit>();
    walk(commits, ['s1', 'f2', 'f1'], 'm1');
    const out = computeBranchCreators([
      tip('refs/heads/feature', 'f2'), tip('refs/remotes/origin/feature', 'f2'), tip('refs/heads/stacked', 's1'),
    ], commits);
    expect(Object.values(out).map(c => c.name)).toEqual(['f1', 'f1', 'f1']);
  });

  it('leaves symbolic refs out', () => {
    const out = computeBranchCreators([tip('refs/remotes/origin/HEAD', 'a', { symref: 'refs/remotes/origin/main' })], new Map());
    expect(out).toEqual({});
  });
});
