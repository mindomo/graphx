// The types the webview sees live in shared/model; this re-exports them for
// the extension host, plus the ones only it uses.
import type { Commit, ChangedFile, CompareMode, StashEntry } from '@shared/model/git';

export type * from '@shared/model/git';
export type * from '@shared/model/graph';

export interface LogOptions {
  branch?: string;
  branches?: string[]; // several branches: passed by name instead of the glob arguments
  limit?: number;
  all?: boolean;
  skip?: number;
  sortOrder?: 'author-date' | 'date' | 'topological';
  remoteFilter?: string[]; // undefined = all; ['local'] = local only; ['origin'] = origin only; etc.
  /** When true (and the log is unfiltered), also walk from every commit in
   *  the HEAD and local-branch reflogs, so otherwise-unreachable commits
   *  (e.g. pre-rebase copies) appear in the graph, flagged `unreachable`. */
  includeReflog?: boolean;
  /**
   * Tags to start the walk from, as full ref names. Undefined = every tag
   * (`--glob=refs/tags`). With topo order, a tag deep in history makes git
   * explore down to it before printing anything (1.1 s instead of 70 ms for
   * 200 rows of a 500K-commit repo), and tags on commits a branch reaches
   * show up through the decorations anyway: callers that know which tags no
   * branch reaches (RepoState, from unreachableTagRefs) pass just those.
   */
  tagRefs?: string[];
  /**
   * Only commits by these authors (emails, any of them; `.mailmap` applied,
   * case ignored). The rows then don't connect (their parents are mostly
   * left out): no stash rows, no reflog commits, no Working Changes row.
   */
  authors?: string[];
  /** The stash list, when the caller already has a fresh one (RepoState):
   *  saves the `git stash list` the walk would otherwise wait for. */
  stashes?: StashEntry[];
  /** Working-tree counts, when the caller has fresh ones (RepoState, from VS
   *  Code's git extension) or will have them while the walk runs (a promise;
   *  undefined = run `git status` after all): saves the `git status`. */
  workingChanges?: WorkingCounts | Promise<WorkingCounts | undefined>;
}

/** What the Working Changes row shows: files staged, files with unstaged
 *  changes (untracked included), and changed paths (a file can be both). */
export interface WorkingCounts {
  staged: number;
  unstaged: number;
  files: number;
}


export interface CompareResult {
  base: string;
  compare: string;
  mode: CompareMode;
  /** Best common ancestor, or null for unrelated histories. */
  mergeBase: string | null;
  /** The revisions `files` was diffed between. */
  leftRef: string;
  rightRef: string;
  files: ChangedFile[];
  /** Commits on `compare` that `base` lacks. */
  ahead: number;
  /** Commits on `base` that `compare` lacks. */
  behind: number;
  /** `git log base..compare`, newest first (capped). */
  aheadCommits: Commit[];
  /** `git log compare..base`, newest first (capped). */
  behindCommits: Commit[];
}
