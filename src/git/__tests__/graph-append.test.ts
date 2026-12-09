import { describe, it, expect } from 'vitest';
import { buildFullGraph, GraphLayout } from '../git-graph-builder';
import { applyGraphAppend, diffGraph } from '@shared/graph/append';
import type { Commit, CommitGraphData, Ref } from '../types';

/** Deterministic PRNG (mulberry32), so a failing seed can be replayed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCommit(hash: string, parents: string[], refs: Ref[]): Commit {
  const who = { name: 'T', email: 't@t', date: '2024-01-01' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author: who, committer: who, subject: hash, body: '', parents, refs };
}

/**
 * A random history in an order git could print it (every commit above its
 * parents): branch tips appear, lines run side by side, fork and merge; the
 * last parents stay unprinted, as at the end of a loaded window.
 */
function randomHistory(seed: number, count: number): Commit[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  let next = 0;
  const id = () => `c${String(next++).padStart(6, '0')}`;
  const waiting: string[] = [];
  const commits: Commit[] = [];
  for (let i = 0; i < count; i++) {
    let hash: string;
    const refs: Ref[] = [];
    if (waiting.length === 0 || r() < 0.08) {
      hash = id();
      const kind = r();
      if (i === 0) refs.push({ type: 'head', name: 'main' });
      else if (kind < 0.4) refs.push({ type: 'branch', name: `${r() < 0.3 ? 'p' : 'b'}${i}` });
      else if (kind < 0.7) refs.push({ type: 'remote-branch', name: `b${i}`, remote: 'origin' });
    } else {
      // Mostly the line waiting longest, so a few lines stay idle for a while.
      const at = r() < 0.6 ? 0 : Math.floor(r() * waiting.length);
      hash = waiting.splice(at, 1)[0];
      if (r() < 0.05) refs.push({ type: 'remote-branch', name: `b${i}`, remote: 'origin' });
      if (r() < 0.03) refs.push({ type: 'branch', name: `p${i}` });
    }
    const parents: string[] = [];
    if (r() > 0.01) {
      const join = waiting.length > 0 && r() < 0.15;
      parents.push(join ? pick(waiting) : id());
      if (r() < 0.12) {
        const p2 = waiting.length > 0 && r() < 0.5 ? pick(waiting) : id();
        if (p2 !== parents[0]) parents.push(p2);
      }
    }
    for (const p of parents) if (!waiting.includes(p)) waiting.push(p);
    commits.push(makeCommit(hash, parents, refs));
  }
  return commits;
}

const colors = (name: string) => (name.startsWith('p') ? '#123456' : undefined);

/** The payload MainPanel posts for these commits. */
function payload(commits: Commit[], bundle: boolean, hasMore = true): CommitGraphData {
  const layout = buildFullGraph(commits, [], colors, { bundleIdleLanes: bundle });
  return { commits, graph: [], ...layout, hasMore, currentLimit: commits.length };
}

describe('GraphLayout (laid out page by page)', () => {
  for (const bundle of [false, true]) {
    it(`gives the one-shot layout after every page, and never changes an earlier result (bundling ${bundle ? 'on' : 'off'})`, () => {
      for (let seed = 1; seed <= 40; seed++) {
        const all = randomHistory(seed, 300);
        const r = rng(seed * 104729);
        const layout = new GraphLayout(colors);
        const earlier: Array<{ result: unknown; json: string }> = [];
        let rows = 0;
        while (rows < all.length) {
          const page = all.slice(rows, rows + 1 + Math.floor(r() * 50));
          layout.push(page);
          rows += page.length;
          const result = layout.result(all.slice(0, rows), [], { bundleIdleLanes: bundle });
          expect(JSON.stringify(result), `seed ${seed}, ${rows} rows`)
            .toBe(JSON.stringify(buildFullGraph(all.slice(0, rows), [], colors, { bundleIdleLanes: bundle })));
          earlier.push({ result, json: JSON.stringify(result) });
        }
        for (const e of earlier) expect(JSON.stringify(e.result)).toBe(e.json);
      }
    });
  }
});

describe('diffGraph / applyGraphAppend', () => {
  for (const bundle of [false, true]) {
    it(`an appended page applied to the old payload gives the new one exactly (bundling ${bundle ? 'on' : 'off'})`, () => {
      let deltas = 0;
      let squeezedSeeds = 0;
      let maxReach = 0;
      for (let seed = 1; seed <= 60; seed++) {
        const all = randomHistory(seed, 400);
        const r = rng(seed * 7919);
        let rows = 20 + Math.floor(r() * 150);
        let prev = payload(all.slice(0, rows), bundle);
        if (bundle && JSON.stringify(payload(all, true).dots) !== JSON.stringify(payload(all, false).dots)) squeezedSeeds++;
        while (rows < all.length) {
          rows = Math.min(all.length, rows + 1 + Math.floor(r() * 60));
          const next = payload(all.slice(0, rows), bundle, rows < all.length);
          const delta = diffGraph(prev, next, 1, 2);
          if (delta) {
            deltas++;
            maxReach = Math.max(maxReach, prev.commits.length - delta.fromRow);
            const applied = applyGraphAppend(prev, delta);
            expect(applied, `seed ${seed}, ${rows} rows`).toEqual({ ...next, version: 2 });
            // Rows above fromRow are kept, not resent.
            expect(delta.commits.length).toBe(rows - delta.fromRow);
          }
          prev = next;
        }
      }
      // ...and the histories really squeeze lines, and changes reach above the old bottom row.
      if (bundle) expect(squeezedSeeds).toBeGreaterThan(30);
      expect(maxReach).toBeGreaterThan(1);
      // The property is only worth something if most appends were deltas.
      expect(deltas).toBeGreaterThan(150);
    });
  }

  it('a page adds only its rows and the line tails reaching them', () => {
    const all = randomHistory(3, 1050);
    const prev = payload(all.slice(0, 1000), true);
    const next = payload(all.slice(0, 1050), true);
    const delta = diffGraph(prev, next, 1, 2)!;
    expect(delta).not.toBeNull();
    expect(delta.fromRow).toBeGreaterThan(900);
    expect(JSON.stringify(delta).length).toBeLessThan(JSON.stringify(next).length / 5);
  });

  it('is null when the view changed or the top moved', () => {
    const all = randomHistory(5, 300);
    const prev = payload(all.slice(0, 200), false);
    expect(diffGraph(prev, { ...payload(all.slice(0, 250), false), remoteFilter: ['origin'] }, 1, 2)).toBeNull();
    // A new commit on top shifts every row.
    expect(diffGraph(prev, payload([makeCommit('new', [all[0].hash], []), ...all.slice(0, 250)], false), 1, 2)).toBeNull();
    // Fewer rows.
    expect(diffGraph(prev, payload(all.slice(0, 100), false), 1, 2)).toBeNull();
  });
});
