// The branch commands a webview's right-click menu may run (the Branches view,
// and the sidebar graph's branch picker): `gitGraphPlus.<command>` with the
// `{ branch }` / `{ remote }` argument the native tree items had.

import * as vscode from 'vscode';
import type { BranchViewCommand } from '@shared/protocol/messages';

const BRANCH_VIEW_COMMANDS: ReadonlySet<string> = new Set<BranchViewCommand>([
  'checkoutBranch', 'mergeBranch', 'renameBranch', 'deleteBranch',
  'checkoutRemoteBranch', 'deleteRemoteBranch',
  'compareRefs', 'compareWithCurrent', 'createBranch',
  'openRemoteInBrowser', 'manageRemotes', 'removeRemote',
]);

export interface BranchCommandRequest {
  command: BranchViewCommand;
  branch?: { name: string; remote?: string };
  remote?: { name: string };
}

/** Runs a whitelisted branch command; anything else is ignored. */
export function runBranchViewCommand({ command, branch, remote }: BranchCommandRequest): void {
  if (!BRANCH_VIEW_COMMANDS.has(command)) return;
  void vscode.commands.executeCommand(`gitGraphPlus.${command}`, branch ? { branch } : remote ? { remote } : undefined);
}
