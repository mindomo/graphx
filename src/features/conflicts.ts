// A paused merge/rebase/cherry-pick: resolve conflicts, continue, abort.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import type { FeatureContext, HandlerTable } from './context';

export function conflictsFeature(ctx: FeatureContext) {
  const handlers = {
    stageFile: async (message) => {
      await ctx.git.stageFile(message.payload.file);
      // Refresh conflict status after staging
      if (ctx.allConflictFiles.length > 0) {
        const [stillConflicting, opState] = await Promise.all([
          ctx.git.getConflictFiles(),
          ctx.git.getOperationState(),
        ]);
        const conflictSet = new Set(stillConflicting);
        if (opState.type) {
          ctx.post({
            type: 'conflictData',
            payload: {
              operation: opState.type,
              files: ctx.allConflictFiles.map(f => ({ path: f, resolved: !conflictSet.has(f) })),
            },
          });
        }
      }
    },

    refreshConflicts: async () => {
      if (ctx.allConflictFiles.length > 0) {
        const [stillConflicting, opState] = await Promise.all([
          ctx.git.getConflictFiles(),
          ctx.git.getOperationState(),
        ]);
        const conflictSet = new Set(stillConflicting);
        if (opState.type) {
          ctx.post({
            type: 'conflictData',
            payload: {
              operation: opState.type,
              files: ctx.allConflictFiles.map(f => ({ path: f, resolved: !conflictSet.has(f) })),
            },
          });
        }
      }
    },

    continueOperation: async () => {
      await ctx.git.continueOperation();
      // A step can succeed without finishing the operation: `rebase --continue`
      // stops at the next `edit` commit with exit 0. Report what git actually
      // left behind, not a blanket success. (A new conflict exits non-zero and
      // is reported by the catch below.)
      const opState = await ctx.git.getOperationState();
      ctx.allConflictFiles = [];
      if (opState.type === 'rebase') {
        ctx.post({ type: 'operationPaused', payload: { operation: 'rebase' } });
      } else {
        ctx.post({ type: 'operationComplete', payload: { operation: 'continue', success: true } });
      }
      await ctx.refreshAll();
    },

    abortOperation: async () => {
      await ctx.git.abortOperation();
      ctx.allConflictFiles = [];
      ctx.post({ type: 'operationComplete', payload: { operation: 'abort', success: true } });
      await ctx.refreshAll();
    },

    openConflictFile: async (message) => {
      const fullPath = ctx.resolveRepoRelativePath(message.payload.file, 'openConflictFile');
      const fileUri = vscode.Uri.file(fullPath);
      // Follow the native git.mergeEditor preference (#67): only try the
      // 3-way merge editor when it is enabled (the VS Code default).
      const useMergeEditor = vscode.workspace.getConfiguration('git').get<boolean>('mergeEditor', true);
      if (useMergeEditor) {
        // Try to open in VS Code's 3-way merge editor, fallback to normal editor
        try {
          await vscode.commands.executeCommand('git.openMergeEditor', fileUri);
        } catch {
          await vscode.window.showTextDocument(fileUri);
        }
      } else {
        await vscode.window.showTextDocument(fileUri);
      }
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
