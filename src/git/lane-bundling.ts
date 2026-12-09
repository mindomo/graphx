// Squeezes runs of parallel lines that have no commits along a stretch of rows
// ("idle" lanes) closer together, so the commit messages in those rows start
// further left. Lanes with a commit node keep full width (a row either side
// too); the squeezed lines bend in and out over one row. Once squeezed, a line
// stays squeezed past its commits (their avatars are drawn over the
// neighbouring lines), so the lines beside it don't swing out and back.

import type { FullGraphData } from './git-graph-builder';

/** Lane geometry of buildFullGraph: lane k sits at x = LANE0_X + k * UNIT_W. */
const LANE0_X = 10;
const UNIT_W = 12;
/** Space a squeezed lane takes (vs UNIT_W). */
export const BUNDLED_W = 5;
/** Squeeze only this many (or more) neighbouring idle lanes... */
export const MIN_BUNDLE_LANES = 3;
/** ...that stay idle for this many rows, so lines don't narrow and widen every other row. */
export const MIN_BUNDLE_ROWS = 4;
/**
 * A line squeezed on both sides of a stretch of at most this many rows (its
 * commits, or too few idle neighbours) stays squeezed through it. Longer, it
 * is a busy line and gets its room back.
 */
export const MAX_BRIDGE_ROWS = 30;

// Per (row, lane): 0 = no line, IDLE = a line without a commit node, ACTIVE = a commit node.
const IDLE = 1;
const ACTIVE = 2;

const EPS = 1e-6;

/**
 * Returns `graph` with idle parallel lanes squeezed together (a new object;
 * `graph` itself is left as it is). Returns `graph` unchanged when nothing
 * qualifies or its x values are not on buildFullGraph's lane grid.
 */
export function bundleIdleLanes(graph: FullGraphData): FullGraphData {
  const rows = graph.commitLeftMargin.length;
  if (rows === 0) return graph;

  const laneOf = (x: number): number => {
    const k = (x - LANE0_X) / UNIT_W;
    const r = Math.round(k);
    return Math.abs(k - r) < EPS && r >= 0 ? r : -1;
  };

  // Lane count, and a bail-out for anything off the grid.
  let lanes = 0;
  const noteLane = (x: number): boolean => {
    const k = laneOf(x);
    if (k < 0) return false;
    if (k + 1 > lanes) lanes = k + 1;
    return true;
  };
  for (const p of graph.paths) for (const pt of p.points) if (!noteLane(pt.x)) return graph;
  for (const d of graph.dots) if (!noteLane(d.center.x)) return graph;
  for (const l of graph.links) if (!noteLane(l.start.x) || !noteLane(l.end.x)) return graph;
  const marginLane = graph.commitLeftMargin.map(m => laneOf(m - UNIT_W / 2 - 2));
  for (const k of marginLane) if (k < 0) return graph; else if (k + 1 > lanes) lanes = k + 1;
  if (lanes < MIN_BUNDLE_LANES + 1) return graph;

  // Row r is the band y ∈ [r, r + 1]; its commit sits at y = r + 0.5.
  const rowAt = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor(y + EPS)));
  const state = new Uint8Array(rows * lanes);
  const mark = (r: number, k: number, s: number) => {
    if (r < 0 || r >= rows) return;
    const i = r * lanes + k;
    if (state[i] < s) state[i] = s;
  };

  // A lane needs full width only where it has a commit node (an avatar): lines
  // that pass, bend, start, end or take a merge link squeeze fine.
  for (const path of graph.paths) {
    const pts = path.points;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const kp = laneOf(p.x);
      const kq = laneOf(q.x);
      const first = Math.floor(p.y + EPS);
      const last = Math.ceil(q.y - EPS) - 1;
      for (let r = first; r <= last; r++) {
        mark(r, kp, IDLE);
        mark(r, kq, IDLE);
      }
    }
  }
  for (const d of graph.dots) mark(rowAt(d.center.y), laneOf(d.center.x), ACTIVE);

  // Candidates: idle, with no commit node in the lane one row above or below
  // either, so a line is back at full width before it reaches a commit.
  const squeezed = new Uint8Array(rows * lanes);
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < lanes; k++) {
      const i = r * lanes + k;
      if (state[i] !== IDLE) continue;
      if (r > 0 && state[i - lanes] === ACTIVE) continue;
      if (r < rows - 1 && state[i + lanes] === ACTIVE) continue;
      squeezed[i] = 1;
    }
  }

  // Keep runs long enough in both directions, until that settles: dropping a
  // short stretch of one lane can leave its neighbours' group too small.
  for (let pass = 0; pass < 8; pass++) {
    let changed = dropShortColumnRuns(squeezed, rows, lanes);
    changed = dropSmallRowGroups(squeezed, rows, lanes) || changed;
    if (!changed) break;
  }
  bridgeShortGaps(squeezed, state, rows, lanes);

  let any = false;
  for (let i = 0; i < squeezed.length; i++) if (squeezed[i]) { any = true; break; }
  if (!any) return graph;

  // Lane positions per row: neighbours sit (w(a) + w(b)) / 2 apart.
  const xs = new Float64Array(rows * lanes);
  for (let r = 0; r < rows; r++) {
    const base = r * lanes;
    xs[base] = LANE0_X;
    for (let k = 1; k < lanes; k++) {
      const wPrev = squeezed[base + k - 1] ? BUNDLED_W : UNIT_W;
      const w = squeezed[base + k] ? BUNDLED_W : UNIT_W;
      xs[base + k] = xs[base + k - 1] + (wPrev + w) / 2;
    }
  }
  const X = (r: number, k: number) => xs[r * lanes + k];
  // On a boundary between two rows a lane is halfway through any transition
  // (the S-curves are symmetric), so links and bends meeting there line up.
  const mapX = (y: number, k: number): number => {
    const b = Math.round(y);
    if (Math.abs(y - b) < EPS && b > 0 && b < rows) return (X(b - 1, k) + X(b, k)) / 2;
    return X(rowAt(y), k);
  };
  const mapPoint = (pt: { x: number; y: number; ease?: boolean }) => {
    const m: { x: number; y: number; ease?: boolean } = { x: mapX(pt.y, laneOf(pt.x)), y: pt.y };
    if (pt.ease) m.ease = true;
    return m;
  };

  const paths = graph.paths.map(path => {
    const pts = path.points;
    if (pts.length === 0) return path;
    const out: Array<{ x: number; y: number; ease?: boolean }> = [mapPoint(pts[0])];
    const push = (x: number, y: number, ease = false) => {
      const tail = out[out.length - 1];
      if (y <= tail.y + EPS) return;
      // Three points on one vertical: drop the middle one.
      const prev = out[out.length - 2];
      if (prev && Math.abs(prev.x - tail.x) < EPS && Math.abs(tail.x - x) < EPS && !tail.ease) out.pop();
      out.push(ease ? { x, y, ease } : { x, y });
    };
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const k = laneOf(p.x);
      if (k === laneOf(q.x)) {
        // A straight run: follow the lane's position row by row, bending over
        // one row (centre to centre) where it changes.
        const r0 = rowAt(p.y);
        const r1 = rowAt(q.y);
        // Starting on a row boundary (halfway, see mapX): finish the bend into this row.
        if (Math.abs(out[out.length - 1].x - X(r0, k)) > EPS && r0 + 0.5 > p.y + EPS) {
          push(X(r0, k), Math.min(r0 + 0.5, q.y), true);
        }
        for (let r = r0 + 1; r <= r1; r++) {
          if (Math.abs(X(r, k) - X(r - 1, k)) < EPS) continue;
          push(mapX(Math.max(r - 0.5, p.y), k), Math.max(r - 0.5, p.y));
          push(mapX(Math.min(r + 0.5, q.y), k), Math.min(r + 0.5, q.y), true);
        }
      }
      const m = mapPoint(q);
      push(m.x, m.y, m.ease);
    }
    return { ...path, points: out };
  });

  const dots = graph.dots.map(d => ({ ...d, center: mapPoint(d.center) }));
  const links = graph.links.map(l => {
    return {
      ...l,
      start: { x: mapX(l.start.y, laneOf(l.start.x)), y: l.start.y },
      control: { x: mapX(l.control.y, laneOf(l.control.x)), y: l.control.y },
      end: { x: mapX(l.end.y, laneOf(l.end.x)), y: l.end.y },
    };
  });
  // Text starts past every line in the row: a bend spanning several rows has
  // its ends placed with different rows' squeezing, so between them it can
  // lie right of the row's last lane. Its farther end bounds it. Never more
  // than the unsqueezed margin.
  const lineRight = new Float64Array(rows).fill(-Infinity);
  for (const path of paths) {
    const pts = path.points;
    for (let i = 1; i < pts.length; i++) {
      const right = Math.max(pts[i - 1].x, pts[i].x);
      const first = Math.max(0, Math.floor(pts[i - 1].y + EPS));
      const last = Math.min(rows - 1, Math.ceil(pts[i].y - EPS) - 1);
      for (let r = first; r <= last; r++) if (right > lineRight[r]) lineRight[r] = right;
    }
  }
  // A commit on a squeezed line still needs an avatar's room before the text.
  const dotRight = new Float64Array(rows).fill(-Infinity);
  for (const d of dots) {
    const r = rowAt(d.center.y);
    dotRight[r] = Math.max(dotRight[r], d.center.x + UNIT_W / 2 + 2);
  }
  const commitLeftMargin = marginLane.map((k, r) => {
    const w = squeezed[r * lanes + k] ? BUNDLED_W : UNIT_W;
    const margin = Math.max(X(r, k) + w / 2 + 2, lineRight[r] + BUNDLED_W / 2 + 2, dotRight[r]);
    return Math.min(margin, graph.commitLeftMargin[r]);
  });

  return { paths, links, dots, commitLeftMargin };
}

/** Un-squeezes a lane's squeezed stretches shorter than MIN_BUNDLE_ROWS. */
function dropShortColumnRuns(squeezed: Uint8Array, rows: number, lanes: number): boolean {
  let changed = false;
  for (let k = 0; k < lanes; k++) {
    let start = -1;
    for (let r = 0; r <= rows; r++) {
      const on = r < rows && squeezed[r * lanes + k] === 1;
      if (on && start < 0) start = r;
      if (!on && start >= 0) {
        if (r - start < MIN_BUNDLE_ROWS) {
          for (let j = start; j < r; j++) squeezed[j * lanes + k] = 0;
          changed = true;
        }
        start = -1;
      }
    }
  }
  return changed;
}

/**
 * Squeezes a lane across a gap of up to MAX_BRIDGE_ROWS rows between two of its
 * squeezed stretches, where its line runs all the way through.
 */
function bridgeShortGaps(squeezed: Uint8Array, state: Uint8Array, rows: number, lanes: number): void {
  for (let k = 0; k < lanes; k++) {
    let lastOn = -1;
    for (let r = 0; r < rows; r++) {
      const i = r * lanes + k;
      if (state[i] === 0) { lastOn = -1; continue; }
      if (!squeezed[i]) continue;
      if (lastOn >= 0 && r - lastOn - 1 <= MAX_BRIDGE_ROWS) {
        for (let j = lastOn + 1; j < r; j++) squeezed[j * lanes + k] = 1;
      }
      lastOn = r;
    }
  }
}

/** Un-squeezes groups of fewer than MIN_BUNDLE_LANES neighbouring lanes in a row. */
function dropSmallRowGroups(squeezed: Uint8Array, rows: number, lanes: number): boolean {
  let changed = false;
  for (let r = 0; r < rows; r++) {
    const base = r * lanes;
    let start = -1;
    for (let k = 0; k <= lanes; k++) {
      const on = k < lanes && squeezed[base + k] === 1;
      if (on && start < 0) start = k;
      if (!on && start >= 0) {
        if (k - start < MIN_BUNDLE_LANES) {
          for (let j = start; j < k; j++) squeezed[base + j] = 0;
          changed = true;
        }
        start = -1;
      }
    }
  }
  return changed;
}
