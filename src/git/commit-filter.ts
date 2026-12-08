import type { Commit } from './types';

// Graph view filters applied to an already-fetched log (#95 + collapsible merges).
// Both hide some commits and reconnect the remaining ones across the gap, so
// buildFullGraph can lay out the result like any other history.
//
// Everything here is iterative: histories can hold linear chains tens of
// thousands of commits long, which would overflow the stack if walked
// recursively.

export type FoldState = 'collapsed' | 'expanded';

/**
 * What folding a commit hides:
 * - `merge`: the commits a merge brought in (its non-first parents' side);
 * - `branch`: a branch tip's own commits (every parent's side), down to where
 *   they join a line that stays visible.
 */
export type FoldKind = 'merge' | 'branch';

/** hiddenBy value for commits hidden by Simplify (not by a collapsed merge). */
export const SIMPLIFIED = '__simplified__';

export interface GraphFilterOptions {
  collapsed: ReadonlySet<string>;
  simplify: boolean;
}

export interface GraphFilterResult {
  /** Visible commits in input order; parents rewired across hidden commits. */
  commits: Commit[];
  /** Kept commit -> number of Simplify-hidden commits directly beneath it. */
  simplifiedCount: Map<string, number>;
  /** Every visible merge or branch tip that can be folded, with its current state. */
  foldState: Map<string, FoldState>;
  /** The kind of every entry in foldState. */
  foldKind: Map<string, FoldKind>;
  /** Collapsed visible merge -> number of commits hidden under it. */
  collapsedCount: Map<string, number>;
  /** Hidden hash -> outermost collapsed merge hiding it, or SIMPLIFIED. */
  hiddenBy: Map<string, string>;
}

function isPinnedRow(commit: Commit): boolean {
  return commit.hash === 'UNCOMMITTED' || commit.refs.some(r => r.type === 'stash');
}

/** Distinct in-window children of every commit, keyed by hash. */
function childrenOf(commits: readonly Commit[], inWindow: ReadonlySet<string>): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const commit of commits) {
    const seen = new Set<string>();
    for (const parent of commit.parents) {
      if (!inWindow.has(parent) || seen.has(parent)) continue;
      seen.add(parent);
      let list = children.get(parent);
      if (!list) children.set(parent, list = []);
      list.push(commit.hash);
    }
  }
  return children;
}

function expandableIn(commits: readonly Commit[], inWindow: ReadonlySet<string>, children: Map<string, string[]>): Map<string, FoldKind> {
  // A commit can fold iff some parent P it would drop is loaded and the commit
  // is P's only child: any other child of P keeps P visible (or reaches it
  // through a parent that stays), so folding through P would hide nothing.
  // A merge drops its non-first parents (also when it is a tip: folding a
  // merge never hides its own line); a non-merge branch tip (no loaded child)
  // drops its parent. git log prints children before parents, so a commit
  // with no loaded child really is a tip.
  const result = new Map<string, FoldKind>();
  for (const commit of commits) {
    if (commit.parents.length === 0 || isPinnedRow(commit)) continue;
    const merge = commit.parents.length > 1;
    if (!merge && children.has(commit.hash)) continue;
    for (let j = merge ? 1 : 0; j < commit.parents.length; j++) {
      const p = commit.parents[j];
      if (inWindow.has(p) && children.get(p)?.length === 1) {
        result.set(commit.hash, merge ? 'merge' : 'branch');
        break;
      }
    }
  }
  return result;
}

/** Merges (not branch tips) in the loaded window that collapsing would actually shrink. */
export function expandableMerges(raw: readonly Commit[]): Set<string> {
  const inWindow = new Set(raw.map(c => c.hash));
  const result = new Set<string>();
  for (const [hash, kind] of expandableIn(raw, inWindow, childrenOf(raw, inWindow))) {
    if (kind === 'merge') result.add(hash);
  }
  return result;
}

export function applyGraphFilters(raw: readonly Commit[], opts: GraphFilterOptions): GraphFilterResult {
  const inWindow = new Set(raw.map(c => c.hash));
  const byHash = new Map(raw.map(c => [c.hash, c] as const));
  const children = childrenOf(raw, inWindow);
  const expandable = expandableIn(raw, inWindow, children);

  const hiddenBy = new Map<string, string>();
  const simplifiedCount = new Map<string, number>();
  const foldState = new Map<string, FoldState>();
  const foldKind = new Map<string, FoldKind>();
  const collapsedCount = new Map<string, number>();

  // ── Collapse ──
  // A commit is hidden once every child edge into it is either dropped (a
  // collapsed merge's non-first parent, any parent of a collapsed branch tip)
  // or comes from a hidden child.
  const folding = [...opts.collapsed].filter(h => expandable.has(h));
  const collapsedSet = new Set(folding);
  if (folding.length > 0) {
    const pending = new Map<string, number>();
    for (const [hash, list] of children) pending.set(hash, list.length);
    const queue: string[] = [];
    const settle = (parent: string, by: string) => {
      const left = (pending.get(parent) ?? 0) - 1;
      pending.set(parent, left);
      if (left === 0 && !hiddenBy.has(parent) && !isPinnedRow(byHash.get(parent)!)) {
        hiddenBy.set(parent, by);
        queue.push(parent);
      }
    };
    for (const m of folding) {
      const tip = expandable.get(m) === 'branch';
      const parents = byHash.get(m)!.parents;
      const seen = new Set<string>(tip ? [] : [parents[0]]);
      for (const p of tip ? parents : parents.slice(1)) {
        if (!inWindow.has(p) || seen.has(p)) continue;
        seen.add(p);
        settle(p, m);
      }
    }
    while (queue.length > 0) {
      const h = queue.pop()!;
      const seen = new Set<string>();
      // A collapsed merge's non-first parents were settled when it was folded;
      // settling them again would count those edges twice.
      const parents = collapsedSet.has(h) ? byHash.get(h)!.parents.slice(0, 1) : byHash.get(h)!.parents;
      for (const p of parents) {
        if (!inWindow.has(p) || seen.has(p)) continue;
        seen.add(p);
        settle(p, hiddenBy.get(h)!);
      }
    }
    // Attribute each hidden commit to the outermost fold: a merge hidden by
    // another fold passes its commits up to that one.
    const root = new Map<string, string>();
    const outermost = (merge: string): string => {
      const path: string[] = [];
      let m = merge;
      while (hiddenBy.has(m) && !root.has(m)) { path.push(m); m = hiddenBy.get(m)!; }
      const top = root.get(m) ?? m;
      for (const p of path) root.set(p, top);
      return top;
    };
    for (const [h, by] of hiddenBy) hiddenBy.set(h, outermost(by));
  }

  // A collapsed branch tip hangs from the first commit of its first-parent
  // line that stays visible (none when the whole line down to the root folded).
  const firstShownAncestor = (tip: Commit): string[] => {
    let p: string | undefined = tip.parents[0];
    while (p !== undefined && hiddenBy.has(p)) p = byHash.get(p)!.parents[0];
    return p === undefined ? [] : [p];
  };

  let visible: Commit[] = [];
  for (const commit of raw) {
    if (hiddenBy.has(commit.hash)) continue;
    const kind = expandable.get(commit.hash);
    if (collapsedSet.has(commit.hash)) {
      const parents = kind === 'branch' ? firstShownAncestor(commit) : [commit.parents[0]];
      visible.push({ ...commit, parents });
    } else {
      visible.push(commit);
    }
    if (kind) {
      foldState.set(commit.hash, collapsedSet.has(commit.hash) ? 'collapsed' : 'expanded');
      foldKind.set(commit.hash, kind);
    }
  }
  for (const by of hiddenBy.values()) {
    collapsedCount.set(by, (collapsedCount.get(by) ?? 0) + 1);
  }

  // ── Simplify ──
  if (opts.simplify && visible.length > 2) {
    visible = simplify(visible, foldState, hiddenBy, simplifiedCount);
  }

  if (hiddenBy.size === 0 && !opts.simplify) {
    return { commits: raw as Commit[], simplifiedCount, foldState, foldKind, collapsedCount, hiddenBy };
  }
  return { commits: visible, simplifiedCount, foldState, foldKind, collapsedCount, hiddenBy };
}

function simplify(
  visible: Commit[],
  foldState: ReadonlyMap<string, FoldState>,
  hiddenBy: Map<string, string>,
  simplifiedCount: Map<string, number>,
): Commit[] {
  const inView = new Set(visible.map(c => c.hash));
  const byHash = new Map(visible.map(c => [c.hash, c] as const));
  const children = childrenOf(visible, inView);

  const keep = new Set<string>();
  for (let i = 0; i < visible.length; i++) {
    const commit = visible[i];
    if (
      i === 0 || i === visible.length - 1
      || isPinnedRow(commit)
      || commit.refs.length > 0
      || commit.parents.length > 1
      || (children.get(commit.hash)?.length ?? 0) !== 1
      || foldState.has(commit.hash)
    ) {
      keep.add(commit.hash);
    } else {
      hiddenBy.set(commit.hash, SIMPLIFIED);
    }
  }

  // Nearest kept ancestor of each hidden commit, and how many hidden commits
  // lie on the way. Hidden commits have at most one parent and one child, so
  // each hidden run is a single chain owned by one kept child; memoize so each
  // chain is walked once. target null = the chain ends at a parentless root.
  const nearest = new Map<string, { target: string | null; hops: number }>();
  const resolve = (start: string): { target: string | null; hops: number } => {
    const path: string[] = [];
    let cur: string | undefined = start;
    let end: { target: string | null; hops: number } = { target: null, hops: 0 };
    while (cur !== undefined) {
      if (keep.has(cur) || !inView.has(cur)) { end = { target: cur, hops: 0 }; break; }
      const memo = nearest.get(cur);
      if (memo) { end = memo; break; }
      path.push(cur);
      cur = byHash.get(cur)!.parents[0];
    }
    for (let i = path.length - 1; i >= 0; i--) {
      end = { target: end.target, hops: end.hops + 1 };
      nearest.set(path[i], end);
    }
    return end;
  };

  const out: Commit[] = [];
  for (const commit of visible) {
    if (!keep.has(commit.hash)) continue;
    const parents: string[] = [];
    let changed = false;
    let hidden = 0;
    for (const parent of commit.parents) {
      const { target, hops } = resolve(parent);
      hidden += hops;
      if (target !== parent) changed = true;
      if (target === null || parents.includes(target)) { changed = true; continue; }
      parents.push(target);
    }
    if (hidden > 0) simplifiedCount.set(commit.hash, hidden);
    out.push(changed ? { ...commit, parents } : commit);
  }
  return out;
}
