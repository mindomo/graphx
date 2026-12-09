// Tags: create, delete, details.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function tagsFeature(ctx: FeatureContext) {
  const handlers = {
    createTag: async (message) => {
      await ctx.git.createTag(message.payload.name, message.payload.ref, message.payload.message);
      ctx.post({ type: 'operationComplete', payload: { operation: 'createTag', success: true } });
      vscode.window.showInformationMessage(t('tagCreated', message.payload.name));
      await ctx.refreshAll();
    },

    deleteTag: async (message) => {
      await ctx.git.deleteTag(message.payload.name);
      ctx.post({ type: 'operationComplete', payload: { operation: 'deleteTag', success: true } });
      vscode.window.showInformationMessage(t('tagDeleted', message.payload.name));
      await ctx.refreshAll();
    },

    showTagDetails: async (message) => {
      const tags = await ctx.git.tags();
      const tag = tags.find(t => t.name === message.payload.name);
      if (tag) {
        ctx.post({ type: 'tagDetailsData', payload: tag });
      }
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
