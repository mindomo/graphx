import { DEFAULT_GRAPH_COLORS } from '@shared/graph/colors';

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Validate a user-configured graph color palette. Keeps only valid `#rgb` /
 * `#rrggbb` strings (invalid entries are skipped silently, mirroring
 * compileBranchColorRules). Falls back to `defaults` when the result would be
 * empty (empty config, all-invalid entries, or non-array input).
 */
export function resolveGraphColors(raw: unknown, defaults: readonly string[] = DEFAULT_GRAPH_COLORS): string[] {
  const colors = Array.isArray(raw)
    ? raw.filter((c): c is string => typeof c === 'string' && HEX_COLOR.test(c))
    : [];
  return colors.length > 0 ? colors : [...defaults];
}
