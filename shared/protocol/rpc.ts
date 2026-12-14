// Request/response calls from a webview to the extension host. A request
// carries an id; the host answers it with one `rpcResult` for that id (a
// result, or an error), and drops it when the webview sends `rpcCancel`.
// Pushed state (logs, branches, settings) stays an ExtensionMessage event.
//
// Add a method by declaring it here and giving MainPanel a handler for it
// (the handler table's type lists every method, so a missing one is a type
// error); call it from the webview with `request()` in lib/host.ts.

import type { GrammarRegistration } from '../model/theme';
import type { BranchCreator, LineStat, RemoteBranchMergeState } from '../model/git';

/** What merging/rebasing/cherry-picking would conflict on (`git merge-tree`). */
export interface ConflictPrediction {
  hasConflict: boolean;
  files: string[];
  /** The file list was capped. */
  truncated?: boolean;
}

export interface RpcMethods {
  /** Whether the working tree or index has changes. */
  checkDirty: { params: void; result: boolean };
  /** Conflicts of merging `theirs` into `ours` (mode 'rebase': rebasing `ours` onto `theirs`). */
  predictConflicts: { params: { ours: string; theirs: string; mode?: 'rebase'; mergeBase?: string }; result: ConflictPrediction };
  /** Conflicts of cherry-picking `commits` onto HEAD, in order. */
  predictCherryPickConflicts: { params: { commits: string[] }; result: ConflictPrediction };
  /** Message bodies of commits (graph payloads leave them out); hash → body, unknown hashes left out. */
  commitBodies: { params: { hashes: string[] }; result: Record<string, string> };
  /** The loaded graph commits whose body contains `query` (lowercase substring, as the search bar matches the rest). */
  searchBodies: { params: { query: string }; result: string[] };
  /** Lines added/removed per uncommitted file (path → counts, null = binary); `untracked`: the untracked files to count from disk. */
  workingLineStats: { params: { untracked: string[] }; result: { staged: Record<string, LineStat | null>; unstaged: Record<string, LineStat | null> } };
  /** Who each branch is attributed to, by full ref (refs/heads/x, refs/remotes/origin/x); cached per set of branch tips. */
  branchCreators: { params: void; result: Record<string, BranchCreator> };
  /** Whether `<remote>/<name>`'s work is in its remote's default branch (remote-tracking refs, no fetch). */
  remoteBranchMergeState: { params: { remote: string; name: string }; result: RemoteBranchMergeState };
  /** The TextMate grammar an installed extension contributes for a language id (null: none). */
  getGrammar: { params: { languageId: string }; result: GrammarRegistration[] | null };
}

export type RpcMethod = keyof RpcMethods;
export type RpcParams<M extends RpcMethod> = RpcMethods[M]['params'];
export type RpcResult<M extends RpcMethod> = RpcMethods[M]['result'];

export type RpcRequest = { [M in RpcMethod]: { type: 'rpc'; id: number; method: M; params: RpcParams<M> } }[RpcMethod];
export interface RpcCancel { type: 'rpcCancel'; id: number }
export type RpcResponse =
  | { type: 'rpcResult'; id: number; ok: true; result: unknown }
  | { type: 'rpcResult'; id: number; ok: false; error: string };
