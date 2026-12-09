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
  paths: ReadonlyArray<{ d: string; color: number; colorOverride?: string; unreachable?: boolean }>;
  links: ReadonlyArray<GraphLinkData>;
  /** The Working Changes → HEAD line ('' when there is none). */
  wipLinkD: string;
  /** On-screen dots and the commit of each (same index). */
  dots: ReadonlyArray<GraphDotData>;
  commits: ReadonlyArray<Commit | undefined>;
  /** Avatar nodes (null: plain dots). `picture` may request the image. */
  avatars: { r: number; picture(email: string): string | null } | null;
}

const glowAndLine = (ops: SceneOp[], d: string, color: string) => {
  ops.push({ kind: 'stroke', d, color, width: 5, alpha: 0.07, cap: 'round', dash: null });
  ops.push({ kind: 'stroke', d, color, width: 2, alpha: 0.85, cap: 'round', dash: null });
};

/** The draw list, back to front: paths, links, the Working Changes line, nodes. */
export function buildScene(input: SceneInput): SceneOp[] {
  const { geo, palette, avatars } = input;
  const ops: SceneOp[] = [];

  for (const path of input.paths) {
    if (!path.d) continue;
    if (path.unreachable) ops.push({ kind: 'stroke', d: path.d, color: UNREACHABLE_COLOR, width: 2, alpha: 0.85, cap: 'round', dash: null });
    else glowAndLine(ops, path.d, resolveGraphColor(palette, path.color, path.colorOverride));
  }

  for (const link of input.links) {
    const d = buildLinkD(link, geo);
    if (link.unreachable) ops.push({ kind: 'stroke', d, color: UNREACHABLE_COLOR, width: 2, alpha: 0.85, cap: 'round', dash: null });
    else glowAndLine(ops, d, resolveGraphColor(palette, link.color, link.colorOverride));
  }

  if (input.wipLinkD) {
    ops.push({ kind: 'stroke', d: input.wipLinkD, color: UNREACHABLE_COLOR, width: 1.5, alpha: 1, cap: 'butt', dash: UNREACHABLE_DASH, wip: true });
  }

  input.dots.forEach((dot, i) => {
    const commit = input.commits[i];
    const color = dot.unreachable ? UNREACHABLE_COLOR : resolveGraphColor(palette, dot.color, dot.colorOverride);
    const x = geo.laneX(dot.center.x);
    const y = dot.center.y * geo.rowHeight;
    if (commit?.hash === 'UNCOMMITTED') {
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
  });

  return ops;
}
