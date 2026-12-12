// The graph a webview already has, extended rather than sent again: when a
// new log payload only adds rows below the posted one (Load more), the
// extension sends what changed (diffGraph) and the webview rebuilds the full
// payload from its copy (applyGraphAppend). Exact by construction: applying
// the delta to the posted payload gives the new payload.

import type { Commit } from '../model/git';
import type { CommitGraphData, GraphDotData, GraphLinkData, GraphPathData } from '../model/graph';

/** A path changed in an append: its first `keep` points stay, `points` follow. */
export interface GraphPathTail {
  index: number;
  keep: number;
  points: GraphPathData['points'];
  color: number;
  colorOverride?: string;
  unreachable?: boolean;
}

export interface GraphAppendData {
  /** The payload version this applies to (CommitGraphData.version). */
  base: number;
  version: number;
  /** Rows from here on are replaced: commits, dots and margins. */
  fromRow: number;
  commits: Commit[];
  dots: GraphDotData[];
  commitLeftMargin: number[];
  /** Links from this index on are replaced. */
  fromLink: number;
  links: GraphLinkData[];
  /** Paths kept (the rest dropped) before `paths` are applied; at or past it = a new path. */
  pathCount: number;
  paths: GraphPathTail[];
  hasMore: boolean;
  currentLimit?: number;
}

/** The fields outside the rows: a delta only when they are all unchanged. */
const VIEW_FIELDS = [
  'remoteFilter', 'branches', 'pinnedHash', 'focusBranch', 'authorFilter', 'simplifyGraph',
  'collapsedCount', 'simplifiedCount', 'hiddenHashes', 'graphParents', 'viewOnly',
] as const satisfies ReadonlyArray<keyof CommitGraphData>;

/** Structural equality for the plain JSON-like values of a graph payload. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a).filter(k => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter(k => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/**
 * Equality of two records of scalars and nested records (dots, links), with
 * no allocation: run for every row of the window on each Load more.
 */
function sameRecord(a: object, b: object): boolean {
  const ra = a as Record<string, unknown>, rb = b as Record<string, unknown>;
  let na = 0;
  for (const k in ra) {
    const v = ra[k];
    if (v === undefined) continue;
    na++;
    const w = rb[k];
    if (v === w) continue;
    if (typeof v !== 'object' || typeof w !== 'object' || v === null || w === null || !sameRecord(v, w)) return false;
  }
  let nb = 0;
  for (const k in rb) if (rb[k] !== undefined) nb++;
  return na === nb;
}

const samePoint = (p: GraphPathData['points'][number], q: GraphPathData['points'][number]) =>
  p.x === q.x && p.y === q.y && !p.ease === !q.ease;

/**
 * What turns `prev` into `next`, or null when that isn't mostly new rows
 * below (then send `next` whole). Commits are compared by identity: a
 * window extended in place keeps its commit objects.
 */
export function diffGraph(prev: CommitGraphData, next: CommitGraphData, base: number, version: number): GraphAppendData | null {
  for (const f of VIEW_FIELDS) if (!same(prev[f], next[f])) return null;
  const pc = prev.commits, nc = next.commits;
  const pDots = prev.dots ?? [], nDots = next.dots ?? [];
  const pMargin = prev.commitLeftMargin ?? [], nMargin = next.commitLeftMargin ?? [];
  if (nc.length < pc.length) return null;

  let fromRow = 0;
  const rows = pc.length;
  while (
    fromRow < rows
    && pc[fromRow] === nc[fromRow]
    && pMargin[fromRow] === nMargin[fromRow]
    && sameRecord(pDots[fromRow], nDots[fromRow])
  ) fromRow++;
  // Worth it only when most of the window stays.
  if (fromRow < rows / 2) return null;

  const pLinks = prev.links ?? [], nLinks = next.links ?? [];
  let fromLink = 0;
  const linkEnd = Math.min(pLinks.length, nLinks.length);
  while (fromLink < linkEnd && sameRecord(pLinks[fromLink], nLinks[fromLink])) fromLink++;

  const pPaths = prev.paths ?? [], nPaths = next.paths ?? [];
  // Paths are created top to bottom, so an append only adds to the list.
  if (nPaths.length < pPaths.length) return null;
  const paths: GraphPathTail[] = [];
  for (let i = 0; i < nPaths.length; i++) {
    const n = nPaths[i];
    const p = i < pPaths.length ? pPaths[i] : undefined;
    let keep = 0;
    if (p && p.color === n.color && p.colorOverride === n.colorOverride && !p.unreachable === !n.unreachable) {
      if (p.points === n.points) continue;
      const end = Math.min(p.points.length, n.points.length);
      while (keep < end && samePoint(p.points[keep], n.points[keep])) keep++;
      if (keep === p.points.length && keep === n.points.length) continue;
    }
    const tail: GraphPathTail = { index: i, keep, points: n.points.slice(keep), color: n.color };
    if (n.colorOverride !== undefined) tail.colorOverride = n.colorOverride;
    if (n.unreachable) tail.unreachable = true;
    paths.push(tail);
  }

  const delta: GraphAppendData = {
    base, version, fromRow,
    commits: nc.slice(fromRow),
    dots: nDots.slice(fromRow),
    commitLeftMargin: nMargin.slice(fromRow),
    fromLink,
    links: nLinks.slice(fromLink),
    pathCount: pPaths.length,
    paths,
    hasMore: next.hasMore ?? false,
  };
  if (next.currentLimit !== undefined) delta.currentLimit = next.currentLimit;
  return delta;
}

/** `prev` with `delta` applied: the payload diffGraph was given as `next`. Unchanged paths keep their objects. */
export function applyGraphAppend(prev: CommitGraphData, delta: GraphAppendData): CommitGraphData {
  const paths = (prev.paths ?? []).slice(0, delta.pathCount);
  for (const t of delta.paths) {
    const old = t.index < paths.length ? paths[t.index] : undefined;
    const path: GraphPathData = { points: (old ? old.points.slice(0, t.keep) : []).concat(t.points), color: t.color };
    if (t.colorOverride !== undefined) path.colorOverride = t.colorOverride;
    if (t.unreachable) path.unreachable = true;
    paths[t.index] = path;
  }
  const next: CommitGraphData = {
    ...prev,
    commits: prev.commits.slice(0, delta.fromRow).concat(delta.commits),
    dots: (prev.dots ?? []).slice(0, delta.fromRow).concat(delta.dots),
    commitLeftMargin: (prev.commitLeftMargin ?? []).slice(0, delta.fromRow).concat(delta.commitLeftMargin),
    links: (prev.links ?? []).slice(0, delta.fromLink).concat(delta.links),
    paths,
    hasMore: delta.hasMore,
    version: delta.version,
  };
  if (delta.currentLimit !== undefined) next.currentLimit = delta.currentLimit;
  return next;
}
