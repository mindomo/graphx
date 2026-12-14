// Git data shared by the extension host and the webview (one definition for
// both sides; src/git/types.ts and webview-ui/src/lib/types.ts re-export it).
// Types only: no runtime code, no imports from either side.

export interface Commit {
  hash: string;
  abbreviatedHash: string;
  author: PersonInfo;
  committer: PersonInfo;
  subject: string;
  /** Absent in the graph payloads: the webview asks for it (commitBodies). */
  body?: string;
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

/**
 * Who a branch is attributed to (git records no branch creator): the author
 * of the oldest commit only that branch has, following its first parents down
 * to the default branch (`first`); a branch with no commits of its own (new,
 * merged, the default branch itself) has its tip commit's author (`tip`).
 * `date`: that commit's author date, unix seconds.
 */
export interface BranchCreator {
  name: string;
  email: string;
  date: number;
  source: 'first' | 'tip';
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

export interface FlowConfig {
  productionBranch: string;
  developBranch: string;
  featurePrefix: string;
  releasePrefix: string;
  hotfixPrefix: string;
  versionTagPrefix: string;
}

export interface FlowStatus {
  installed: boolean;
  initialized: boolean;
  config: FlowConfig | null;
}

export interface FlowBranches {
  features: string[];
  releases: string[];
  hotfixes: string[];
}

export type FlowType = 'feature' | 'release' | 'hotfix';

export type InteractiveRebaseMode = 'ui' | 'classic';
