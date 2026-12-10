// Draws a scene (scene.ts) onto the graph's canvas. The canvas covers the
// rendered row window only and is redrawn when that window moves (a row
// boundary crossed), not on every scrolled pixel.
import { BG_COLOR, FG_COLOR, INCOMING_DASH, type AvatarOp, type CircleOp, type SceneOp, type StrokeOp } from './scene';

export interface PaintFrame {
  /** CSS pixels. */
  width: number;
  height: number;
  /** Graph y (pixels from the first row's top) at the canvas's top edge. */
  top: number;
  dpr: number;
  /** Space opened between two rows (a panel shows there): graph y where it
   *  starts and its height. What lies below `y` is drawn `h` lower, and the
   *  lines crossing it pause there. `height` includes it. */
  gap?: { y: number; h: number } | null;
}

/** Most entries kept per cache before it starts over (a long scroll session). */
const CACHE_LIMIT = 4000;

export class GraphPainter {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly paths = new Map<string, Path2D>();
  private readonly images = new Map<string, HTMLImageElement>();
  private readonly colors = new Map<string, string>();
  private fontFamily: string | null = null;

  /** `onImage` is called when a picture it was asked to draw has loaded. */
  constructor(private readonly canvas: HTMLCanvasElement, private readonly onImage: () => void) {
    this.ctx = canvas.getContext('2d');
  }

  /** The theme changed: theme colours are read again on the next paint. */
  themeChanged(): void {
    this.colors.clear();
    this.fontFamily = null;
  }

  paint(ops: readonly SceneOp[], frame: PaintFrame): void {
    const { ctx, canvas } = this;
    if (!ctx) return;
    const w = Math.max(1, Math.round(frame.width * frame.dpr));
    const h = Math.max(1, Math.round(frame.height * frame.dpr));
    // Resizing clears the canvas and reallocates it: only when the size changes.
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = 'miter';
    const gap = frame.gap;
    if (!gap) {
      ctx.setTransform(frame.dpr, 0, 0, frame.dpr, 0, -frame.top * frame.dpr);
      this.draw(ctx, ops);
    } else {
      // Above the gap as usual; below it, the same scene shifted down.
      for (const [shift, from, to] of [[0, -1e7, gap.y], [gap.h, gap.y, 1e7]] as const) {
        ctx.save();
        ctx.setTransform(frame.dpr, 0, 0, frame.dpr, 0, (shift - frame.top) * frame.dpr);
        ctx.beginPath();
        ctx.rect(-1e5, from, 2e5, to - from);
        ctx.clip();
        this.draw(ctx, ops);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  private draw(ctx: CanvasRenderingContext2D, ops: readonly SceneOp[]): void {
    for (const op of ops) {
      if (op.kind === 'stroke') this.stroke(ctx, op);
      else if (op.kind === 'circle') this.circle(ctx, op);
      else this.avatar(ctx, op);
    }
  }

  dispose(): void {
    for (const img of this.images.values()) img.onload = null;
    this.images.clear();
    this.paths.clear();
  }

  private stroke(ctx: CanvasRenderingContext2D, op: StrokeOp): void {
    ctx.globalAlpha = op.alpha;
    ctx.strokeStyle = this.color(op.color);
    ctx.lineWidth = op.width;
    ctx.lineCap = op.cap;
    if (op.dashUntil === undefined) {
      ctx.setLineDash(op.dash ?? []);
      ctx.stroke(this.path(op.d));
      return;
    }
    // Dashed above dashUntil, as given below it.
    for (const [dash, from, to] of [[INCOMING_DASH, -1e7, op.dashUntil], [op.dash ?? [], op.dashUntil, 1e7]] as const) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-1e5, from, 2e5, to - from);
      ctx.clip();
      ctx.setLineDash(dash);
      ctx.stroke(this.path(op.d));
      ctx.restore();
    }
  }

  private circle(ctx: CanvasRenderingContext2D, op: CircleOp): void {
    ctx.globalAlpha = op.alpha ?? 1;
    ctx.beginPath();
    ctx.arc(op.x, op.y, op.r, 0, 2 * Math.PI);
    if (op.fill) {
      ctx.fillStyle = this.color(op.fill);
      ctx.fill();
    }
    if (op.stroke) {
      ctx.strokeStyle = this.color(op.stroke);
      ctx.lineWidth = op.width;
      ctx.setLineDash(op.dash ?? []);
      ctx.stroke();
    }
  }

  private avatar(ctx: CanvasRenderingContext2D, op: AvatarOp): void {
    const { x, y, r } = op;
    ctx.save();
    if (op.faded) {
      ctx.globalAlpha = 0.5;
      ctx.filter = 'grayscale(1)';
    }
    const base = ctx.globalAlpha;
    // Background disc, then the lane colour tinted under the initials.
    ctx.beginPath();
    ctx.arc(x, y, r + 1, 0, 2 * Math.PI);
    ctx.fillStyle = this.color(BG_COLOR);
    ctx.fill();
    ctx.globalAlpha = base * 0.35;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = op.color;
    ctx.fill();
    ctx.globalAlpha = base;
    ctx.fillStyle = this.color(FG_COLOR);
    ctx.font = `600 ${op.fontSize}px ${this.font()}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(op.initials, x, y);
    // The picture over them, clipped to the disc, cropped to a centred square.
    const img = op.picture ? this.image(op.picture) : null;
    if (img) {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.clip();
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, x - r, y - r, 2 * r, 2 * r);
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(x, y, r + 1, 0, 2 * Math.PI);
    ctx.strokeStyle = op.color;
    ctx.lineWidth = op.ringWidth;
    ctx.setLineDash(op.dash ?? []);
    ctx.stroke();
    ctx.restore();
  }

  private path(d: string): Path2D {
    let p = this.paths.get(d);
    if (!p) {
      if (this.paths.size >= CACHE_LIMIT) this.paths.clear();
      p = new Path2D(d);
      this.paths.set(d, p);
    }
    return p;
  }

  /** The loaded image, or null while it loads (onImage is called then). */
  private image(url: string): HTMLImageElement | null {
    let img = this.images.get(url);
    if (!img) {
      if (this.images.size >= CACHE_LIMIT) this.images.clear();
      img = new Image();
      img.onload = () => this.onImage();
      img.src = url;
      this.images.set(url, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** A colour the canvas understands: `var(--x, fallback)` is read from the page. */
  private color(c: string): string {
    if (!c.startsWith('var(')) return c;
    let v = this.colors.get(c);
    if (v === undefined) {
      const m = /^var\((--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(c);
      v = (m && getComputedStyle(this.canvas).getPropertyValue(m[1]).trim()) || m?.[2]?.trim() || '#000';
      this.colors.set(c, v);
    }
    return v;
  }

  private font(): string {
    return (this.fontFamily ??= getComputedStyle(this.canvas).fontFamily || 'sans-serif');
  }
}
