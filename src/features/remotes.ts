// Remotes: add, remove, change URL, open in the browser.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { openRemoteInBrowser } from '../utils/open-remote';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function remotesFeature(ctx: FeatureContext) {
  const handlers = {
    addRemote: async (message) => {
      await ctx.git.addRemote(message.payload.name, message.payload.url);
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'addRemote', success: true },
      });
      vscode.window.showInformationMessage(t('remoteAdded', message.payload.name));
      await ctx.refreshAll();
    },

    removeRemote: async (message) => {
      await ctx.git.removeRemote(message.payload.name);
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'removeRemote', success: true },
      });
      vscode.window.showInformationMessage(t('remoteRemoved', message.payload.name));
      await ctx.refreshAll();
    },

    setRemoteUrl: async (message) => {
      await ctx.git.setRemoteUrl(message.payload.name, message.payload.url);
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'setRemoteUrl', success: true },
      });
      vscode.window.showInformationMessage(t('remoteUrlChanged', message.payload.name));
      await ctx.refreshAll();
    },

    openRemoteInBrowser: async (message) => {
      await openRemoteInBrowser(ctx.git, message.payload.remote);
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
