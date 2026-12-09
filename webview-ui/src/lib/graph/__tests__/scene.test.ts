import { describe, it, expect } from 'vitest';
import {
  BG_COLOR, UNREACHABLE_COLOR, UNREACHABLE_DASH, buildLinkD, buildPathD, buildScene,
  type AvatarOp, type CircleOp, type GraphGeometry, type SceneInput, type StrokeOp,
} from '../scene';
import type { Commit, GraphDotData } from '../../types';

const geo = (style: 'rounded' | 'angular' = 'rounded'): GraphGeometry => ({ laneX: x => x * 2, rowHeight: 10, style });
const palette = ['#a00', '#0a0', '#00a'];

function commit(hash: string, name = 'Ann Lee', email = 'ann@x.com'): Commit {
  return {
    hash, abbreviatedHash: hash.slice(0, 7),
    author: { name, email, date: '2024-01-01T00:00:00Z' },
    committer: { name, email, date: '2024-01-01T00:00:00Z' },
    subject: hash, parents: [], refs: [],
  };
}

function dot(y: number, extra: Partial<GraphDotData> = {}): GraphDotData {
  return { center: { x: 5, y: y + 0.5 }, color: 1, type: 'default', ...extra } as GraphDotData;
}

function scene(input: Partial<SceneInput>) {
  return buildScene({ geo: geo(), palette, paths: [], links: [], wipLinkD: '', dots: [], commits: [], avatars: null, ...input });
}

describe('buildPathD', () => {
  it('scales builder coordinates and is empty for fewer than two points', () => {
    expect(buildPathD([{ x: 1, y: 0 }], geo())).toBe('');
    expect(buildPathD([{ x: 1, y: 0 }, { x: 1, y: 2 }], geo())).toBe('M 2 0 L 2 20');
  });

  it('bends right with a quadratic and left with an S-curve mid-path (rounded)', () => {
    expect(buildPathD([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 2 }, { x: 0, y: 3 }], geo()))
      .toBe('M 0 0 Q 2 0, 2 10 C 2 19, 0 11, 0 20 L 0 30');
  });

  it('draws elbows when angular, and eased bundle steps halfway', () => {
    expect(buildPathD([{ x: 0, y: 0 }, { x: 1, y: 1 }], geo('angular'))).toBe('M 0 0 L 2 0 L 2 10');
    expect(buildPathD([{ x: 0, y: 0 }, { x: 1, y: 1, ease: true }], geo())).toBe('M 0 0 C 0 5, 2 5, 2 10');
  });
});

describe('buildLinkD', () => {
  const link = { start: { x: 0, y: 0 }, control: { x: 1, y: 0 }, end: { x: 1, y: 1 }, color: 0 };
  it('bends at the control point', () => {
    expect(buildLinkD(link, geo())).toBe('M 0 0 Q 2 0, 2 10');
    expect(buildLinkD(link, geo('angular'))).toBe('M 0 0 L 2 0 L 2 10');
  });
});

describe('buildScene', () => {
  it('draws paths and links as a faint glow under the line, in the palette colour or the override', () => {
    const ops = scene({
      paths: [{ d: 'M 0 0 L 0 10', color: 4 }, { d: '', color: 0 }],
      links: [{ start: { x: 0, y: 0 }, control: { x: 1, y: 0 }, end: { x: 1, y: 1 }, color: 0, colorOverride: '#fff' }],
    }) as StrokeOp[];
    expect(ops.map(o => [o.d, o.color, o.width, o.alpha])).toEqual([
      ['M 0 0 L 0 10', '#0a0', 5, 0.07],
      ['M 0 0 L 0 10', '#0a0', 2, 0.85],
      ['M 0 0 Q 2 0, 2 10', '#fff', 5, 0.07],
      ['M 0 0 Q 2 0, 2 10', '#fff', 2, 0.85],
    ]);
    expect(ops.every(o => o.cap === 'round' && o.dash === null)).toBe(true);
  });

  it('draws reflog-only lines gray with no glow, and the Working Changes link dashed', () => {
    const ops = scene({ paths: [{ d: 'M 0 0', color: 0, unreachable: true }], wipLinkD: 'M 1 1 L 1 2' }) as StrokeOp[];
    expect(ops).toEqual([
      { kind: 'stroke', d: 'M 0 0', color: UNREACHABLE_COLOR, width: 2, alpha: 0.85, cap: 'round', dash: null },
      { kind: 'stroke', d: 'M 1 1 L 1 2', color: UNREACHABLE_COLOR, width: 1.5, alpha: 1, cap: 'butt', dash: UNREACHABLE_DASH, wip: true },
    ]);
  });

  it('draws plain nodes by type, after the lines', () => {
    const ops = scene({
      paths: [{ d: 'M 0 0', color: 0 }],
      dots: [dot(0, { type: 'head' }), dot(1, { type: 'merge' }), dot(2), dot(3, { unreachable: true })],
      commits: [commit('a'), commit('b'), commit('c'), commit('d')],
    });
    expect(ops.slice(0, 2).every(o => o.kind === 'stroke')).toBe(true);
    const circles = ops.slice(2) as CircleOp[];
    expect(circles.map(c => [c.y, c.r, c.fill, c.stroke, c.width, c.dash])).toEqual([
      [5, 5, BG_COLOR, '#0a0', 2, null],
      [15, 4, BG_COLOR, '#0a0', 1.5, null],
      [15, 2, '#0a0', null, 0, null],
      [25, 4, '#0a0', null, 0, null],
      [35, 5, BG_COLOR, UNREACHABLE_COLOR, 1.5, UNREACHABLE_DASH],
    ]);
    expect(circles.every(c => c.x === 10)).toBe(true);
  });

  it('draws the Working Changes node as a dashed ring, smaller than an avatar', () => {
    const wip = commit('UNCOMMITTED');
    expect(scene({ dots: [dot(0)], commits: [wip] })).toMatchObject([{ kind: 'circle', r: 5, dash: UNREACHABLE_DASH }]);
    const withAvatars = scene({ dots: [dot(0)], commits: [wip], avatars: { r: 8, picture: () => null } });
    expect(withAvatars).toMatchObject([{ kind: 'circle', r: 6, fill: BG_COLOR, stroke: UNREACHABLE_COLOR }]);
  });

  it('draws avatar nodes with initials, the picture, a thicker ring on HEAD and faded reflog-only ones', () => {
    const asked: string[] = [];
    const ops = scene({
      dots: [dot(0, { type: 'head' }), dot(1, { unreachable: true })],
      commits: [commit('a', 'Ann Lee', 'ann@x.com'), commit('b', 'Bo', 'bo@x.com')],
      avatars: { r: 8, picture: email => { asked.push(email); return email === 'ann@x.com' ? 'data:image/png;base64,AA' : null; } },
    }) as AvatarOp[];
    expect(asked).toEqual(['ann@x.com', 'bo@x.com']);
    expect(ops.map(o => [o.initials, o.picture, o.ringWidth, o.faded, o.dash, o.color])).toEqual([
      ['AL', 'data:image/png;base64,AA', 2.25, false, null, '#0a0'],
      ['BO', null, 1.5, true, UNREACHABLE_DASH, UNREACHABLE_COLOR],
    ]);
    expect(ops[0]).toMatchObject({ x: 10, y: 5, r: 8 });
    expect(ops[0].fontSize).toBeGreaterThan(0);
  });
});
