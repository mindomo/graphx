import { describe, it, expect } from 'vitest';
import type { Commit, GraphDotData, GraphPathData, Ref } from '../../types';
import { branchRefOf, distanceToPolyline, flattenPathD, lineOwner, mergedBranchName, pathXAt } from '../line-hit';

function commit(hash: string, subject: string, parents: string[] = [], refs: Ref[] = []): Commit {
  const who = { name: 'A', email: 'a@x.com', date: '2024-01-01T00:00:00+00:00' };
  return { hash, abbreviatedHash: hash, author: who, committer: who, subject, body: '', parents, refs };
}
const dot = (x: number, row: number, color: number): GraphDotData =>
  ({ center: { x, y: row + 0.5 }, color, type: 'default', localOnly: false, remoteTip: false });

describe('flattenPathD', () => {
  it('keeps straight segments as they are and samples curves to their end point', () => {
    expect(flattenPathD('M 10 0 L 10 20')).toEqual([[10, 0], [10, 20]]);
    const q = flattenPathD('M 0 0 Q 10 0, 10 10');
    expect(q[0]).toEqual([0, 0]);
    expect(q.at(-1)![0]).toBeCloseTo(10);
    expect(q.at(-1)![1]).toBeCloseTo(10);
    expect(q.length).toBeGreaterThan(5);
    const c = flattenPathD('M 0 0 C 0 5, 10 5, 10 10');
    expect(c.at(-1)![0]).toBeCloseTo(10);
  });
});

describe('distanceToPolyline', () => {
  it('measures to the nearest segment, not just its points', () => {
    const poly = [[10, 0], [10, 20]] as const;
    expect(distanceToPolyline(poly, 13, 10)).toBeCloseTo(3);
    expect(distanceToPolyline(poly, 10, 25)).toBeCloseTo(5);
    expect(distanceToPolyline([], 0, 0)).toBe(Infinity);
  });
});

describe('pathXAt', () => {
  const points = [{ x: 10, y: 0.5 }, { x: 10, y: 2 }, { x: 22, y: 2.5 }, { x: 22, y: 4.5 }];
  it('is the lane where the path runs straight or has a point, null mid-bend or outside', () => {
    expect(pathXAt(points, 1.5)).toBe(10);
    expect(pathXAt(points, 2.5)).toBe(22);
    expect(pathXAt(points, 3.5)).toBe(22);
    expect(pathXAt(points, 2.2)).toBeNull();
    expect(pathXAt(points, 5)).toBeNull();
    expect(pathXAt(points, 0)).toBeNull();
  });
});

describe('branchRefOf / mergedBranchName', () => {
  it('prefers the checked-out branch, then a local one, then a remote one, and ignores tags', () => {
    expect(branchRefOf(commit('a', 's', [], [
      { type: 'tag', name: 'v1' }, { type: 'remote-branch', name: 'x', remote: 'origin' }, { type: 'branch', name: 'x' },
    ]))?.type).toBe('branch');
    expect(branchRefOf(commit('a', 's', [], [{ type: 'branch', name: 'y' }, { type: 'head', name: 'main' }]))?.name).toBe('main');
    expect(branchRefOf(commit('a', 's', [], [{ type: 'tag', name: 'v1' }]))).toBeNull();
  });

  it('reads the branch from git, GitHub and GitLab merge messages', () => {
    expect(mergedBranchName("Merge branch 'feature/x'")).toBe('feature/x');
    expect(mergedBranchName("Merge branch 'feature/x' into 'main'")).toBe('feature/x');
    expect(mergedBranchName("Merge remote-tracking branch 'origin/fix'")).toBe('origin/fix');
    expect(mergedBranchName('Merge pull request #12 from someone/fix-login')).toBe('fix-login');
    expect(mergedBranchName('Fix the login')).toBeNull();
  });
});

describe('lineOwner', () => {
  // Row 0: merge of feature into main; row 1: feature's commit (lane 22);
  // row 2: main's previous commit; row 3: the base both start from.
  const merge = commit('m', "Merge branch 'feature/gone'", ['p', 'f']);
  const feature = commit('f', 'feature work', ['b']);
  const prev = commit('p', 'main work', ['b']);
  const base = commit('b', 'base');
  const dots = [dot(10, 0, 0), dot(22, 1, 1), dot(10, 2, 0), dot(10, 3, 0)];
  const main: GraphPathData = { points: [{ x: 10, y: 0.5 }, { x: 10, y: 3.5 }], color: 0 };
  const side: GraphPathData = { points: [{ x: 10, y: 0.5 }, { x: 22, y: 1 }, { x: 22, y: 3 }, { x: 10, y: 3.5 }], color: 1 };

  it('is the first of its own commits from the top that a branch points at', () => {
    merge.refs = [{ type: 'head', name: 'main' }];
    const owner = lineOwner(main, dots, [merge, feature, prev, base]);
    expect(owner).toEqual({ row: 0, ref: { type: 'head', name: 'main' }, merged: null });
  });

  it('a merged-in line with its branch still there is that branch', () => {
    const tip = { ...feature, refs: [{ type: 'branch' as const, name: 'feature/kept' }] };
    expect(lineOwner(side, dots, [merge, tip, prev, base]).ref?.name).toBe('feature/kept');
  });

  it('a merged-in line whose branch is gone is named by the merge message', () => {
    expect(lineOwner(side, dots, [merge, feature, prev, base])).toEqual({ row: -1, ref: null, merged: { name: 'feature/gone', row: 0 } });
  });

  it('is nobody when neither a branch nor a merge message names it', () => {
    const plain = { ...merge, subject: 'Combine work' };
    expect(lineOwner(side, dots, [plain, feature, prev, base])).toEqual({ row: -1, ref: null, merged: null });
  });
});
