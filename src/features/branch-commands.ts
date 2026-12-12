// The branch commands a webview's right-click menu may run (the Branches view,
// and the sidebar graph's branch picker): `graphx.<command>` with the
// `{ branch }` / `{ remote }` / `{ worktree }` argument the native tree items had.

import * as vscode from 'vscode';
import type { BranchViewCommand, BranchViewCommandRequest } from '@shared/protocol/messages';

const BRANCH_VIEW_COMMANDS: ReadonlySet<string> = new Set<BranchViewCommand>([
  'checkoutBranch', 'mergeBranch', 'fastForwardBranch', 'renameBranch', 'deleteBranch',
  'checkoutRemoteBranch', 'deleteRemoteBranch',
  'compareRefs', 'compareWithCurrent', 'createBranch',
  'openRemoteInBrowser', 'manageRemotes', 'removeRemote',
  'addWorktreeInGraphView', 'openWorktree', 'openWorktreeInFileExplorer', 'removeWorktreeInGraphView', 'pruneWorktrees',
]);

export type BranchCommandRequest = BranchViewCommandRequest;

/** Runs a whitelisted branch command; anything else is ignored. */
export function runBranchViewCommand({ command, branch, remote, worktree }: BranchCommandRequest): void {
  if (!BRANCH_VIEW_COMMANDS.has(command)) return;
  const arg = branch ? { branch } : remote ? { remote } : worktree ? { worktree } : undefined;
  void vscode.commands.executeCommand(`graphx.${command}`, arg);
}
