// Stashes: save, apply/pop, drop, rename, restore files.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import * as path from 'path';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function stashFeature(ctx: FeatureContext) {
  const handlers = {
    stashSave: async (message) => {
      const beforeCount = (await ctx.git.stashList()).length;
      await ctx.git.stashSave(message.payload.message, message.payload.includeUntracked, message.payload.keepIndex);
      const afterCount = (await ctx.git.stashList()).length;
      if (afterCount > beforeCount) {
        ctx.post({ type: 'operationComplete', payload: { operation: 'stashSave', success: true } });
        vscode.window.showInformationMessage(t('changesStashed'));
      } else {
        ctx.post({ type: 'error', payload: { message: t('noChangesToStash') } });
      }
      await ctx.refreshAll();
    },

    stashApply: async (message) => {
      if (message.payload.drop) {
        await ctx.git.stashPop(message.payload.index);
      } else {
        await ctx.git.stashApply(message.payload.index);
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'stashApply', success: true } });
      vscode.window.showInformationMessage(t(message.payload.drop ? 'stashPopped' : 'stashApplied'));
      await ctx.refreshAll();
    },

    stashDrop: async (message) => {
      await ctx.git.stashDrop(message.payload.index);
      ctx.post({ type: 'operationComplete', payload: { operation: 'stashDrop', success: true } });
      vscode.window.showInformationMessage(t('stashDropped'));
      await ctx.refreshAll();
    },

    stashRename: async (message) => {
      await ctx.git.stashRename(message.payload.index, message.payload.message);
      await ctx.refreshAll();
    },

    restoreStashFiles: async (message) => {
      const { index, paths: stashPaths } = message.payload;
      await ctx.git.stashRestoreFiles(index, stashPaths);
      ctx.post({ type: 'operationComplete', payload: { operation: 'restoreStashFiles', success: true } });
      // List up to 3 file names; collapse the rest into a "+N more" suffix
      // so the toast stays a single readable line.
      const MAX_LISTED = 3;
      const names = stashPaths.map(p => path.basename(p));
      let fileList = names.slice(0, MAX_LISTED).join(', ');
      if (names.length > MAX_LISTED) {
        fileList += t('stashFilesRestoredMore', String(names.length - MAX_LISTED));
      }
      vscode.window.showInformationMessage(
        t('stashFilesRestored', String(stashPaths.length), `stash@{${index}}`, fileList),
      );
      await ctx.refreshAll();
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
