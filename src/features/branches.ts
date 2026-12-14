// Branches: checkout, create, delete, rename, upstream, fast-forward, merge.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import { splitUpstreamRef } from '../git/git-parser';
import { GitError } from '../git/git-error';
import type { RemoteBranchMergeState } from '../git/types';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';
import { runBranchViewCommand } from './branch-commands';

/**
 * The commit to lease the remote delete on when `<remote>/<name>` can go
 * without losing work (merged into its remote's default branch, or its changes
 * there as other commits); otherwise throws, saying why, before anything is
 * deleted.
 */
export function assertMerged(state: RemoteBranchMergeState, remote: string, name: string): string {
  const ref = `${remote}/${name}`;
  if ((state.state === 'merged' || state.state === 'equivalent') && state.tip) return state.tip;
  if (state.state === 'unmerged') throw new Error(t('remoteBranchNotMerged', ref, state.unmerged ?? 0, state.into ?? ''));
  if (state.reason === 'isDefault') throw new Error(t('remoteBranchIsDefault', ref, remote));
  if (state.reason === 'noDefault') throw new Error(t('remoteBranchNoDefault', ref, remote));
  throw new Error(t('remoteBranchNotFetched', ref));
}

export function branchesFeature(ctx: FeatureContext) {
  /** `git push --delete`, leased on `expect` when given; a remote that moved since the last fetch is reported plainly. */
  const deleteRemote = async (name: string, remote: string, expect?: string) => {
    try {
      await ctx.git.deleteRemoteBranch(name, remote, { expect });
    } catch (err) {
      if (expect && err instanceof GitError && /stale info/i.test(err.stderr)) throw new Error(t('remoteBranchMoved', `${remote}/${name}`), { cause: err });
      throw err;
    }
  };

  const handlers = {
    runCommand: async (message) => {
      runBranchViewCommand(message.payload);
    },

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
      const { name, force } = message.payload;
      // The remote copy: its upstream, else the same name on the default push
      // remote. Checked before anything is deleted; force (-D) covers it too.
      let remoteCopy: { remote: string; branch: string; upstream: boolean; expect?: string } | undefined;
      if (message.payload.deleteRemote) {
        const localInfo = (await ctx.git.branches()).find(b => !b.remote && b.name === name);
        if (localInfo?.upstream) {
          const remoteNames = (await ctx.git.remotes()).map(r => r.name);
          remoteCopy = { ...splitUpstreamRef(localInfo.upstream, remoteNames), upstream: true };
        } else {
          remoteCopy = { remote: await ctx.git.pushRemoteOr(undefined, 'push --delete'), branch: name, upstream: false };
        }
        if (!force) {
          const state = await ctx.git.remoteBranchMergeState(remoteCopy.branch, remoteCopy.remote);
          // Without an upstream the remote copy is only a guess: one that was
          // never fetched is left alone rather than deleted unchecked.
          if (!remoteCopy.upstream && state.reason === 'missing') remoteCopy = undefined;
          else remoteCopy.expect = assertMerged(state, remoteCopy.remote, remoteCopy.branch);
        }
      }
      // Remove linked worktree first (branch can't be deleted while in use by a worktree)
      if (message.payload.worktreePath) {
        await ctx.git.worktreeRemove(message.payload.worktreePath, true);
      }
      await ctx.git.deleteBranch(name, force);
      if (remoteCopy?.upstream) {
        await deleteRemote(remoteCopy.branch, remoteCopy.remote, remoteCopy.expect);
      } else if (remoteCopy) {
        // The guessed copy may not exist there: nothing to report.
        try {
          await deleteRemote(remoteCopy.branch, remoteCopy.remote, remoteCopy.expect);
        } catch (err) {
          if (!(err instanceof GitError && /remote ref does not exist/i.test(err.stderr))) throw err;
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
      const { name, remote, force } = message.payload;
      const expect = force ? undefined : assertMerged(await ctx.git.remoteBranchMergeState(name, remote), remote, name);
      await deleteRemote(name, remote, expect);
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

    getDefaultBranch: async () => {
      const name = await ctx.git.defaultBranch();
      ctx.post({ type: 'defaultBranch', payload: { name } });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
