import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GraphPainter } from '../paint';
import { BG_COLOR, type SceneOp } from '../scene';

// happy-dom has no 2D canvas: a context that records what is drawn, with the
// style in effect at each stroke/fill.
type Call = { op: string; args: unknown[]; style: Record<string, unknown> };

function recordingContext() {
  const calls: Call[] = [];
  const style: Record<string, unknown> = {
    globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
    font: '', textAlign: 'start', textBaseline: 'alphabetic', filter: 'none',
  };
  const stack: Array<Record<string, unknown>> = [];
  let dash: number[] = [];
  const ctx: Record<string, unknown> = {};
  for (const key of Object.keys(style)) {
    Object.defineProperty(ctx, key, { get: () => style[key], set: (v) => { style[key] = v; } });
  }
  const record = (op: string) => (...args: unknown[]) => { calls.push({ op, args, style: { ...style, dash } }); };
  Object.assign(ctx, {
    save: () => { stack.push({ ...style }); },
    restore: () => { Object.assign(style, stack.pop()); },
    setLineDash: (d: number[]) => { dash = d; },
    setTransform: record('setTransform'),
    clearRect: record('clearRect'),
    beginPath: () => {},
    rect: () => {},
    arc: record('arc'),
    clip: record('clip'),
    fill: record('fill'),
    stroke: record('stroke'),
    fillText: record('fillText'),
    drawImage: record('drawImage'),
  });
  return { ctx, calls };
}

class FakePath2D {
  constructor(readonly d: string) {}
}

/** Images complete when the test says so. */
class FakeImage {
  static all: FakeImage[] = [];
  onload: (() => void) | null = null;
  src = '';
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  constructor() { FakeImage.all.push(this); }
  load(w: number, h: number) {
    this.complete = true;
    this.naturalWidth = w;
    this.naturalHeight = h;
    this.onload?.();
  }
}

let rec: ReturnType<typeof recordingContext>;
let canvas: HTMLCanvasElement;

beforeEach(() => {
  rec = recordingContext();
  canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  vi.spyOn(canvas, 'getContext').mockReturnValue(rec.ctx as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('Path2D', FakePath2D);
  vi.stubGlobal('Image', FakeImage);
  FakeImage.all = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  canvas.remove();
});

const frame = { width: 100, height: 50, top: 300, dpr: 2 };
const stroke = (d: string, extra: Partial<SceneOp> = {}): SceneOp =>
  ({ kind: 'stroke', d, color: '#f00', width: 2, alpha: 0.85, cap: 'round', dash: null, ...extra }) as SceneOp;

describe('GraphPainter', () => {
  it('sizes the canvas in device pixels and draws the window in graph coordinates', () => {
    new GraphPainter(canvas, () => {}).paint([], frame);
    expect([canvas.width, canvas.height]).toEqual([200, 100]);
    const transforms = rec.calls.filter(c => c.op === 'setTransform').map(c => c.args);
    // Cleared unscaled, then drawn scaled with the window's top at the canvas top.
    expect(transforms).toEqual([[1, 0, 0, 1, 0, 0], [2, 0, 0, 2, 0, -600]]);
    expect(rec.calls.find(c => c.op === 'clearRect')?.args).toEqual([0, 0, 200, 100]);
  });

  it('strokes each path with its style, parsing the same path data once', () => {
    const painter = new GraphPainter(canvas, () => {});
    const ops = [stroke('M 0 0 L 0 10'), stroke('M 1 1', { color: '#0f0', width: 1.5, alpha: 1, cap: 'butt', dash: [3, 2] })];
    painter.paint(ops, frame);
    painter.paint(ops, frame);
    const strokes = rec.calls.filter(c => c.op === 'stroke');
    expect(strokes.map(c => [(c.args[0] as FakePath2D).d, c.style.strokeStyle, c.style.lineWidth, c.style.globalAlpha, c.style.lineCap, c.style.dash, c.style.lineJoin]))
      .toEqual([
        ['M 0 0 L 0 10', '#f00', 2, 0.85, 'round', [], 'miter'],
        ['M 1 1', '#0f0', 1.5, 1, 'butt', [3, 2], 'miter'],
        ['M 0 0 L 0 10', '#f00', 2, 0.85, 'round', [], 'miter'],
        ['M 1 1', '#0f0', 1.5, 1, 'butt', [3, 2], 'miter'],
      ]);
    expect(strokes[0].args[0]).toBe(strokes[2].args[0]);
  });

  it('reads theme colours from the page, again after a theme change', () => {
    // On the canvas itself: happy-dom doesn't inherit custom properties into getComputedStyle.
    canvas.style.setProperty('--bg-primary', '#123456');
    const painter = new GraphPainter(canvas, () => {});
    const disc: SceneOp = { kind: 'circle', x: 1, y: 2, r: 4, fill: BG_COLOR, stroke: null, width: 0, dash: null };
    painter.paint([disc], frame);
    canvas.style.setProperty('--bg-primary', '#abcdef');
    painter.paint([disc], frame);
    painter.themeChanged();
    painter.paint([disc], frame);
    const fills = rec.calls.filter(c => c.op === 'fill').map(c => c.style.fillStyle);
    expect(fills).toEqual(['#123456', '#123456', '#abcdef']);
  });

  it('falls back to the colour given in var() when the page has none', () => {
    new GraphPainter(canvas, () => {}).paint(
      [{ kind: 'circle', x: 0, y: 0, r: 4, fill: 'var(--not-set, #777)', stroke: '#f00', width: 2, dash: [3, 2] }], frame);
    expect(rec.calls.filter(c => c.op === 'fill').map(c => c.style.fillStyle)).toEqual(['#777']);
    expect(rec.calls.filter(c => c.op === 'stroke').map(c => [c.style.strokeStyle, c.style.lineWidth, c.style.dash])).toEqual([['#f00', 2, [3, 2]]]);
  });

  it('draws avatar initials until the picture loads, then the picture clipped over them', () => {
    const onImage = vi.fn();
    const painter = new GraphPainter(canvas, onImage);
    const avatar: SceneOp = {
      kind: 'avatar', x: 20, y: 15, r: 8, color: '#0a0', ringWidth: 2.25, dash: null, faded: false,
      initials: 'AL', fontSize: 8.4, picture: 'data:image/png;base64,AA',
    };
    painter.paint([avatar], frame);
    expect(rec.calls.filter(c => c.op === 'fillText').map(c => c.args)).toEqual([['AL', 20, 15]]);
    expect(rec.calls.some(c => c.op === 'drawImage')).toBe(false);
    expect(FakeImage.all.map(i => i.src)).toEqual(['data:image/png;base64,AA']);

    FakeImage.all[0].load(64, 48);
    expect(onImage).toHaveBeenCalledTimes(1);
    rec.calls.length = 0;
    painter.paint([avatar], frame);
    // A centred square of the picture, over the disc.
    expect(rec.calls.find(c => c.op === 'drawImage')?.args.slice(1)).toEqual([8, 0, 48, 48, 12, 7, 16, 16]);
    expect(rec.calls.some(c => c.op === 'clip')).toBe(true);
    const ring = rec.calls.filter(c => c.op === 'stroke').at(-1)!;
    expect([ring.style.strokeStyle, ring.style.lineWidth]).toEqual(['#0a0', 2.25]);
    expect(FakeImage.all).toHaveLength(1);
  });

  it('fades reflog-only avatars, and leaves the context as it found it', () => {
    new GraphPainter(canvas, () => {}).paint([{
      kind: 'avatar', x: 0, y: 0, r: 8, color: '#888', ringWidth: 1.5, dash: [3, 2], faded: true,
      initials: 'B', fontSize: 8, picture: null,
    }, stroke('M 0 0')], frame);
    const text = rec.calls.find(c => c.op === 'fillText')!;
    expect([text.style.globalAlpha, text.style.filter]).toEqual([0.5, 'grayscale(1)']);
    const last = rec.calls.filter(c => c.op === 'stroke').at(-1)!;
    expect([last.style.filter, last.style.globalAlpha]).toEqual(['none', 0.85]);
  });

  it('draws what lies below a gap lower down, each part clipped to its side', () => {
    new GraphPainter(canvas, () => {}).paint([stroke('M 0 0 L 0 100')], { ...frame, gap: { y: 330, h: 40 } });
    const transforms = rec.calls.filter(c => c.op === 'setTransform').map(c => c.args);
    expect(transforms).toEqual([[1, 0, 0, 1, 0, 0], [2, 0, 0, 2, 0, -600], [2, 0, 0, 2, 0, -520]]);
    expect(rec.calls.filter(c => c.op === 'clip')).toHaveLength(2);
    expect(rec.calls.filter(c => c.op === 'stroke')).toHaveLength(2);
  });

  it('draws a line dashed above its dashUntil and as given below it', () => {
    new GraphPainter(canvas, () => {}).paint([stroke('M 0 0 L 0 100', { dashUntil: 40 } as Partial<SceneOp>)], frame);
    const strokes = rec.calls.filter(c => c.op === 'stroke');
    expect(strokes.map(c => c.style.dash)).toEqual([[4, 3], []]);
    expect(rec.calls.filter(c => c.op === 'clip')).toHaveLength(2);
  });

  it('does nothing without a 2D context', () => {
    const bare = document.createElement('canvas');
    vi.spyOn(bare, 'getContext').mockReturnValue(null);
    expect(() => new GraphPainter(bare, () => {}).paint([stroke('M 0 0')], frame)).not.toThrow();
    expect(bare.width).toBe(300); // untouched default
  });
});
