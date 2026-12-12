// Branch colours shared by the sidebar graph's branch picker and the Branches
// view: each ref takes the colour of its lane in the sidebar graph (the
// Branches view has no graph: the sidebar graph posts `laneColors` and the
// extension passes them on), worktree branches are green, tags gold.
import type { BranchInfo, Commit, GraphDotData } from '../types';
import { resolveGraphColor } from '../utils/graph-color';

export const TAG_COLOR = '#f0c040';
export const WORKTREE_COLOR = '#4caf50';

/** A branch as the graph labels it: a remote one as `remote/name`. */
export function branchLabel(b: Pick<BranchInfo, 'name' | 'remote'>): string {
  return b.remote && !b.name.startsWith(`${b.remote}/`) ? `${b.remote}/${b.name}` : b.name;
}

/** Lane colour of each branch shown in the loaded graph, by `branchLabel`
 *  (tags by name); the first row a ref is on wins. */
export function refLaneColors(commits: readonly Commit[], dots: readonly (GraphDotData | undefined)[], palette: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < commits.length; i++) {
    const refs = commits[i].refs;
    if (refs.length === 0) continue;
    const dot = dots[i];
    if (!dot) continue;
    const color = resolveGraphColor(palette, dot.color, dot.colorOverride);
    for (const r of refs) {
      const key = r.type === 'remote-branch' ? `${r.remote}/${r.name}` : r.name;
      if (!(key in out)) out[key] = color;
    }
  }
  return out;
}
