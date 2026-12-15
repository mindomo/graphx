import { DEFAULT_GRAPH_COLORS } from '@shared/graph/colors';

/**
 * Holds the graph rail palette pushed from the extension
 * (`graphx.graphColors`, or `graphx.graphColorsLight` on a light theme; sent
 * again when the theme changes). The extension already validates and falls
 * back to the default, so this store only guards against an empty array.
 */
class GraphColorsStore {
  palette = $state<string[]>([...DEFAULT_GRAPH_COLORS]);

  set(colors: string[]) {
    this.palette = colors.length > 0 ? colors : [...DEFAULT_GRAPH_COLORS];
  }
}

export const graphColorsStore = new GraphColorsStore();
