// Fetch, pull and push (branches and tags).
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function syncFeature(ctx: FeatureContext) {
  const handlers = {
    fetch: async (message) => {
      await ctx.git.fetch(message.payload.remote, { prune: message.payload.prune });
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'fetch', success: true },
      });
      vscode.window.showInformationMessage(t('fetched'));
      ctx.maybeWriteCommitGraph();
      await ctx.refreshAll();
    },

    integrate: async (message) => {
      const { target, mode } = message.payload;
      const branch = (await ctx.git.branches()).find(b => b.current && !b.remote)?.name ?? 'HEAD';
      await ctx.git.integrate(target, mode);
      ctx.post({ type: 'operationComplete', payload: { operation: 'integrate', success: true } });
      const shown = await ctx.abbrev(target);
      const done = mode === 'ff' ? t('integrateFastForwarded', branch, shown)
        : mode === 'rebase' ? t('integrateRebased', branch, shown)
        : t('integrateMerged', shown, branch);
      vscode.window.setStatusBarMessage(done, 4000);
      await ctx.refreshAll();
    },

    pull: async (message) => {
      if (message.payload.stash) {
        await ctx.git.stashSave('Auto-stash before pull');
      }
      try {
        await ctx.git.pull(message.payload.remote, message.payload.branch, { rebase: message.payload.rebase });
      } finally {
        if (message.payload.stash) {
          try {
            await ctx.git.stashPop(0);
          } catch {
            ctx.post({ type: 'error', payload: { message: t('stashPopAfterPullFailed') } });
          }
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'pull', success: true },
      });
      vscode.window.showInformationMessage(t('pulled'));
      ctx.maybeWriteCommitGraph();
      await ctx.refreshAll();
    },

    push: async (message) => {
      if (message.payload.commit) {
        // "Push up to here": only the commits up to this one leave.
        await ctx.git.pushCommit(message.payload.commit, message.payload.remote, { force: message.payload.force });
      } else if (!message.payload.remote && !message.payload.branch) {
        // The webview omits remote/branch when it detects an upstream.
        // Route through the branch-aware helper so a branch renamed since
        // the upstream was configured is published under its real name
        // (a bare `git push` is rejected by git in that case, #97).
        await ctx.git.pushCurrentBranch({ force: message.payload.force });
      } else {
        await ctx.git.push(message.payload.remote, message.payload.branch, { force: message.payload.force, setUpstream: message.payload.setUpstream });
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'push', success: true },
      });
      vscode.window.showInformationMessage(t('pushed'));
      await ctx.refreshAll();
    },

    pushTag: async (message) => {
      if (message.payload.remote) {
        await ctx.git.pushTag(message.payload.name, message.payload.remote);
      } else {
        await ctx.git.pushTagToAllRemotes(message.payload.name);
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'pushTag', success: true } });
    },

    pushAllTags: async (message) => {
      await ctx.git.pushAllTags(message.payload.remote);
      ctx.post({ type: 'operationComplete', payload: { operation: 'pushAllTags', success: true } });
    },

    deleteRemoteTag: async (message) => {
      if (message.payload.remote) {
        await ctx.git.deleteRemoteTag(message.payload.name, message.payload.remote);
      } else {
        await ctx.git.deleteTagFromAllRemotes(message.payload.name);
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'deleteRemoteTag', success: true } });
      await ctx.refreshAll();
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
