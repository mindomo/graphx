export interface Commit {
  hash: string;
  abbreviatedHash: string;
  author: PersonInfo;
  committer: PersonInfo;
  subject: string;
  body: string;
  parents: string[];
  refs: Ref[];
  /** Set only when the log pulled in reflog commits (`includeReflog`): no
   *  branch, remote branch, tag, HEAD or stash reaches this commit. */
  unreachable?: boolean;
}

/** Simplified 3-state mapping of git's `%G?` verification codes. */
export type SignatureStatus = 'good' | 'none' | 'unverified';

/** On-demand signature details for a single commit (Details panel). */
export interface CommitSignature {
  status: SignatureStatus;
  signer?: string;
  keyId?: string;
}

export interface PersonInfo {
  name: string;
  email: string;
  date: string;
}

export interface Ref {
  type: 'branch' | 'remote-branch' | 'tag' | 'head' | 'stash' | 'working-dir';
  name: string;
  remote?: string;
}

/** One identity scope's `user.name` / `user.email` (either may be unset). */
export interface UserIdentity {
  name: string | null;
  email: string | null;
}

/** The author/committer identity git uses, per config scope. `effective` is
 *  what git actually resolves for this repo (local > global > system, plus any
 *  `include`/`includeIf`), so it can differ from both explicit scopes. */
export interface UserDetails {
  local: UserIdentity;
  global: UserIdentity;
  effective: UserIdentity;
}

export type UserConfigScope = 'local' | 'global';

export interface GraphNode {
  commit: string;
  column: number;
  color: string;
  parents: ParentConnection[];
}

export interface ParentConnection {
  hash: string;
  column: number;
  color: string;
  /** Intermediate column positions between child and parent rows (for rail shifts) */
  waypoints?: Array<{ row: number; column: number }>;
}

export interface GraphPathData {
  /** `ease`: the segment into this point is a lane-squeeze transition (lane-bundling.ts), drawn as a symmetric S-curve. */
  points: Array<{ x: number; y: number; ease?: boolean }>;
  color: number;
  colorOverride?: string;
  unreachable?: boolean;
}

export interface GraphLinkData {
  start: { x: number; y: number };
  control: { x: number; y: number };
  end: { x: number; y: number };
  color: number;
  colorOverride?: string;
  unreachable?: boolean;
}

export interface GraphDotData {
  center: { x: number; y: number };
  color: number;
  colorOverride?: string;
  type: 'default' | 'head' | 'merge' | 'remote-tip';
  unreachable?: boolean;
}

export interface CommitGraphData {
  commits: Commit[];
  graph: GraphNode[];
  paths?: GraphPathData[];
  links?: GraphLinkData[];
  dots?: GraphDotData[];
  commitLeftMargin?: number[];
  hasMore?: boolean;
  currentLimit?: number;
  remoteFilter?: string[];
  branches?: string[];
  /** Full hash of the commit the graph is pinned to (reflog "Show in Graph" on
   *  a commit outside the loaded window). Absent on normal log payloads, which
   *  tells the webview to clear any pin. */
  pinnedHash?: string;
  /** The graph shows only this branch (a full ref) until Back; see getLog's `focusBranch`. */
  focusBranch?: string;
  /** Simplify (#95) is on for this payload. */
  simplifyGraph?: boolean;
  /** Collapsed merge hash -> number of commits hidden under it. */
  collapsedCount?: Record<string, number>;
  /** Kept commit hash -> number of Simplify-hidden commits beneath it. */
  simplifiedCount?: Record<string, number>;
  /** Loaded commits hidden by Simplify or a collapsed merge. */
  hiddenHashes?: string[];
  /** Visible commit -> parents rewired across hidden commits (graph topology
   *  only; `commits` keep their real parents). Only rewired commits appear. */
  graphParents?: Record<string, string[]>;
  /** A re-render of the loaded log after a view toggle, not a reply to a
   *  getLog/refresh: leaves the webview's loading flags alone. */
  viewOnly?: boolean;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  remote?: string;
  upstream?: string;
  /** True when the branch still has upstream config but the tracked remote
   *  branch no longer exists (git reports the track field as "gone"). */
  upstreamGone?: boolean;
  ahead: number;
  behind: number;
  hash: string;
}

export interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface TagInfo {
  name: string;
  hash: string;
  message?: string;
  isAnnotated: boolean;
}

export interface StashEntry {
  index: number;
  message: string;
  date: string;
  hash?: string;
  parentHash?: string;
}

export interface DiffData {
  file: string;
  oldFile?: string;
  newFile?: string;
  content?: DiffFileContent;
  hunks: DiffHunk[];
  isBinary: boolean;
  isImage: boolean;
}

export interface DiffFileContent {
  oldText: string;
  newText: string;
  oldPath: string;
  newPath: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffLine {
  type: 'context' | 'add' | 'delete';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface HeadInfo {
  /** True when HEAD is not on a branch (detached, or mid-rebase / bisect). */
  detached: boolean;
  /** Full commit hash HEAD points at; empty when HEAD is unborn. */
  hash: string;
}

export interface BranchData {
  head: HeadInfo;
  branches: BranchInfo[];
  tags: TagInfo[];
  remotes: RemoteInfo[];
  stashes: StashEntry[];
  worktrees: WorktreeInfo[];
}

export interface WorktreeInfo {
  path: string;
  hash: string;
  branch: string;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  isMain: boolean;
}

export interface LogOptions {
  branch?: string;
  branches?: string[]; // 다중 브랜치 필터 (지정 시 glob 인자 대신 브랜치 이름을 직접 전달)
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

/** One file in a changed-files list (`git diff --name-status`). */
export interface ChangedFile {
  path: string;
  status: string;
  oldPath?: string;
}

/**
 * Which diff a branch comparison shows: 'three-dot' = what `compare` added
 * since it split from `base` (`base...compare`); 'two-dot' = the two tips
 * diffed directly (`base..compare`).
 */
export type CompareMode = 'three-dot' | 'two-dot';

/** Lines one file gained and lost (`git diff --numstat`). */
export interface LineStat {
  additions: number;
  deletions: number;
}

/** Size of a commit's change, as `git diff --shortstat` reports it. */
export interface ShortStat {
  files: number;
  additions: number;
  deletions: number;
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
