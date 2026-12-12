// Which graph line the pointer is on, and whose line it is. The canvas takes
// no pointer events, so the sidebar graph hit-tests its lines from the same
// path data it draws (scene.ts), flattened into polylines. Pure, so it is
// tested directly.
import type { Commit, GraphDotData, GraphPathData, Ref } from '../types';

type Point = readonly [number, number];

/** Segments per curve when flattening: plenty for lines a row or two tall. */
const CURVE_STEPS = 12;

/** The polyline of SVG path data made of M, L, Q and C commands (absolute), as buildPathD/buildLinkD write it. */
export function flattenPathD(d: string): Point[] {
  const tokens = d.match(/[MLQC]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
  const out: Point[] = [];
  let i = 0;
  let cmd = '';
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[MLQC]$/i.test(tokens[i])) cmd = tokens[i++].toUpperCase();
    const last = out[out.length - 1];
    if (cmd === 'M' || cmd === 'L') {
      out.push([num(), num()]);
    } else if (cmd === 'Q') {
      const cx = num(), cy = num(), ex = num(), ey = num();
      if (!last) { out.push([ex, ey]); continue; }
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS, u = 1 - t;
        out.push([u * u * last[0] + 2 * u * t * cx + t * t * ex, u * u * last[1] + 2 * u * t * cy + t * t * ey]);
      }
    } else if (cmd === 'C') {
      const c1x = num(), c1y = num(), c2x = num(), c2y = num(), ex = num(), ey = num();
      if (!last) { out.push([ex, ey]); continue; }
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS, u = 1 - t;
        out.push([
          u * u * u * last[0] + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
          u * u * u * last[1] + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey,
        ]);
      }
    } else {
      break; // not path data we write
    }
  }
  return out;
}

/** Distance from (x, y) to the polyline (Infinity when it is empty). */
export function distanceToPolyline(poly: readonly Point[], x: number, y: number): number {
  if (poly.length === 1) return Math.hypot(x - poly[0][0], y - poly[0][1]);
  let best = Infinity;
  for (let k = 1; k < poly.length; k++) {
    const [ax, ay] = poly[k - 1], [bx, by] = poly[k];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}

/**
 * The lane x (builder units) a path is at, at graph y (rows): where it runs
 * straight down or has a point. Null outside it or mid-bend.
 */
export function pathXAt(points: GraphPathData['points'], y: number): number | null {
  const n = points.length;
  if (n === 0 || y < points[0].y || y > points[n - 1].y) return null;
  // Points go down strictly (the builder only adds lower ones).
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].y <= y) lo = mid; else hi = mid;
  }
  if (points[lo].y === y) return points[lo].x;
  if (points[hi].y === y) return points[hi].x;
  return points[lo].x === points[hi].x ? points[lo].x : null;
}

/** Whether the commit at a dot is one of the path's own (the line runs through it in its colour). */
export function pathOwnsDot(path: GraphPathData, dot: GraphDotData): boolean {
  if (dot.color !== path.color) return false;
  const x = pathXAt(path.points, dot.center.y);
  return x !== null && Math.abs(x - dot.center.x) < 0.5;
}

/** The branch a commit's labels name, the checked-out one first, then local, then remote. */
export function branchRefOf(commit: Commit | undefined): Ref | null {
  if (!commit) return null;
  return commit.refs.find(r => r.type === 'head')
    ?? commit.refs.find(r => r.type === 'branch')
    ?? commit.refs.find(r => r.type === 'remote-branch')
    ?? null;
}

/** The branch a merge commit's default message names (git, GitHub, GitLab), or null. */
export function mergedBranchName(subject: string): string | null {
  const m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject)
    ?? /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject);
  return m ? m[1] : null;
}

export interface LineOwner {
  /** Row of the commit whose branch names the line (-1 when none does). */
  row: number;
  /** That branch. */
  ref: Ref | null;
  /** No branch names it, but the merge it came in by does: that branch name and the merge's row. */
  merged: { name: string; row: number } | null;
}

/**
 * Whose line a path is: the first of its own commits from the top that a
 * branch points at. A line no branch points at any more (a merged branch that
 * was deleted) is named by the merge that brought it in, if its message says.
 */
export function lineOwner(path: GraphPathData, dots: readonly GraphDotData[], commits: readonly (Commit | undefined)[]): LineOwner {
  const points = path.points;
  const none: LineOwner = { row: -1, ref: null, merged: null };
  if (points.length === 0) return none;
  // Dot i sits at y = i + 0.5.
  const first = Math.max(0, Math.floor(points[0].y));
  const last = Math.min(dots.length - 1, Math.floor(points[points.length - 1].y));
  for (let r = first; r <= last; r++) {
    const dot = dots[r];
    if (!dot || !pathOwnsDot(path, dot)) continue;
    const ref = branchRefOf(commits[r]);
    if (ref) return { row: r, ref, merged: null };
  }
  // A line that starts at another line's merge commit came in through that merge.
  const mergeDot = dots[first];
  const merge = commits[first];
  if (mergeDot && merge && merge.parents.length > 1 && !pathOwnsDot(path, mergeDot)) {
    const name = mergedBranchName(merge.subject);
    if (name) return { row: -1, ref: null, merged: { name, row: first } };
  }
  return none;
}
