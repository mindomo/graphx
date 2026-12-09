import { describe, it, expect, beforeEach } from 'vitest';
import { commitStore } from '../commits.svelte';
import type { Commit, GraphNode, CommitGraphData } from '../../types';

function makeCommit(hash: string): Commit {
  return {
    hash,
    abbreviatedHash: hash.substring(0, 7),
    author: { name: 'A', email: 'a@x', date: '2024-01-01' },
    committer: { name: 'A', email: 'a@x', date: '2024-01-01' },
    subject: `c ${hash}`,
    body: '',
    parents: [],
    refs: [],
  };
}

function makeNode(hash: string, column = 0): GraphNode {
  return { commit: hash, column, color: '#000', parents: [] };
}

const emptyData: CommitGraphData = { commits: [], graph: [] };

beforeEach(() => {
  commitStore.setData(emptyData);
  commitStore.setLoading(false);
  commitStore.setLoadingMore(false);
});

describe('commitStore.setData', () => {
  it('clears loading flags after data arrives', () => {
    commitStore.setLoading(true);
    commitStore.setLoadingMore(true);
    commitStore.setData(emptyData);
    expect(commitStore.loading).toBe(false);
    expect(commitStore.loadingMore).toBe(false);
  });

  it('preserves currentLimit when omitted from payload (do not reset paging on refresh)', () => {
    commitStore.setData({ ...emptyData, currentLimit: 500 });
    commitStore.setData(emptyData); // refresh with no currentLimit
    expect(commitStore.currentLimit).toBe(500);
  });

  it('defaults optional graph fields to []', () => {
    commitStore.setData({ commits: [], graph: [] });
    expect(commitStore.paths).toEqual([]);
    expect(commitStore.links).toEqual([]);
    expect(commitStore.dots).toEqual([]);
    expect(commitStore.commitLeftMargin).toEqual([]);
  });

  it('clears notGitRepo flag whenever data arrives', () => {
    commitStore.notGitRepo = true;
    commitStore.setData(emptyData);
    expect(commitStore.notGitRepo).toBe(false);
  });
});

describe('commitStore lookups', () => {
  beforeEach(() => {
    commitStore.setData({
      commits: [makeCommit('aaa'), makeCommit('bbb')],
      graph: [makeNode('aaa', 0), makeNode('bbb', 1)],
    });
  });

  it('getCommit finds by hash', () => {
    expect(commitStore.getCommit('bbb')?.hash).toBe('bbb');
  });

  it('getCommit returns undefined for unknown hash', () => {
    expect(commitStore.getCommit('zzz')).toBeUndefined();
  });

  it('getGraphNode finds by commit hash', () => {
    expect(commitStore.getGraphNode('bbb')?.column).toBe(1);
  });

  it('getGraphNode returns undefined for unknown hash', () => {
    expect(commitStore.getGraphNode('zzz')).toBeUndefined();
  });

  it('rebuilds lookup indexes when setData is called again (stale entries must vanish)', () => {
    expect(commitStore.getCommit('aaa')?.hash).toBe('aaa');
    expect(commitStore.getGraphNode('aaa')?.column).toBe(0);
    commitStore.setData({
      commits: [makeCommit('ccc')],
      graph: [makeNode('ccc', 5)],
    });
    expect(commitStore.getCommit('aaa')).toBeUndefined();
    expect(commitStore.getGraphNode('aaa')).toBeUndefined();
    expect(commitStore.getCommit('ccc')?.hash).toBe('ccc');
    expect(commitStore.getGraphNode('ccc')?.column).toBe(5);
  });

  it('commitMap exposes a hash→Commit map for bulk lookups', () => {
    const map = commitStore.commitMap;
    expect(map.size).toBe(2);
    expect(map.get('aaa')?.hash).toBe('aaa');
    expect(map.get('bbb')?.hash).toBe('bbb');
    expect(map.get('zzz')).toBeUndefined();
  });
});

describe('commitStore.headHash', () => {
  it('returns the hash of the commit carrying a head ref', () => {
    const head = makeCommit('h1');
    head.refs = [{ type: 'head', name: 'HEAD' }];
    commitStore.commits = [makeCommit('h0'), head];
    expect(commitStore.headHash).toBe('h1');
  });

  it('returns null when no commit carries a head ref', () => {
    commitStore.commits = [makeCommit('h0'), makeCommit('h1')];
    expect(commitStore.headHash).toBeNull();
  });
});

describe('commitStore graph view state (#95)', () => {
  it('takes simplify, fold counts and hidden hashes from the payload', () => {
    commitStore.setData({
      commits: [makeCommit('M')], graph: [],
      simplifyGraph: true,
      collapsedCount: { M: 2 },
      hiddenHashes: ['f1', 'f2'],
      simplifiedCount: { M: 3 },
    });
    expect(commitStore.simplifiedCount).toEqual({ M: 3 });
    expect(commitStore.simplifyGraph).toBe(true);
    expect(commitStore.collapsedCount).toEqual({ M: 2 });
    expect(commitStore.hiddenHashes.has('f1')).toBe(true);
  });

  it('defaults fold data and keeps simplify when a payload omits them', () => {
    commitStore.setData({ commits: [], graph: [], simplifyGraph: true, hiddenHashes: ['x'] });
    commitStore.setData(emptyData);
    // A pinned (Show in Graph) payload carries no view state: the toggle keeps
    // showing the mode the extension still has on.
    expect(commitStore.simplifyGraph).toBe(true);
    expect(commitStore.collapsedCount).toEqual({});
    expect(commitStore.hiddenHashes.size).toBe(0);
    expect(commitStore.simplifiedCount).toEqual({});
  });
});

describe('commitStore.graphCommits (#95)', () => {
  it('applies graphParents for topology and keeps real parents on commits', () => {
    const a = { ...makeCommit('a'), parents: ['b'] };
    const d = makeCommit('d');
    commitStore.setData({ commits: [a, d], graph: [], graphParents: { a: ['d'] } });
    expect(commitStore.commits[0].parents).toEqual(['b']);
    expect(commitStore.graphCommits[0].parents).toEqual(['d']);
    expect(commitStore.graphCommits[1]).toBe(commitStore.commits[1]);
  });
});

describe('commitStore view-only payloads and ensureVisible (#95)', () => {
  it('a view-only payload leaves loading flags alone', () => {
    commitStore.setLoadingMore(true);
    commitStore.setData({ commits: [], graph: [], viewOnly: true });
    expect(commitStore.loadingMore).toBe(true);
    commitStore.setData(emptyData);
    expect(commitStore.loadingMore).toBe(false);
  });

  it('ensureVisible runs at once for a visible commit', () => {
    commitStore.setData({ commits: [makeCommit('a')], graph: [] });
    globalThis.__postedMessages = [];
    let ran = 0;
    commitStore.ensureVisible('a', () => ran++);
    expect(ran).toBe(1);
    expect(globalThis.__postedMessages).toHaveLength(0);
  });

  it('ensureVisible unhides first, then runs once the commit shows', () => {
    commitStore.setData({ commits: [makeCommit('a')], graph: [], hiddenHashes: ['b'] });
    globalThis.__postedMessages = [];
    let ran = 0;
    commitStore.ensureVisible('b', () => ran++);
    expect(globalThis.__postedMessages.map(m => m.data)).toEqual([{ type: 'revealHidden', payload: { hash: 'b' } }]);
    expect(ran).toBe(0);
    commitStore.setData({ commits: [makeCommit('a'), makeCommit('b')], graph: [] });
    expect(ran).toBe(1);
  });

  it('drops a pending jump when the next payload still hides it, so it never fires late', () => {
    commitStore.setData({ commits: [makeCommit('a')], graph: [], hiddenHashes: ['b'] });
    let ran = 0;
    commitStore.ensureVisible('b', () => ran++);
    commitStore.setData({ commits: [makeCommit('a')], graph: [], hiddenHashes: ['b'] });
    commitStore.setData({ commits: [makeCommit('a'), makeCommit('b')], graph: [] });
    expect(ran).toBe(0);
  });
});

describe('commitStore.setWorkingChanges', () => {
  const row = (files: number): Commit => ({ ...makeCommit('UNCOMMITTED'), body: JSON.stringify({ staged: 0, unstaged: files, files }) });

  it('swaps only the Working Changes row', () => {
    const a = makeCommit('a');
    const paths = [{ points: [], color: '#000' }] as unknown as CommitGraphData['paths'];
    commitStore.setData({ commits: [row(0), a], graph: [], paths });
    expect(commitStore.hasWorkingChanges).toBe(false);
    commitStore.setWorkingChanges(row(3));
    expect(commitStore.hasWorkingChanges).toBe(true);
    expect(commitStore.commits[1]).toBe(a);
    expect(commitStore.paths).toBe(paths);
  });

  it('ignores it when the log has no Working Changes row', () => {
    commitStore.setData({ commits: [makeCommit('a')], graph: [] });
    commitStore.setWorkingChanges(row(3));
    expect(commitStore.commits.map(c => c.hash)).toEqual(['a']);
  });
});

describe('commitStore.appendData (logAppend)', () => {
  const dot = (row: number) => ({ center: { x: 10, y: row + 0.5 }, color: 0, type: 'default' as const, localOnly: false, remoteTip: false });

  it('rebuilds the payload from the shown one: kept rows, new rows, extended line tails', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(makeCommit);
    const kept = { points: [{ x: 22, y: 0.5 }, { x: 22, y: 1 }], color: 2 };
    commitStore.setData({
      commits: [a, b], graph: [], version: 4, remoteFilter: ['origin'], hasMore: true, currentLimit: 2,
      paths: [{ points: [{ x: 10, y: 0.5 }, { x: 10, y: 2 }], color: 1 }, kept],
      links: [], dots: [dot(0), dot(1)], commitLeftMargin: [18, 18],
    });
    const data = commitStore.appendData({
      base: 4, version: 5, fromRow: 2, commits: [c], dots: [dot(2)], commitLeftMargin: [18],
      fromLink: 0, links: [], pathCount: 2, hasMore: false, currentLimit: 3,
      paths: [{ index: 0, keep: 1, points: [{ x: 10, y: 3 }], color: 1 }],
    })!;
    expect(data.commits).toEqual([a, b, c]);
    expect(data.commits[0]).toBe(a);
    expect(data.paths![0].points).toEqual([{ x: 10, y: 0.5 }, { x: 10, y: 3 }]);
    expect(data.paths![1]).toBe(kept);
    expect(data.dots).toHaveLength(3);
    expect(data).toMatchObject({ version: 5, remoteFilter: ['origin'], hasMore: false, currentLimit: 3 });
  });

  it('keeps a Working Changes row swapped in since', () => {
    const row = { ...makeCommit('UNCOMMITTED'), body: '{"staged":0,"unstaged":1,"files":1}' };
    commitStore.setData({ commits: [makeCommit('UNCOMMITTED'), makeCommit('a')], graph: [], version: 1, dots: [dot(0), dot(1)], commitLeftMargin: [18, 18] });
    commitStore.setWorkingChanges(row);
    const data = commitStore.appendData({
      base: 1, version: 2, fromRow: 2, commits: [makeCommit('b')], dots: [dot(2)], commitLeftMargin: [18],
      fromLink: 0, links: [], pathCount: 0, paths: [], hasMore: false,
    })!;
    expect(data.commits[0]).toBe(row);
  });

  it('asks for the whole log when it is not at the base version', () => {
    commitStore.setData({ commits: [makeCommit('a')], graph: [], version: 7, currentLimit: 1 });
    globalThis.__postedMessages.length = 0;
    const data = commitStore.appendData({
      base: 6, version: 8, fromRow: 1, commits: [makeCommit('b')], dots: [], commitLeftMargin: [],
      fromLink: 0, links: [], pathCount: 0, paths: [], hasMore: false, currentLimit: 2,
    });
    expect(data).toBeNull();
    expect(globalThis.__postedMessages.map(m => m.data)).toEqual([{ type: 'getLog', payload: { limit: 2, keepFilters: true } }]);
  });
});
