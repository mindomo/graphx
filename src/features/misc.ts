// Small requests: user identity, clipboard, notifications, links, settings, activity log.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function miscFeature(ctx: FeatureContext) {
  const handlers = {
    getUserDetails: async () => {
      ctx.post({ type: 'userDetailsData', payload: await ctx.git.getUserDetails() });
    },

    setUserDetails: async (message) => {
      const { scope, name, email } = message.payload;
      await ctx.git.setUserIdentity(scope, name, email);
      ctx.post({ type: 'operationComplete', payload: { operation: 'setUserDetails', success: true } });
      vscode.window.showInformationMessage(t(scope === 'global' ? 'userDetailsSavedGlobal' : 'userDetailsSavedLocal'));
    },

    removeUserDetails: async (message) => {
      const { scope } = message.payload;
      await ctx.git.unsetUserIdentity(scope);
      ctx.post({ type: 'operationComplete', payload: { operation: 'removeUserDetails', success: true } });
      vscode.window.showInformationMessage(t(scope === 'global' ? 'userDetailsRemovedGlobal' : 'userDetailsRemovedLocal'));
    },

    copyToClipboard: async (message) => {
      await vscode.env.clipboard.writeText(message.payload.text);
      ctx.post({ type: 'operationComplete', payload: { operation: 'copied', success: true } });
    },

    showNotification: async (message) => {
      vscode.window.showInformationMessage(message.payload.message);
    },

    openExternalUrl: async (message) => {
      const url = message.payload?.url;
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
      }
    },

    openExtensionSettings: async () => {
      // Opens VS Code Settings pre-filtered to this extension's settings.
      await vscode.commands.executeCommand('gitGraphPlus.openSettings');
    },

    getActivityLog: async () => {
      ctx.post({ type: 'activityLogData', payload: ctx.git.getActivityLog() });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
