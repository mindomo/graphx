import { describe, it, expect } from 'vitest';
import { buildFullGraph, type FullGraphData } from '../git-graph-builder';
import { bundleIdleLanes, BUNDLED_W } from '../lane-bundling';
import type { Commit } from '../types';

function makeCommit(hash: string, parents: string[] = []): Commit {
  const who = { name: 'T', email: 't@t', date: '2024-01-01' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author: who, committer: who, subject: hash, body: '', parents, refs: [] };
}

/**
 * `branches` short branches whose single commits sit at the top, all forked
 * from the bottom commit, beside `mainRows` main-line commits: while the main
 * line runs, the branch lines only pass through.
 */
function sideBranches(branches: number, mainRows: number): Commit[] {
  const commits: Commit[] = [];
  for (let b = 1; b <= branches; b++) commits.push(makeCommit(`f${b}`, ['base']));
  for (let m = mainRows; m >= 1; m--) commits.push(makeCommit(`m${m}`, [m > 1 ? `m${m - 1}` : 'base']));
  commits.push(makeCommit('base'));
  return commits;
}

const lane = (k: number) => 10 + 12 * k;

/** The x a path has at y (its polyline's straight parts; enough for these tests). */
function xAt(path: { points: Array<{ x: number; y: number }> }, y: number): number | undefined {
  const pts = path.points;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i - 1].y <= y && y <= pts[i].y && pts[i - 1].x === pts[i].x) return pts[i].x;
  }
  return undefined;
}

describe('bundleIdleLanes', () => {
  // Layout of sideBranches(4, 10): rows 0-3 are the branch commits (lanes 0-3),
  // rows 4-13 the main line (lane 4), row 14 the fork point.
  it('squeezes 4 parallel lines that only pass through, and moves those rows\' text left', () => {
    const commits = sideBranches(4, 10);
    const plain = buildFullGraph(commits);
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });

    const mid = 8;
    expect(plain.commitLeftMargin[mid]).toBe(lane(4) + 8);
    // Lanes 0-3 squeezed BUNDLED_W apart, the main line half a lane plus half a squeezed one after.
    const xs = bundled.paths
      .map(p => xAt(p, mid + 0.5))
      .filter((x): x is number => x !== undefined)
      .sort((a, b) => a - b);
    expect(xs).toEqual([10, 10 + BUNDLED_W, 10 + 2 * BUNDLED_W, 10 + 3 * BUNDLED_W, 10 + 3 * BUNDLED_W + (12 + BUNDLED_W) / 2]);
    expect(bundled.dots[mid].center.x).toBe(xs[4]);
    expect(bundled.commitLeftMargin[mid]).toBe(xs[4] + 8);
    // Three and a half lanes' worth of squeezing: lanes 1-3, and half of the main line's gap.
    expect(bundled.commitLeftMargin[mid]).toBe(plain.commitLeftMargin[mid] - 3.5 * (12 - BUNDLED_W));
  });

  it('keeps room around every commit node: no line within (12 + BUNDLED_W) / 2 of it', () => {
    for (const commits of [sideBranches(4, 10), sideBranches(6, 20)]) {
      const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });
      for (const d of bundled.dots) {
        for (const p of bundled.paths) {
          const x = lineXAt(p, d.center.y);
          if (x === undefined || Math.abs(x - d.center.x) < 1e-6) continue;
          expect(Math.abs(x - d.center.x)).toBeGreaterThanOrEqual((12 + BUNDLED_W) / 2 - 1e-6);
        }
      }
    }
  });

  it('keeps every commit node on its line, with eased bends and y only going down', () => {
    const bundled = buildFullGraph(sideBranches(4, 10), [], undefined, { bundleIdleLanes: true });
    for (const p of bundled.paths) {
      for (let i = 1; i < p.points.length; i++) expect(p.points[i].y).toBeGreaterThan(p.points[i - 1].y);
    }
    for (const d of bundled.dots) {
      const onLine = bundled.paths.some(p => p.points.some(pt => pt.x === d.center.x && pt.y === d.center.y) || xAt(p, d.center.y) === d.center.x);
      expect(onLine).toBe(true);
    }
    // Lanes 1-3 and the main line bend in and out; lane 0 stays put.
    const eased = bundled.paths.filter(p => p.points.some(pt => pt.ease));
    expect(eased.length).toBe(4);
    for (const p of eased) {
      for (let i = 1; i < p.points.length; i++) if (p.points[i].ease) expect(p.points[i].x).not.toBe(p.points[i - 1].x);
    }
  });

  it('keeps a squeezed line squeezed past a commit on it, so the lines beside it go straight', () => {
    // Like sideBranches(5, 10), but f3's line has a commit (g3) halfway down.
    const commits: Commit[] = [];
    for (let b = 1; b <= 5; b++) commits.push(makeCommit(`f${b}`, [b === 3 ? 'g3' : 'base']));
    for (let m = 20; m >= 1; m--) {
      commits.push(makeCommit(`m${m}`, [m > 1 ? `m${m - 1}` : 'base']));
      if (m === 11) commits.push(makeCommit('g3', ['base']));
    }
    commits.push(makeCommit('base'));
    const g3 = commits.findIndex(c => c.hash === 'g3');
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });

    // No line moves sideways anywhere near g3.
    for (const p of bundled.paths) {
      for (let i = 1; i < p.points.length; i++) {
        const a = p.points[i - 1];
        const b = p.points[i];
        if (b.y > g3 - 6 && a.y < g3 + 6) expect(b.x).toBe(a.x);
      }
    }
    const dot = bundled.dots[g3].center.x;
    const xs = bundled.paths.map(p => lineXAt(p, g3 + 0.5)).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
    expect(xs.slice(0, 5)).toEqual([0, 1, 2, 3, 4].map(k => 10 + k * BUNDLED_W));
    expect(dot).toBe(xs[2]);
    // The text still clears the avatar (and the lines).
    expect(bundled.commitLeftMargin[g3]).toBeGreaterThanOrEqual(Math.max(dot + 8, xs[xs.length - 1] + 8));
  });

  it('leaves two parallel lines alone (only 3 or more are bundled)', () => {
    const commits = sideBranches(2, 10);
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });
    expect(bundled).toEqual(buildFullGraph(commits));
  });

  it('leaves short stretches alone (fewer than 4 rows without commits)', () => {
    // One main row: every side line is within a row of a commit for most of its length.
    const commits = sideBranches(4, 1);
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });
    expect(bundled).toEqual(buildFullGraph(commits));
  });

  it('is off unless asked for', () => {
    const commits = sideBranches(4, 10);
    expect(buildFullGraph(commits)).toEqual(buildFullGraph(commits, [], undefined, {}));
    expect(buildFullGraph(commits).paths.some(p => p.points.some(pt => pt.ease))).toBe(false);
  });

  it('returns the graph untouched when its x values are off the lane grid', () => {
    const odd: FullGraphData = {
      paths: [{ points: [{ x: 11, y: 0.5 }, { x: 11, y: 9 }], color: 0 }],
      links: [],
      dots: [{ center: { x: 11, y: 0.5 }, color: 0, type: 'default', localOnly: false, remoteTip: false }],
      commitLeftMargin: Array(9).fill(19),
    };
    expect(bundleIdleLanes(odd)).toBe(odd);
  });

  it('lands merge links on their target line, also next to a bundle', () => {
    // Side lines f1-f6 fork from a chain of bases; the main line merges base4 in
    // the middle, so a link goes into f4's line while f1-f3 are squeezed.
    const commits: Commit[] = [];
    for (let b = 1; b <= 6; b++) commits.push(makeCommit(`f${b}`, [`base${b}`]));
    for (let m = 16; m >= 1; m--) {
      if (m === 8) commits.push(makeCommit('m8', ['m7', 'base4']));
      else commits.push(makeCommit(`m${m}`, [m > 1 ? `m${m - 1}` : 'base6']));
    }
    for (let b = 6; b >= 1; b--) commits.push(makeCommit(`base${b}`, b > 1 ? [`base${b - 1}`] : []));
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });
    expect(bundled.links.length).toBeGreaterThan(0);
    expect(bundled.paths.some(p => p.points.some(pt => pt.ease))).toBe(true);
    for (const l of bundled.links) {
      const xs = bundled.paths.map(p => lineXAt(p, l.end.y)).filter(x => x !== undefined);
      expect(xs.some(x => Math.abs(x! - l.end.x) < 1e-6)).toBe(true);
    }
  });
  it('bends a newly opened merge line into place, and keeps lines out of the text', () => {
    // m18 merges s1, which comes much later: a new line opens at m18 (starting on
    // a row boundary) and passes down beside the squeezed side lines.
    const commits: Commit[] = [];
    for (let b = 1; b <= 5; b++) commits.push(makeCommit(`f${b}`, [`base${b}`]));
    for (let m = 20; m >= 1; m--) {
      if (m === 18) commits.push(makeCommit('m18', ['m17', 's1']));
      else commits.push(makeCommit(`m${m}`, [m > 1 ? `m${m - 1}` : 'base5']));
      if (m === 6) commits.push(makeCommit('s1', ['base2']));
    }
    for (let b = 5; b >= 1; b--) commits.push(makeCommit(`base${b}`, b > 1 ? [`base${b - 1}`] : []));
    const plain = buildFullGraph(commits);
    const bundled = buildFullGraph(commits, [], undefined, { bundleIdleLanes: true });
    expect(bundled.paths.some(p => p.points.some(pt => pt.ease))).toBe(true);
    for (const [i, p] of bundled.paths.entries()) {
      for (let j = 1; j < p.points.length; j++) {
        const a = p.points[j - 1];
        const b = p.points[j];
        // A sideways move spans at most a row, unless the unsqueezed line did too.
        if (a.x !== b.x && b.y - a.y > 1 + 1e-6) {
          const plainHas = plain.paths[i].points.some((q, n) => n > 0 && Math.abs(q.y - b.y) < 1e-6 && q.x !== plain.paths[i].points[n - 1].x);
          expect(plainHas).toBe(true);
        }
        // Text starts at least BUNDLED_W / 2 + 2 past the line in every row it crosses.
        for (let r = Math.floor(a.y); r < Math.ceil(b.y) && r < commits.length; r++) {
          expect(bundled.commitLeftMargin[r]).toBeGreaterThanOrEqual(Math.max(a.x, b.x) + BUNDLED_W / 2 + 2 - 1e-6);
        }
      }
    }
    bundled.commitLeftMargin.forEach((m, r) => expect(m).toBeLessThanOrEqual(plain.commitLeftMargin[r]));
  });
});

/** x of a path at y: on straight runs, and halfway through an eased bend. */
function lineXAt(path: { points: Array<{ x: number; y: number; ease?: boolean }> }, y: number): number | undefined {
  const pts = path.points;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (Math.abs(a.y - y) < 1e-6) return a.x;
    if (Math.abs(b.y - y) < 1e-6) return b.x;
    if (a.y < y && y < b.y) {
      if (a.x === b.x) return a.x;
      if (b.ease && Math.abs((a.y + b.y) / 2 - y) < 1e-6) return (a.x + b.x) / 2;
    }
  }
  return undefined;
}
