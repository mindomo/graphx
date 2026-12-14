// Every message between the extension host and the webviews, defined once for
// both sides (request/response calls are in rpc.ts). Types only.
import type { BranchData, DiffData, Commit, CommitSignature, SignatureStatus, UserDetails, UserConfigScope, LineStat, BranchInfo, BranchCreator, RemoteInfo, WorktreeInfo, ChangedFile, FlowConfig, FlowBranches, FlowStatus, InteractiveRebaseMode } from '../model/git';
import type { AuthorFilter, CommitGraphData } from '../model/graph';
import type { GraphAppendData } from '../graph/append';
import type { FileIconTheme, LanguageMaps, SyntaxTheme, ThemeKind } from '../model/theme';

export interface TreeSettings { indent: number; renderIndentGuides: 'none' | 'onHover' | 'always' }
export interface UiPrefs { diffMode: 'inline' | 'side-by-side'; fileViewMode: 'tree' | 'list'; fileSortKey: 'path' | 'name' | 'status' }

export interface LinkRule {
  pattern: string;
  url: string;
}

export interface ModalDefaults {
  push: { force: 'none' | 'with-lease' | 'force'; setUpstream: boolean; allTags: boolean };
  pull: { rebase: boolean; stash: boolean };
  fetch: { allRemotes: boolean };
  merge: { mode: 'default' | 'no-ff' | 'squash'; pushAfter: boolean; deleteSource: boolean };
  rebase: { autostash: boolean; pushAfter: boolean };
  amend: { keepMessage: boolean; resetDate: boolean; resetAuthor: boolean; only: boolean; pushAfter: boolean };
  checkout: { dirty: 'keep' | 'stash' | 'discard' };
  checkoutRemote: { dirty: 'keep' | 'stash' | 'discard' };
  createBranch: { checkout: boolean; publish: boolean };
  createTag: { push: boolean };
  cherryPick: { noCommit: boolean; pushAfter: boolean };
  revert: { noCommit: boolean; pushAfter: boolean };
  reset: { mode: 'soft' | 'mixed' | 'hard' };
  stashSave: { includeUntracked: boolean; keepIndex: boolean };
  deleteBranch: { force: boolean; deleteRemote: boolean };
  deleteTag: { deleteRemote: boolean };
  removeWorktree: { deleteBranch: boolean };
}

// Messages from Webview → Extension
export type WebviewMessage =
  | { type: 'webviewReady' }
  | { type: 'getLog'; payload: { branch?: string; branches?: string[]; limit?: number; skip?: number; remoteFilter?: string[];
    /** A branch label click: a full ref (`refs/heads/x`, `refs/remotes/o/x`) shows only that
     *  branch, null goes back to all. Absent keeps the focus. */
    focusBranch?: string | null;
    /** Only this author's commits (a flat list, no graph), null ends the
     *  filter. Absent keeps it. Combines with the branch focus and filters. */
    author?: AuthorFilter | null;
    /** The toolbar's Refresh: re-read the repository's state (refs, stash,
     *  worktrees, remotes, counts) instead of trusting what the watcher kept. */
    refresh?: boolean;
    /** Keep the current branch/remote filters (`branches`/`remoteFilter` are ignored):
     *  Load more and branch focus, whose senders don't know the filters. */
    keepFilters?: boolean;
    /** The log payload version the webview holds (CommitGraphData.version):
     *  the reply may then be a `logAppend` against it. */
    have?: number } }
  | { type: 'getBranches' }
  | { type: 'getRepoList' }
  | { type: 'checkout'; payload: { ref: string; pullAfter?: boolean; force?: boolean; merge?: boolean; stash?: boolean; stashUntracked?: boolean; clean?: boolean } }
  | { type: 'getCommitDiff'; payload: { hash: string } }
  // Compare two refs in the Branches view; base omitted = the current branch.
  | { type: 'compareRefs'; payload: { base?: string; compare: string } }
  // From the sidebar graph: each branch's lane colour (by its graph label), for the Branches view.
  | { type: 'laneColors'; payload: { colors: Record<string, string> } }
  // From the sidebar graph: show this commit in the editor graph (full details).
  | { type: 'openInEditorGraph'; payload: { hash: string } }
  // prefetch: warm the diff ahead of a likely click (file-row hover). It
  // bypasses the sequence guard so it can never displace a real selection.
  | { type: 'getFileDiff'; payload: { hash: string; file: string; prefetch?: boolean } }
  | { type: 'getCommitData'; payload: { hash: string } }
  | { type: 'getCommitSignature'; payload: { hash: string } }
  | { type: 'getSignatureStatuses'; payload: { hashes: string[] } }
  | { type: 'createBranch'; payload: { name: string; startPoint?: string; checkout?: boolean; publish?: boolean; stash?: boolean; stashUntracked?: boolean; force?: boolean; clean?: boolean; merge?: boolean } }
  | { type: 'deleteBranch'; payload: { name: string; force?: boolean; worktreePath?: string; deleteRemote?: boolean } }
  | { type: 'deleteRemoteBranch'; payload: { remote: string; name: string; force?: boolean } }
  | { type: 'renameBranch'; payload: { oldName: string; newName: string } }
  | { type: 'merge'; payload: { branch: string; noFf?: boolean; ffOnly?: boolean; squash?: boolean; pushAfter?: boolean; deleteSource?: boolean } }
  | { type: 'fastForward'; payload: { local: string; remote: string; stash?: boolean; stashUntracked?: boolean; clean?: boolean; noCheckout?: boolean } }
  | { type: 'rebase'; payload: { onto: string; autostash?: boolean; pushAfter?: boolean } }
  | { type: 'interactiveRebase'; payload: { base: string; todos: Array<{ action: string; hash: string; subject: string; message?: string }>; squashCount?: number } }
  | { type: 'runClassicRebase'; payload: { base: string } }
  | { type: 'getRebaseCommits'; payload: { base: string } }
  | { type: 'reset'; payload: { ref: string; mode: 'soft' | 'mixed' | 'hard' } }
  | { type: 'push'; payload: { remote?: string; branch?: string; force?: 'with-lease' | 'force'; setUpstream?: boolean; /** Push only up to this commit of the current branch. */ commit?: string } }
  | { type: 'pull'; payload: { remote?: string; branch?: string; rebase?: boolean; stash?: boolean } }
  // Bring fetched commits into the checked-out branch, without fetching: `target` is
  // its upstream (e.g. origin/main) or an incoming commit's hash.
  | { type: 'integrate'; payload: { target: string; mode: 'ff' | 'merge' | 'rebase' } }
  | { type: 'fetch'; payload: { remote?: string; prune?: boolean } }
  | { type: 'stashSave'; payload: { message?: string; includeUntracked?: boolean; keepIndex?: boolean } }
  | { type: 'stashApply'; payload: { index: number; drop?: boolean } }
  | { type: 'cherryPick'; payload: { commit: string; commits?: string[]; noCommit?: boolean; pushAfter?: boolean } }
  | { type: 'revert'; payload: { commit: string; noCommit?: boolean; pushAfter?: boolean } }
  | { type: 'commitFixup'; payload: { commit: string } }
  | { type: 'commitSquash'; payload: { commit: string } }
  | { type: 'commitAmendFixup'; payload: { commit: string; message: string } }
  | { type: 'reverseCommitChanges'; payload: { commit: string; file: string; hunkIndex?: number; lineIndices?: number[] } }
  | { type: 'dragRebase'; payload: { source: string; target: string; force?: boolean; merge?: boolean; stash?: boolean; stashUntracked?: boolean; clean?: boolean } }
  | { type: 'dragMerge'; payload: { source: string; target: string; force?: boolean; merge?: boolean; stash?: boolean; stashUntracked?: boolean; clean?: boolean } }
  | { type: 'addRemote'; payload: { name: string; url: string } }
  | { type: 'removeRemote'; payload: { name: string } }
  | { type: 'setRemoteUrl'; payload: { name: string; url: string } }
  // oldPath: a renamed file's previous path (commit diffs), read for the left side.
  | { type: 'openDiff'; payload: { file: string; commitHash?: string; oldPath?: string; ref1?: string; ref2?: string; staged?: boolean } }
  | { type: 'openExternalDiff'; payload: { hash: string; file: string } }
  | { type: 'openFile'; payload: { file: string; ref?: string } }
  | { type: 'revealInExplorer'; payload: { file: string } }
  | { type: 'copyFilePath'; payload: { file: string } }
  | { type: 'openScmView'; payload?: { returnFocus?: boolean } }
  | { type: 'amendCommit'; payload: { message?: string; keepMessage?: boolean; resetDate?: boolean; resetAuthor?: boolean; only?: boolean; pushAfter?: boolean } }
  | { type: 'stashDrop'; payload: { index: number } }
  | { type: 'stashRename'; payload: { index: number; message: string } }
  | { type: 'worktreeAdd'; payload: { path: string; branch?: string; newBranch?: string } }
  | { type: 'worktreeAddModalRequest'; payload: { startPoint?: string } }
  | { type: 'worktreeRemove'; payload: { path: string; deleteBranch?: string } }
  | { type: 'createTag'; payload: { name: string; ref?: string; message?: string } }
  | { type: 'deleteTag'; payload: { name: string } }
  | { type: 'getActivityLog' }
  | { type: 'getReflog'; payload?: { ref?: string; limit?: number } }
  | { type: 'revealCommitInGraph'; payload: { hash: string } }
  | { type: 'getCommitFileStats'; payload: { hash: string } }
  | { type: 'bisectStart'; payload: { bad?: string; good?: string } }
  | { type: 'bisectGood'; payload: { ref?: string } }
  | { type: 'bisectBad'; payload: { ref?: string } }
  | { type: 'bisectSkip' }
  | { type: 'bisectReset' }
  | { type: 'getStats' }
  | { type: 'lsTree'; payload: { ref: string; path?: string } }
  | { type: 'checkFlowStatus' }
  | { type: 'flowInit'; payload: FlowConfig }
  | { type: 'flowAction'; payload: { flowType: string; action: string; name: string } }
  | { type: 'getFlowBranches' }
  | { type: 'getDefaultBranch' }
  | { type: 'getLfsFiles'; payload?: { recheckLocks?: boolean } }
  | { type: 'lfsLock'; payload: { file: string } }
  | { type: 'lfsUnlock'; payload: { file: string; force?: boolean } }
  | { type: 'switchRepo'; payload: { path: string } }
  | { type: 'pushTag'; payload: { name: string; remote?: string } }
  | { type: 'pushAllTags'; payload: { remote?: string } }
  | { type: 'deleteRemoteTag'; payload: { name: string; remote?: string } }
  /** The branch picker's menu (sidebar graph): runs `graphx.<command>`, as the Branches view's menus do. */
  | { type: 'runCommand'; payload: BranchViewCommandRequest }
  | { type: 'copyToClipboard'; payload: { text: string } }
  | { type: 'saveCommitPatch'; payload: { hash: string; paths?: string[] } }
  | { type: 'restoreStashFiles'; payload: { index: number; paths: string[] } }
  | { type: 'compareToWorking'; payload: { hash: string } }
  | { type: 'compareCommits'; payload: { ref1: string; ref2: string } }
  // One file's diff in compare mode; ref2 null = compare ref1 to the working tree.
  | { type: 'getCompareFileDiff'; payload: { ref1: string; ref2: string | null; file: string; oldPath?: string } }
  | { type: 'getImageAtRef'; payload: { ref: string; path: string } }
  | { type: 'continueOperation' }
  | { type: 'refreshConflicts' }
  | { type: 'stageFile'; payload: { file: string } }
  | { type: 'abortOperation' }
  | { type: 'openConflictFile'; payload: { file: string } }
  | { type: 'setUpstream'; payload: { branch: string; remote: string; remoteBranch: string; createRemote?: boolean } }
  | { type: 'openWorktreeInNewWindow'; payload: { path: string } }
  /** Show a worktree's folder in the system file manager. */
  | { type: 'revealWorktree'; payload: { path: string } }
  | { type: 'showNotification'; payload: { message: string } }
  | { type: 'showTagDetails'; payload: { name: string } }
  | { type: 'getUncommittedDiff' }
  | { type: 'getUncommittedFileDiff'; payload: { file: string; staged: boolean } }
  | { type: 'getMultiCommitSections'; payload: { hashes: string[] } }
  /** The avatars asked for while rendering, batched (lib/stores/avatars.svelte.ts). */
  | { type: 'getAvatars'; payload: { emails: string[] } }
  | { type: 'openRemoteInBrowser'; payload: { remote: string } }
  | { type: 'openExternalUrl'; payload: { url: string } }
  | { type: 'openExtensionSettings' }
  | { type: 'getUserDetails' }
  | { type: 'setUserDetails'; payload: { scope: UserConfigScope; name: string; email: string } }
  | { type: 'removeUserDetails'; payload: { scope: UserConfigScope } }
  | { type: 'toggleReflogCommits'; payload: { enabled: boolean } }
  | { type: 'setSimplifyGraph'; payload: { enabled: boolean } }
  | { type: 'setMergeCollapsed'; payload: { hash: string; collapsed: boolean } }
  | { type: 'setAllMergesCollapsed'; payload: { collapsed: boolean } }
  | { type: 'revealHidden'; payload: { hash: string } }
  | { type: 'setUiPref'; payload: Partial<UiPrefs> };

// Messages from Extension → Webview
export type ExtensionMessage =
  | { type: 'logData'; payload: CommitGraphData }
  /** A getLog reply as a change to the payload the webview has (`have`):
   *  rows added below (Load more). Applied with applyGraphAppend, then
   *  handled like logData; a webview not at `base` asks for the log again. */
  | { type: 'logAppend'; payload: GraphAppendData }
  /** The Working Changes row's new counts (a save, a stage): the webview
   *  swaps just that row; the graph's layout doesn't depend on it. */
  | { type: 'workingChanges'; payload: { row: Commit } }
  | { type: 'branchData'; payload: BranchData }
  | { type: 'fullRefresh'; payload: { logData: CommitGraphData; branchData: BranchData } }
  | { type: 'commitDiffData'; payload: { hash?: string; diffs?: DiffData[]; files: Array<{ path: string; status: string; oldPath?: string }> } }
  | { type: 'fileDiffData'; payload: { hash: string; file: string; key?: string; diff: DiffData | null; compare?: { ref1: string; ref2: string | null } } }
  /** Reply to getCommitData (sent only when the commit was found). */
  | { type: 'commitData'; payload: { commit: Commit } }
  | { type: 'commitSignatureData'; payload: { hash: string; signature: CommitSignature } }
  | { type: 'signatureStatuses'; payload: { statuses: Record<string, SignatureStatus> } }
  | { type: 'rebaseCommitsData'; payload: { base: string; commits: Commit[] } }
  | { type: 'activityLogData'; payload: Array<{ command: string; timestamp: string; success: boolean; duration: number }> }
  | { type: 'reflogData'; payload: { entries: Array<{ hash: string; shortHash: string; selector: string; message: string; date: string; dangling: boolean }>; hasMore: boolean } }
  | { type: 'repoChanged'; payload: { what: string } }
  | { type: 'error'; payload: { message: string; command?: string; source?: string } }
  | { type: 'notGitRepo' }
  | { type: 'operationComplete'; payload: { operation: string; success: boolean } }
  | { type: 'operationPaused'; payload: { operation: 'rebase' } }
  | { type: 'bisectResult'; payload: { message: string } }
  /** The repository's bisect state (null = none in progress), sent with every branch refresh. */
  | { type: 'bisectState'; payload: { message: string | null } }
  | { type: 'statsData'; payload: { byAuthor: Array<{ author: string; email: string; count: number }>; byWeekdayHour: Array<{ weekday: number; hour: number; count: number }> } }
  | { type: 'lsTreeData'; payload: { ref: string; path?: string; entries: Array<{ mode: string; type: 'blob' | 'tree'; hash: string; name: string }> } }
  | { type: 'lfsData'; payload: { files: Array<{ oid: string; path: string }>; locks: Array<{ path: string; owner: string; id: string }> } }
  | { type: 'tagDetailsData'; payload: { name: string; hash: string; message?: string; isAnnotated: boolean } }
  | { type: 'setHomeDir'; payload: { homeDir: string } }
  // The active diff editor's right side: repo-relative path (lowercased) and its revision (null = working tree).
  | { type: 'activeDiff'; payload: { path: string; ref: string | null } }
  // Lines added/removed per file path (null = binary); stats null = could not be read.
  | { type: 'commitFileStats'; payload: { hash: string; stats: Record<string, LineStat | null> | null } }
  /** A picture in the avatar folder changed: re-request the avatars shown. */
  | { type: 'avatarsChanged' }
  | { type: 'setInteractiveRebaseMode'; payload: { mode: InteractiveRebaseMode } }
  | { type: 'setDefaults'; payload: ModalDefaults }
  | { type: 'setLoadMoreCount'; payload: { count: number } }
  | { type: 'setGraphStyle'; payload: { style: 'rounded' | 'angular' } }
  | { type: 'setAutoLoadHistory'; payload: { enabled: boolean } }
  | { type: 'setCommitDetailsDefaultTab'; payload: { tab: 'commit' | 'changes' } }
  | { type: 'setShowReflogCommits'; payload: { enabled: boolean } }
  | { type: 'setShowSignatureStatus'; payload: { enabled: boolean } }
  | { type: 'setAvatarMode'; payload: { mode: 'online' | 'local' | 'off' } }
  | { type: 'setDateFormat'; payload: { type: 'absolute' | 'relative'; format: 'default' | 'custom'; pattern: string; locale: string } }
  | { type: 'setBadgeBarThickness'; payload: { width: number } }
  | { type: 'setGraphColors'; payload: { colors: string[] } }
  | { type: 'setCommitLinkRules'; payload: { rules: LinkRule[] } }
  | { type: 'repoList'; payload: { repos: Array<{ path: string; name: string; type: 'root' | 'submodule' | 'nested' }>; active: string } }
  | { type: 'uncommittedDiffData'; payload: { staged: Array<{ path: string; status: string }>; unstaged: Array<{ path: string; status: string }> } }
  | { type: 'multiCommitSectionsData'; payload: { files: Array<{ path: string; status: string }>; sections: Array<{ file: string; commit: string; diff: DiffData }> } }
  /** `bytes` null: the image couldn't be read at that ref. */
  | { type: 'imageData'; payload: { ref: string; path: string; bytes: Uint8Array | null; mimeType: string } }
  /** Answers to getAvatars, those resolved together in one message; `dataUri` null = no picture (initials). */
  | { type: 'avatarData'; payload: { mode: 'online' | 'local' | 'off'; avatars: Array<{ email: string; dataUri: string | null }> } }
  | { type: 'conflictData'; payload: { operation: string; files: Array<{ path: string; resolved: boolean }> } }
  | { type: 'setTreeSettings'; payload: TreeSettings }
  | { type: 'setFileIconTheme'; payload: { theme: FileIconTheme | null; kind: ThemeKind } }
  | { type: 'setSyntaxTheme'; payload: { theme: SyntaxTheme | null; languages: LanguageMaps } }
  | { type: 'revealCommit'; payload: { hash: string; detailsTab?: 'commit' | 'changes' } }
  | { type: 'setUiPrefs'; payload: UiPrefs }
  | { type: 'flowStatus'; payload: FlowStatus }
  | { type: 'flowBranches'; payload: FlowBranches }
  | { type: 'defaultBranch'; payload: { name: string | null } }
  | { type: 'userDetailsData'; payload: UserDetails }
  | { type: 'showModal'; payload: ShowModalPayload };

/** A modal the extension asks the graph webview to open (commands, tree items). */
export type ShowModalPayload =
  | { modal: 'deleteBranch'; branchName: string }
  | { modal: 'deleteTag'; tagName: string }
  | { modal: 'stashDrop'; index: number; message: string }
  | { modal: 'stashPop'; index: number; message: string }
  | { modal: 'renameBranch'; branchName: string }
  | { modal: 'mergeBranch'; branchName: string }
  | { modal: 'createBranch' }
  | { modal: 'createTag' }
  | { modal: 'stashSave' }
  | { modal: 'checkoutRemote'; remoteName: string; localName: string }
  | { modal: 'deleteRemoteTag'; tagName: string }
  | { modal: 'removeWorktree'; path: string; branch: string }
  | { modal: 'deleteRemoteBranch'; remote: string; name: string }
  | { modal: 'addWorktree'; defaultPath: string; startPoint?: string }
  | { modal: 'manageRemotes' }
  | { modal: 'fetch' }
  | { modal: 'pull' }
  | { modal: 'push' };

// --- The Branches view (src/views/branches-webview.ts ↔ webview-ui/src/BranchesApp.svelte) ---

/** A comparison as the Branches view shows it; files null while loading. */
export interface CompareViewState {
  /** New per comparison run, so late line counts / followed diffs of an older one are ignored. */
  id: number;
  title: string;
  files: ChangedFile[] | null;
  error: string | null;
  viewMode: 'tree' | 'list';
}

/** Branches view → extension. */
export type BranchesViewMessage =
  | { type: 'ready' }
  /** The branch the user selected (null: a group or folder), for the toolbar's Compare. */
  | { type: 'selectBranch'; payload: { name: string } | null }
  | { type: 'showRefInGraph'; payload: { hash: string } }
  | { type: 'openRemoteInBrowser'; payload: { name: string } }
  | { type: 'openCompareDiff'; payload: { path: string; oldPath?: string } }
  | { type: 'openCompareFile'; payload: { path: string } }
  /** A right-click menu item: runs `graphx.<command>` with `{ branch }` or `{ remote }`. */
  | { type: 'runCommand'; payload: BranchViewCommandRequest }
  | { type: 'copyToClipboard'; payload: { text: string } }
  /** The comparison's ← row: back to the branches. */
  | { type: 'compareBack' }
  | { type: 'setCompareViewMode'; payload: { mode: 'tree' | 'list' } }
  /** Compare Branches with the ref picked in the view's own picker. */
  | { type: 'compareRefs'; payload: { base: string; compare: string } }
  /** The branch authors' avatars asked for while rendering, batched (lib/stores/avatars.svelte.ts). */
  | { type: 'getAvatars'; payload: { emails: string[] } };

/** Commands the Branches view's right-click menus run (without the `graphx.` prefix). */
export type BranchViewCommand =
  | 'checkoutBranch' | 'mergeBranch' | 'fastForwardBranch' | 'renameBranch' | 'deleteBranch'
  | 'checkoutRemoteBranch' | 'deleteRemoteBranch'
  | 'compareRefs' | 'compareWithCurrent' | 'createBranch'
  | 'openRemoteInBrowser' | 'manageRemotes' | 'removeRemote'
  | 'addWorktreeInGraphView' | 'openWorktree' | 'openWorktreeInFileExplorer' | 'removeWorktreeInGraphView' | 'pruneWorktrees';

/** A menu item's command and its target: a branch, a remote or a worktree (as the native tree items had them). */
export interface BranchViewCommandRequest {
  command: BranchViewCommand;
  branch?: { name: string; remote?: string };
  remote?: { name: string };
  worktree?: { path: string; branch: string };
}

export interface BranchesViewData {
  branches: BranchInfo[];
  remotes: RemoteInfo[];
  worktrees?: Record<string, string>;
  worktreeList?: WorktreeInfo[];
  hereWorktree?: string;
  /** Tag names, newest first (Compare Branches' picker lists them). */
  tags?: string[];
  error?: string;
}

/** Extension → Branches view. */
export type BranchesHostMessage =
  /**
   * `worktrees`: the path of each branch checked out in another worktree;
   * `worktreeList`: every worktree, `hereWorktree` the path of the one this repository is.
   */
  | { type: 'branches'; payload: BranchesViewData }
  /** The sidebar graph's lane colour of each branch it shows, by `branchLabel`. */
  | { type: 'laneColors'; payload: { colors: Record<string, string> } }
  /** Who each branch is attributed to, by full ref (follows `branches`: a background walk). */
  | { type: 'branchCreators'; payload: { creators: Record<string, BranchCreator> } }
  | Extract<ExtensionMessage, { type: 'avatarData' | 'setAvatarMode' }>
  | { type: 'compare'; payload: CompareViewState | null }
  /** Open the view's branch picker to pick what to compare `base` with. */
  | { type: 'pickCompare'; payload: { base: string } }
  | { type: 'compareLineStats'; payload: { id: number; stats: Record<string, LineStat | null> } }
  /** The compared file whose diff is in front (exact path from the list). */
  | { type: 'compareActiveDiff'; payload: { id: number; path: string } }
  | { type: 'setTreeSettings'; payload: TreeSettings }
  | { type: 'setFileIconTheme'; payload: { theme: FileIconTheme | null; kind: ThemeKind } };
