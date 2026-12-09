// Branches: checkout, create, delete, rename, upstream, fast-forward, merge.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { splitUpstreamRef } from '../git/git-parser';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function branchesFeature(ctx: FeatureContext) {
  const handlers = {
    checkout: async (message) => {
      // "Stash and checkout" sets the local changes aside and leaves them
      // in the stash — it must not pop them back, which would carry them
      // onto the target branch (identical to "keep changes and checkout").
      if (message.payload.stash) {
        await ctx.git.stashSave('Auto-stash before checkout', message.payload.stashUntracked);
      }
      if (message.payload.clean) {
        await ctx.git.clean();
      }
      await ctx.git.checkout(message.payload.ref, { force: message.payload.force, merge: message.payload.merge });
      if (message.payload.pullAfter) {
        await ctx.git.pull();
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'checkout', success: true },
      });
      const checkedOutRef = await ctx.abbrev(message.payload.ref);
      vscode.window.showInformationMessage(t('checkedOut', checkedOutRef));
      if (message.payload.stash) {
        vscode.window.showInformationMessage(t('changesStashed'));
      }
      await ctx.refreshAll();
    },

    createBranch: async (message) => {
      if (message.payload.checkout) {
        // Same as checkout: stashing sets changes aside; do not pop them back.
        if (message.payload.stash) {
          await ctx.git.stashSave('Auto-stash before checkout', message.payload.stashUntracked);
        }
        if (message.payload.clean) {
          await ctx.git.clean();
        }
        await ctx.git.createAndCheckoutBranch(message.payload.name, message.payload.startPoint, { merge: message.payload.merge });
      } else {
        await ctx.git.createBranch(message.payload.name, message.payload.startPoint);
      }
      // Optional follow-up: publish the new branch to the default remote
      // with -u. Non-fatal — the branch already exists locally.
      if (message.payload.publish) {
        try {
          await ctx.git.publishBranch(message.payload.name);
        } catch (err) {
          ctx.post({ type: 'error', payload: { message: t('publishBranchFailed', message.payload.name, err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'createBranch', success: true },
      });
      vscode.window.showInformationMessage(
        message.payload.checkout
          ? t('branchCreatedAndCheckedOut', message.payload.name)
          : t('branchCreated', message.payload.name)
      );
      if (message.payload.checkout && message.payload.stash) {
        vscode.window.showInformationMessage(t('changesStashed'));
      }
      await ctx.refreshAll();
    },

    deleteBranch: async (message) => {
      // Remove linked worktree first (branch can't be deleted while in use by a worktree)
      if (message.payload.worktreePath) {
        await ctx.git.worktreeRemove(message.payload.worktreePath, true);
      }
      await ctx.git.deleteBranch(message.payload.name, message.payload.force);
      // Delete remote branch if requested
      if (message.payload.deleteRemote) {
        const branches = await ctx.git.branches();
        const localInfo = branches.find(b => !b.remote && b.name === message.payload.name);
        if (localInfo?.upstream) {
          const remoteNames = (await ctx.git.remotes()).map(r => r.name);
          const { remote, branch } = splitUpstreamRef(localInfo.upstream, remoteNames);
          await ctx.git.deleteRemoteBranch(branch, remote);
        } else {
          // Fallback: try origin
          try { await ctx.git.deleteRemoteBranch(message.payload.name); } catch { /* ignore */ }
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'deleteBranch', success: true },
      });
      vscode.window.showInformationMessage(t('branchDeleted', message.payload.name));
      await ctx.refreshAll();
    },

    deleteRemoteBranch: async (message) => {
      await ctx.git.deleteRemoteBranch(message.payload.name, message.payload.remote);
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'deleteRemoteBranch', success: true },
      });
      vscode.window.showInformationMessage(t('remoteBranchDeleted', message.payload.remote, message.payload.name));
      await ctx.refreshAll();
    },

    renameBranch: async (message) => {
      await ctx.git.renameBranch(message.payload.oldName, message.payload.newName);
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'renameBranch', success: true },
      });
      vscode.window.showInformationMessage(t('branchRenamed', message.payload.newName));
      await ctx.refreshAll();
    },

    setUpstream: async (message) => {
      await ctx.git.setUpstream(message.payload.branch, message.payload.remote, message.payload.remoteBranch, { createRemote: message.payload.createRemote });
      ctx.post({ type: 'operationComplete', payload: { operation: 'setUpstream', success: true } });
      await ctx.refreshAll();
    },

    fastForward: async (message) => {
      if (message.payload.noCheckout) {
        // Update the (non-current) branch in place without switching to it.
        // Pure ref fast-forward — the working tree and current branch are
        // untouched, so no stash/clean dance is needed.
        await ctx.git.fastForwardRef(message.payload.local, message.payload.remote);
      } else {
        // Fast-forward is a sync (like pull, and git's `merge --autostash`):
        // stash so the working tree is clean for the ff-merge, then pop to
        // restore the changes — unlike a plain checkout, which sets them aside.
        if (message.payload.stash) {
          await ctx.git.stashSave('Auto-stash before fast-forward', message.payload.stashUntracked);
        }
        if (message.payload.clean) {
          await ctx.git.clean();
        }
        try {
          await ctx.git.checkout(message.payload.local, {});
          await ctx.git.merge(message.payload.remote, { ffOnly: true });
        } finally {
          if (message.payload.stash) {
            try {
              await ctx.git.stashPop(0);
            } catch {
              ctx.post({ type: 'error', payload: { message: t('stashPopAfterFastForwardFailed') } });
            }
          }
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'checkout', success: true },
      });
      vscode.window.showInformationMessage(t('fastForwarded', message.payload.local, message.payload.remote));
      await ctx.refreshAll();
    },

    merge: async (message) => {
      await ctx.git.merge(message.payload.branch, { noFf: message.payload.noFf, ffOnly: message.payload.ffOnly, squash: message.payload.squash });
      // Optional follow-ups. A merge creates a new commit (no history
      // rewrite) so the push needs no force. Both follow-ups are non-fatal:
      // the merge already succeeded, so surface failures separately.
      if (message.payload.deleteSource) {
        try {
          await ctx.git.deleteBranch(message.payload.branch);
        } catch (err) {
          ctx.post({ type: 'error', payload: { message: t('deleteSourceAfterMergeFailed', message.payload.branch, err instanceof Error ? err.message : String(err)) } });
        }
      }
      let pushFailed = false;
      if (message.payload.pushAfter) {
        try {
          await ctx.git.pushCurrentBranch();
        } catch (err) {
          pushFailed = true;
          ctx.post({ type: 'error', payload: { message: t('pushAfterMergeFailed', err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'merge', success: true },
      });
      if (message.payload.pushAfter && !pushFailed) {
        vscode.window.showInformationMessage(t('mergedAndPushed', message.payload.branch));
      } else {
        vscode.window.showInformationMessage(t('merged', message.payload.branch));
      }
      await ctx.refreshAll();
    },

    abortMerge: async () => {
      await ctx.git.abortMerge();
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'abortMerge', success: true },
      });
      await ctx.refreshAll();
    },

    getDefaultBranch: async () => {
      const name = await ctx.git.defaultBranch();
      ctx.post({ type: 'defaultBranch', payload: { name } });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
