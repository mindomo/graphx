// The commit graph's lane layer as a list of draw operations: the visible
// paths, merge links and commit nodes with their colours resolved. Pure (no
// DOM), so it is tested directly; `paint.ts` draws it onto the canvas.
import type { Commit, GraphDotData, GraphLinkData, GraphStyle } from '../types';
import { resolveGraphColor } from '../utils/graph-color';
import { fitInitials, initials } from '../utils/initials';

/** Reflog-only commits (#64): gray rails and dashed gray rings. */
export const UNREACHABLE_COLOR = '#888888';
export const UNREACHABLE_DASH = [3, 2];
/** Theme colours, resolved by the painter (a canvas can't read CSS variables). */
export const BG_COLOR = 'var(--bg-primary, #1e1e1e)';
export const FG_COLOR = 'var(--vscode-foreground, #ccc)';
/** Commits to pull (on the upstream, not on the branch) and to push. */
export const INCOMING_COLOR = 'var(--graph-incoming, #75beff)';
export const OUTGOING_COLOR = 'var(--graph-outgoing, #e8a33d)';
/** The incoming (upstream-only) part of a lane. */
export const INCOMING_DASH = [4, 3];
/** Alpha of what a highlighted lane dims. */
export const DIMMED_ALPHA = 0.22;
/** Alpha of commits merged in from elsewhere (the sidebar's This branch scope). */
export const MERGED_ALPHA = 0.5;

/** Builder coordinates → pixels. */
export interface GraphGeometry {
  /** Builder x (lanes, margins) → pixels from the graph's left edge. */
  laneX(col: number): number;
  rowHeight: number;
  style: GraphStyle;
}

export interface StrokeOp {
  kind: 'stroke';
  /** SVG path data (the canvas parses it with Path2D). */
  d: string;
  color: string;
  width: number;
  alpha: number;
  cap: CanvasLineCap;
  dash: number[] | null;
  /** Set on the dashed Working Changes → HEAD line. */
  wip?: true;
  /** Graph y (px) above which the line is drawn dashed (INCOMING_DASH), solid below. */
  dashUntil?: number;
}

export interface CircleOp {
  kind: 'circle';
  x: number;
  y: number;
  r: number;
  fill: string | null;
  stroke: string | null;
  width: number;
  dash: number[] | null;
  /** 1 when absent. */
  alpha?: number;
}

/** An author's picture as the commit node: initials on a tinted disc under
 *  the picture (clipped to a circle), in a ring of the lane colour. */
export interface AvatarOp {
  kind: 'avatar';
  x: number;
  y: number;
  r: number;
  color: string;
  ringWidth: number;
  dash: number[] | null;
  /** Reflog-only: drawn faded and gray. */
  faded: boolean;
  initials: string;
  fontSize: number;
  /** Image URL, null while pending or when the person has none. */
  picture: string | null;
}

export type SceneOp = StrokeOp | CircleOp | AvatarOp;

/**
 * SVG path data for a lane path. Rounded (default) mirrors SourceGit's
 * DrawCurves rendering (Q/C beziers); angular draws straight lines with
 * right-angled elbows.
 */
export function buildPathD(points: ReadonlyArray<{ x: number; y: number; ease?: boolean }>, geo: GraphGeometry): string {
  if (points.length < 2) return '';
  const { laneX, rowHeight, style } = geo;
  const parts: string[] = [];
  let last = { x: laneX(points[0].x), y: points[0].y * rowHeight };
  parts.push(`M ${last.x} ${last.y}`);

  for (let i = 1; i < points.length; i++) {
    const cur = { x: laneX(points[i].x), y: points[i].y * rowHeight };

    if (points[i].ease && cur.x !== last.x) {
      // A squeezed bundle of idle lines narrowing or widening (lane-bundling.ts):
      // symmetric either way, so it is exactly halfway at the row boundary.
      const midY = (last.y + cur.y) / 2;
      parts.push(style === 'angular'
        ? `L ${last.x} ${midY} L ${cur.x} ${midY} L ${cur.x} ${cur.y}`
        : `C ${last.x} ${midY}, ${cur.x} ${midY}, ${cur.x} ${cur.y}`);
    } else if (style === 'angular') {
      // Elbows sit where the rounded curves bend, so both styles trace the
      // same route: right turns at the start row, a final left turn at the
      // end row (vertical first, so it never runs along the target lane's
      // line), and a mid-path lane shift as a step between the two rows.
      if (cur.x > last.x) {
        parts.push(`L ${cur.x} ${last.y} L ${cur.x} ${cur.y}`);
      } else if (cur.x < last.x) {
        if (i < points.length - 1) {
          const midY = (last.y + cur.y) / 2;
          parts.push(`L ${last.x} ${midY} L ${cur.x} ${midY} L ${cur.x} ${cur.y}`);
        } else {
          parts.push(`L ${last.x} ${cur.y} L ${cur.x} ${cur.y}`);
        }
      } else {
        parts.push(`L ${cur.x} ${cur.y}`);
      }
    } else if (cur.x > last.x) {
      // Going right: QuadraticBezier with control at (cur.x, last.y)
      parts.push(`Q ${cur.x} ${last.y}, ${cur.x} ${cur.y}`);
    } else if (cur.x < last.x) {
      if (i < points.length - 1) {
        // Middle: CubicBezier S-curve
        const midY = (last.y + cur.y) / 2;
        parts.push(`C ${last.x} ${midY + 4}, ${cur.x} ${midY - 4}, ${cur.x} ${cur.y}`);
      } else {
        // Last: QuadraticBezier with control at (last.x, cur.y)
        parts.push(`Q ${last.x} ${cur.y}, ${cur.x} ${cur.y}`);
      }
    } else {
      parts.push(`L ${cur.x} ${cur.y}`);
    }

    last = cur;
  }

  return parts.join(' ');
}

/** SVG path data for a merge link (a bend at its control point). */
export function buildLinkD(link: GraphLinkData, geo: GraphGeometry): string {
  const { laneX, rowHeight } = geo;
  const sx = laneX(link.start.x), sy = link.start.y * rowHeight;
  const cx = laneX(link.control.x), cy = link.control.y * rowHeight;
  const ex = laneX(link.end.x), ey = link.end.y * rowHeight;
  return geo.style === 'angular'
    ? `M ${sx} ${sy} L ${cx} ${cy} L ${ex} ${ey}`
    : `M ${sx} ${sy} Q ${cx} ${cy}, ${ex} ${ey}`;
}

export interface SceneInput {
  geo: GraphGeometry;
  palette: string[];
  /** On-screen paths, in draw order, with their path data. */
  paths: ReadonlyArray<{
    d: string; color: number; colorOverride?: string; unreachable?: boolean;
    /** Graph y (px) above which it is an incoming line (dashed). */
    dashUntil?: number;
    /** Merged in from elsewhere: faded. */
    faded?: boolean;
  }>;
  links: ReadonlyArray<GraphLinkData>;
  /** The Working Changes → HEAD line ('' when there is none). */
  wipLinkD: string;
  /** On-screen dots and the commit of each (same index). */
  dots: ReadonlyArray<GraphDotData>;
  commits: ReadonlyArray<Commit | undefined>;
  /** Avatar nodes (null: plain dots). `picture` may request the image. */
  avatars: { r: number; picture(email: string): string | null } | null;
  /** Per dot (same index): to pull, to push, or merged in from elsewhere (drawn faded). */
  nodeStates?: ReadonlyArray<NodeState | undefined>;
  /** A lane lit up (a label is hovered): its colour stays, the rest dims; `dot` (an index into `dots`) gets a ring. */
  highlight?: { color: string; dot: number } | null;
}

export type NodeState = 'in' | 'out' | 'merged';

/** A small arrow inside an incoming/outgoing node. */
function arrowD(x: number, y: number, dir: 'up' | 'down'): string {
  const s = dir === 'down' ? 1 : -1;
  const tip = y + 3 * s, tail = y - 3.2 * s, wing = tip - 2.6 * s;
  return `M ${x} ${tail} L ${x} ${tip} M ${x - 2.6} ${wing} L ${x} ${tip} L ${x + 2.6} ${wing}`;
}

const glowAndLine = (ops: SceneOp[], d: string, color: string, alpha = 1, lit = false, dashUntil?: number) => {
  ops.push({ kind: 'stroke', d, color, width: lit ? 7 : 5, alpha: (lit ? 0.22 : 0.07) * alpha, cap: 'round', dash: null });
  const line: StrokeOp = { kind: 'stroke', d, color, width: lit ? 2.5 : 2, alpha: 0.85 * alpha, cap: 'round', dash: null };
  if (dashUntil !== undefined) line.dashUntil = dashUntil;
  ops.push(line);
};

/** The draw list, back to front: paths, links, the Working Changes line, nodes. */
export function buildScene(input: SceneInput): SceneOp[] {
  const { geo, palette, avatars } = input;
  const ops: SceneOp[] = [];
  const hl = input.highlight ?? null;
  // With a lane lit up, everything in another colour dims.
  const laneAlpha = (color: string) => (hl && color !== hl.color ? DIMMED_ALPHA : 1);

  for (const path of input.paths) {
    if (!path.d) continue;
    if (path.unreachable) ops.push({ kind: 'stroke', d: path.d, color: UNREACHABLE_COLOR, width: 2, alpha: 0.85 * (hl ? DIMMED_ALPHA : 1), cap: 'round', dash: null });
    else {
      const color = resolveGraphColor(palette, path.color, path.colorOverride);
      glowAndLine(ops, path.d, color, laneAlpha(color) * (path.faded && !hl ? MERGED_ALPHA : 1), hl?.color === color, path.dashUntil);
    }
  }

  for (const link of input.links) {
    const d = buildLinkD(link, geo);
    if (link.unreachable) ops.push({ kind: 'stroke', d, color: UNREACHABLE_COLOR, width: 2, alpha: 0.85 * (hl ? DIMMED_ALPHA : 1), cap: 'round', dash: null });
    else {
      const color = resolveGraphColor(palette, link.color, link.colorOverride);
      glowAndLine(ops, d, color, laneAlpha(color), hl?.color === color);
    }
  }

  if (input.wipLinkD) {
    ops.push({ kind: 'stroke', d: input.wipLinkD, color: UNREACHABLE_COLOR, width: 1.5, alpha: 1, cap: 'butt', dash: UNREACHABLE_DASH, wip: true });
  }

  input.dots.forEach((dot, i) => {
    const commit = input.commits[i];
    const color = dot.unreachable ? UNREACHABLE_COLOR : resolveGraphColor(palette, dot.color, dot.colorOverride);
    const x = geo.laneX(dot.center.x);
    const y = dot.center.y * geo.rowHeight;
    const state = input.nodeStates?.[i];
    const alpha = hl ? laneAlpha(color) : state === 'merged' ? MERGED_ALPHA : 1;
    const from = ops.length;
    if (commit?.hash !== 'UNCOMMITTED' && !avatars && (state === 'out' || state === 'in')) {
      // To push: filled with an up arrow. To pull: hollow with a down arrow.
      const out = state === 'out';
      ops.push({ kind: 'circle', x, y, r: 5.5, fill: out ? OUTGOING_COLOR : BG_COLOR, stroke: out ? null : INCOMING_COLOR, width: 1.5, dash: null });
      ops.push({ kind: 'stroke', d: arrowD(x, y, out ? 'up' : 'down'), color: out ? BG_COLOR : INCOMING_COLOR, width: 1.4, alpha: 1, cap: 'round', dash: null });
    } else if (commit?.hash === 'UNCOMMITTED') {
      ops.push({ kind: 'circle', x, y, r: avatars ? avatars.r - 2 : 5, fill: BG_COLOR, stroke: UNREACHABLE_COLOR, width: 1.5, dash: UNREACHABLE_DASH });
    } else if (avatars && commit) {
      const letters = initials(commit.author.name, commit.author.email);
      ops.push({
        kind: 'avatar', x, y, r: avatars.r, color,
        ringWidth: dot.type === 'head' ? 2.25 : 1.5,
        dash: dot.unreachable ? UNREACHABLE_DASH : null,
        faded: dot.unreachable === true,
        initials: letters,
        fontSize: fitInitials(letters, avatars.r * 1.05, avatars.r * 1.6),
        picture: avatars.picture(commit.author.email),
      });
    } else if (dot.unreachable) {
      ops.push({ kind: 'circle', x, y, r: 5, fill: BG_COLOR, stroke: color, width: 1.5, dash: UNREACHABLE_DASH });
    } else if (dot.type === 'head') {
      ops.push({ kind: 'circle', x, y, r: 5, fill: BG_COLOR, stroke: color, width: 2, dash: null });
    } else if (dot.type === 'merge') {
      ops.push({ kind: 'circle', x, y, r: 4, fill: BG_COLOR, stroke: color, width: 1.5, dash: null });
      ops.push({ kind: 'circle', x, y, r: 2, fill: color, stroke: null, width: 0, dash: null });
    } else {
      ops.push({ kind: 'circle', x, y, r: 4, fill: color, stroke: null, width: 0, dash: null });
    }
    if (alpha !== 1) {
      for (let k = from; k < ops.length; k++) {
        const op = ops[k];
        if (op.kind === 'circle') op.alpha = alpha;
        else if (op.kind === 'stroke') op.alpha *= alpha;
      }
    }
    if (hl && hl.dot === i) {
      ops.push({ kind: 'circle', x, y, r: avatars ? avatars.r + 4 : 8, fill: null, stroke: hl.color, width: 1.5, dash: null });
    }
  });

  return ops;
}
