// Worktrees: add, remove, open, list, prune.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function worktreesFeature(ctx: FeatureContext) {
  const handlers = {
    worktreeAdd: async (message) => {
      const homeDir = process.env.HOME || process.env.USERPROFILE || '';
      const wtPath = ctx.assertSafeArgPath(
        message.payload.path.replace(/^~/, homeDir),
        'worktreeAdd',
      );
      await ctx.git.worktreeAdd(wtPath, message.payload.branch, message.payload.newBranch);
      ctx.post({ type: 'operationComplete', payload: { operation: 'worktreeAdd', success: true } });
      vscode.window.showInformationMessage(t('worktreeAdded', message.payload.path));
      await ctx.refreshAll();
    },

    worktreeRemove: async (message) => {
      await ctx.git.worktreeRemove(message.payload.path);
      // Delete linked branch after worktree is removed
      if (message.payload.deleteBranch) {
        await ctx.git.deleteBranch(message.payload.deleteBranch, true);
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'worktreeRemove', success: true } });
      vscode.window.showInformationMessage(t('worktreeRemoved'));
      await ctx.refreshAll();
    },

    openWorktreeInNewWindow: async (message) => {
      const resolved = ctx.assertSafeArgPath(
        message.payload.path.replace(/^~/, process.env.HOME || process.env.USERPROFILE || ''),
        'openWorktreeInNewWindow',
      );
      const wtUri = vscode.Uri.file(resolved);
      await vscode.commands.executeCommand('vscode.openFolder', wtUri, true);
    },

    getWorktrees: async () => {
      const worktrees = await ctx.git.worktreeList();
      ctx.post({ type: 'worktreeData', payload: worktrees });
    },

    pruneWorktrees: async () => {
      await ctx.git.worktreePrune();
      ctx.post({ type: 'operationComplete', payload: { operation: 'pruneWorktrees', success: true } });
      await ctx.refreshAll();
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
