/**
 * The built-in lane colours, one list per kind of theme; the same position is
 * the same hue in both, so a branch keeps its colour when the theme changes.
 * Every pair stays apart with red-blind and green-blind vision (mostly by
 * lightness) and every colour has at least 3:1 contrast on its background.
 * Kept in sync with the `graphx.graphColors` / `graphx.graphColorsLight`
 * defaults in package.json (graph-colors.test.ts checks it).
 */
export const DEFAULT_GRAPH_COLORS: readonly string[] = [
  '#589bf5', '#ffae72', '#018a76', '#ffa3c6',
  '#fbe97a', '#e62d28', '#d1ebfe', '#7a68e2',
];

export const DEFAULT_GRAPH_COLORS_LIGHT: readonly string[] = [
  '#014fa4', '#ce7a34', '#025145', '#cc628e',
  '#746700', '#8e0106', '#4896c6', '#35008a',
];
