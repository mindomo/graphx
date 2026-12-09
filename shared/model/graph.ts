// The commit graph as the extension host lays it out (git/git-graph-builder.ts)
// and the webview draws it. Types only.

import type { Commit } from './git';

/** A foldable row: whether its hidden commits are folded away. */
export type FoldState = 'collapsed' | 'expanded';
/**
 * What folding a commit hides:
 * - `merge`: the commits a merge brought in (its non-first parents' side);
 * - `branch`: a branch tip's own commits (every parent's side), down to where
 *   they join a line that stays visible.
 */
export type FoldKind = 'merge' | 'branch';

/** Legacy per-commit node (unused by the renderer; kept until Phase 9 removes it). */
export interface GraphNode {
  commit: string;
  column: number;
  color: string;
  parents: ParentConnection[];
}

export interface ParentConnection {
  hash: string;
  column: number;
  color: string;
  /** Intermediate column positions between child and parent rows (for rail shifts) */
  waypoints?: Array<{ row: number; column: number }>;
}

export interface GraphPathData {
  /** `ease`: the segment into this point is a lane-squeeze transition (lane-bundling.ts), drawn as a symmetric S-curve. */
  points: Array<{ x: number; y: number; ease?: boolean }>;
  color: number;
  colorOverride?: string;
  /** Reflog-only segment (#64): drawn as a gray line. */
  unreachable?: boolean;
}

export interface GraphLinkData {
  start: { x: number; y: number };
  control: { x: number; y: number };
  end: { x: number; y: number };
  color: number;
  colorOverride?: string;
  /** Leaves a reflog-only commit (#64). */
  unreachable?: boolean;
}

export interface GraphDotData {
  center: { x: number; y: number };
  color: number;
  colorOverride?: string;
  type: 'default' | 'head' | 'merge';
  localOnly: boolean;
  remoteTip: boolean;
  /** Set on merges and branch tips that can be folded. */
  fold?: FoldState;
  /** What folding it hides (set with fold). */
  foldKind?: FoldKind;
  /** Reflog-only commit (#64): drawn as a dashed hollow gray node. */
  unreachable?: boolean;
}

export interface CommitGraphData {
  commits: Commit[];
  graph: GraphNode[];
  paths?: GraphPathData[];
  links?: GraphLinkData[];
  dots?: GraphDotData[];
  commitLeftMargin?: number[];
  hasMore?: boolean;
  currentLimit?: number;
  remoteFilter?: string[];
  branches?: string[];
  /** Full hash of the commit the graph is pinned to (reflog "Show in Graph" on
   *  a commit outside the loaded window). Absent on normal log payloads, which
   *  tells the webview to clear any pin. */
  pinnedHash?: string;
  /** The graph shows only this branch (a full ref) until Back; see getLog's `focusBranch`. */
  focusBranch?: string;
  /** Simplify (#95) is on for this payload. */
  simplifyGraph?: boolean;
  /** Collapsed merge hash -> number of commits hidden under it. */
  collapsedCount?: Record<string, number>;
  /** Kept commit hash -> number of Simplify-hidden commits beneath it. */
  simplifiedCount?: Record<string, number>;
  /** Loaded commits hidden by Simplify or a collapsed merge. */
  hiddenHashes?: string[];
  /** Visible commit -> parents rewired across hidden commits (graph topology
   *  only; `commits` keep their real parents). Only rewired commits appear. */
  graphParents?: Record<string, string[]>;
  /** A re-render of the loaded log after a view toggle, not a reply to a
   *  getLog/refresh: leaves the webview's loading flags alone. */
  viewOnly?: boolean;
  /** Which log payload this is (per graph host): a getLog naming it as
   *  `have` may be answered with a `logAppend` against it. */
  version?: number;
}
