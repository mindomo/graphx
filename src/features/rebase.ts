// Rebase (plain, drag-and-drop, interactive, classic), drag-merge and reset.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { buildClassicRebaseCommand } from '../git/classic-rebase';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function rebaseFeature(ctx: FeatureContext) {
  const handlers = {
    rebase: async (message) => {
      await ctx.git.rebase(message.payload.onto, { autostash: message.payload.autostash });
      // Optional follow-up: push the rebased branch. Rebase rewrites history,
      // so this force-pushes with --force-with-lease. A push failure here is
      // non-fatal — the rebase already succeeded — so surface it separately.
      let pushOutcome: 'pushed' | 'no-remote' | 'failed' | null = null;
      if (message.payload.pushAfter) {
        try {
          const result = await ctx.git.pushCurrentBranch({ force: 'with-lease' });
          pushOutcome = result.pushed ? 'pushed' : 'no-remote';
        } catch (err) {
          pushOutcome = 'failed';
          ctx.post({ type: 'error', payload: { message: t('pushAfterRebaseFailed', err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'rebase', success: true },
      });
      const onto = await ctx.abbrev(message.payload.onto);
      if (pushOutcome === 'pushed') {
        vscode.window.showInformationMessage(t('rebasedAndPushed', onto));
      } else if (pushOutcome === 'no-remote') {
        vscode.window.showInformationMessage(t('pushAfterRebaseNoRemote', onto));
      } else {
        vscode.window.showInformationMessage(t('rebased', onto));
      }
      await ctx.refreshAll();
    },

    dragRebase: async (message) => {
      // Drag A onto B = rebase A onto B, leaving A current. Check out the
      // source directly (not via the checkout message) so no "Checked out"
      // notification fires — only the rebase result is announced.
      if (message.payload.stash) {
        await ctx.git.stashSave('Auto-stash before checkout', message.payload.stashUntracked);
      }
      if (message.payload.clean) {
        await ctx.git.clean();
      }
      const dragCurrent = (await ctx.git.branches()).find(b => b.current)?.name;
      if (dragCurrent !== message.payload.source) {
        await ctx.git.checkout(message.payload.source, { force: message.payload.force, merge: message.payload.merge });
      }
      await ctx.git.rebase(message.payload.target);
      ctx.post({ type: 'operationComplete', payload: { operation: 'rebase', success: true } });
      vscode.window.showInformationMessage(
        t('rebasedBranchOnto', message.payload.source, message.payload.target),
      );
      await ctx.refreshAll();
    },

    dragMerge: async (message) => {
      // Drag A onto B = merge A into B (always --no-ff), leaving B current.
      // Check out the target directly so no "Checked out" notification fires.
      if (message.payload.stash) {
        await ctx.git.stashSave('Auto-stash before checkout', message.payload.stashUntracked);
      }
      if (message.payload.clean) {
        await ctx.git.clean();
      }
      const mergeCurrent = (await ctx.git.branches()).find(b => b.current)?.name;
      if (mergeCurrent !== message.payload.target) {
        await ctx.git.checkout(message.payload.target, { force: message.payload.force, merge: message.payload.merge });
      }
      await ctx.git.merge(message.payload.source, { noFf: true });
      ctx.post({ type: 'operationComplete', payload: { operation: 'merge', success: true } });
      vscode.window.showInformationMessage(
        t('mergedBranchInto', message.payload.source, message.payload.target),
      );
      await ctx.refreshAll();
    },

    abortRebase: async () => {
      await ctx.git.abortRebase();
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'abortRebase', success: true },
      });
      await ctx.refreshAll();
    },

    continueRebase: async () => {
      await ctx.git.continueRebase();
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'continueRebase', success: true },
      });
      await ctx.refreshAll();
    },

    skipRebase: async () => {
      await ctx.git.skipRebase();
      ctx.post({ type: 'operationComplete', payload: { operation: 'skipRebase', success: true } });
      await ctx.refreshAll();
    },

    interactiveRebase: async (message) => {
      await ctx.git.interactiveRebase(message.payload.base, message.payload.todos);
      ctx.post({ type: 'operationComplete', payload: { operation: 'interactiveRebase', success: true } });
      // A squash routes through this same backend; surface a dedicated
      // confirmation, otherwise a generic one so the rebase never completes
      // silently.
      if (message.payload.squashCount) {
        vscode.window.showInformationMessage(t('squashed', String(message.payload.squashCount)));
      } else {
        vscode.window.showInformationMessage(t('interactiveRebaseComplete'));
      }
      await ctx.refreshAll();
    },

    runClassicRebase: async (message) => {
      const command = buildClassicRebaseCommand(message.payload.base);
      if (!command) { return; }
      const name = 'Git Graph Next Rebase';
      const terminal =
        vscode.window.terminals.find(t => t.name === name && t.exitStatus === undefined)
        ?? vscode.window.createTerminal({ name, cwd: ctx.repoPath });
      terminal.show();
      terminal.sendText(command, true);
    },

    getRebaseCommits: async (message) => {
      const rebaseCommits = await ctx.git.getRebaseCommits(message.payload.base);
      ctx.post({ type: 'rebaseCommitsData', payload: { base: message.payload.base, commits: rebaseCommits } });
    },

    reset: async (message) => {
      await ctx.git.reset(message.payload.ref, message.payload.mode);
      ctx.post({ type: 'operationComplete', payload: { operation: 'reset', success: true } });
      vscode.window.showInformationMessage(t('resetComplete', await ctx.abbrev(message.payload.ref)));
      await ctx.refreshAll();
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
