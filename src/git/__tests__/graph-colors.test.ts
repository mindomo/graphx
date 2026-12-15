import { describe, it, expect } from 'vitest';
import { resolveGraphColors } from '../graph-colors';
import { DEFAULT_GRAPH_COLORS, DEFAULT_GRAPH_COLORS_LIGHT } from '@shared/graph/colors';
import manifest from '../../../package.json';

describe('resolveGraphColors', () => {
  it('returns valid hex colors in order', () => {
    const input = ['#fff', '#123456', '#ABCDEF'];
    expect(resolveGraphColors(input)).toEqual(['#fff', '#123456', '#ABCDEF']);
  });

  it('drops invalid entries (bad hex, non-strings, wrong length)', () => {
    const input = ['#63b0f4', 'red', '#12', '#1234', 123, null, '#73d13d'];
    expect(resolveGraphColors(input)).toEqual(['#63b0f4', '#73d13d']);
  });

  it('falls back to the default palette when input is empty', () => {
    expect(resolveGraphColors([])).toEqual(DEFAULT_GRAPH_COLORS);
  });

  it('falls back to the default palette when every entry is invalid', () => {
    expect(resolveGraphColors(['nope', '#xyz', 42])).toEqual(DEFAULT_GRAPH_COLORS);
  });

  it('falls back to the default palette for non-array input', () => {
    expect(resolveGraphColors(undefined)).toEqual(DEFAULT_GRAPH_COLORS);
    expect(resolveGraphColors('#fff')).toEqual(DEFAULT_GRAPH_COLORS);
    expect(resolveGraphColors(null)).toEqual(DEFAULT_GRAPH_COLORS);
  });

  it('falls back to the defaults it is given', () => {
    expect(resolveGraphColors([], DEFAULT_GRAPH_COLORS_LIGHT)).toEqual(DEFAULT_GRAPH_COLORS_LIGHT);
    expect(resolveGraphColors(['#fff'], DEFAULT_GRAPH_COLORS_LIGHT)).toEqual(['#fff']);
  });
});

describe('default graph colors', () => {
  const linear = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const contrast = (a: string, b: string) => {
    const [x, y] = [a, b].map(h => { const [r, g, bl] = linear(h); return 0.2126 * r + 0.7152 * g + 0.0722 * bl + 0.05; });
    return Math.max(x, y) / Math.min(x, y);
  };
  // Colour vision deficiency, full severity (Machado et al. 2009).
  const VISION: Record<string, number[][]> = {
    normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    'red-blind': [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    'green-blind': [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  };
  /** 100 x the distance in OKLab; about 2 is just noticeable. */
  const oklab = (hex: string, matrix: number[][]) => {
    const rgb = linear(hex);
    const [r, g, b] = matrix.map(m => Math.min(1, Math.max(0, m[0] * rgb[0] + m[1] * rgb[1] + m[2] * rgb[2])));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const closest = (colors: readonly string[], matrix: number[][]) => {
    const labs = colors.map(c => oklab(c, matrix));
    return 100 * Math.min(...labs.flatMap((a, i) => labs.slice(0, i).map(b => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))));
  };

  it('are the setting defaults in package.json', () => {
    const settings: Record<string, { default?: unknown }> = Object.assign({}, ...manifest.contributes.configuration.map(c => c.properties));
    expect(settings['graphx.graphColors'].default).toEqual(DEFAULT_GRAPH_COLORS);
    expect(settings['graphx.graphColorsLight'].default).toEqual(DEFAULT_GRAPH_COLORS_LIGHT);
  });

  it('have the same number of colors for both kinds of theme', () => {
    expect(DEFAULT_GRAPH_COLORS_LIGHT).toHaveLength(DEFAULT_GRAPH_COLORS.length);
  });

  for (const [theme, colors, background] of [
    ['dark', DEFAULT_GRAPH_COLORS, '#181818'],
    ['light', DEFAULT_GRAPH_COLORS_LIGHT, '#f8f8f8'],
  ] as const) {
    it(`stand out on a ${theme} background`, () => {
      for (const c of colors) expect(contrast(c, background), c).toBeGreaterThanOrEqual(3);
    });
    for (const [vision, matrix] of Object.entries(VISION)) {
      it(`stay apart on a ${theme} theme with ${vision} vision`, () => {
        expect(closest(colors, matrix)).toBeGreaterThan(9);
      });
    }
  }
});
