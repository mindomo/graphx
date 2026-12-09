// The types the webview sees live in shared/model; this re-exports them for
// the extension host, plus the ones only it uses.
import type { Commit, ChangedFile, CompareMode } from '@shared/model/git';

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
