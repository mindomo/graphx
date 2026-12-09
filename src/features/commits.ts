// Commit operations (amend, cherry-pick, revert, fixup/squash, reverse changes, patch) and commit data.
// Handlers for the graph webview's messages (see context.ts).

import * as vscode from 'vscode';
import * as path from 'path';
import { t } from '../utils/l10n';
import type { FeatureContext, HandlerTable } from './context';

export function commitsFeature(ctx: FeatureContext) {
  const handlers = {
    amendCommit: async (message) => {
      await ctx.git.amendCommit(message.payload);
      // Optional follow-up: amend rewrites HEAD, so the push force-pushes
      // with --force-with-lease. Non-fatal — the amend already succeeded.
      let amendPushFailed = false;
      if (message.payload.pushAfter) {
        try {
          await ctx.git.pushCurrentBranch({ force: 'with-lease' });
        } catch (err) {
          amendPushFailed = true;
          ctx.post({ type: 'error', payload: { message: t('pushAfterAmendFailed', err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({
        type: 'operationComplete',
        payload: { operation: 'amendCommit', success: true },
      });
      if (message.payload.pushAfter && !amendPushFailed) {
        vscode.window.showInformationMessage(t('commitAmendedAndPushed'));
      } else {
        vscode.window.showInformationMessage(t('commitAmended'));
      }
      await ctx.refreshAll();
    },

    cherryPick: async (message) => {
      // `commits` (oldest→newest) carries a multi-commit selection; fall back
      // to the single `commit` for the original single-commit flow.
      const picks = message.payload.commits ?? [message.payload.commit];
      await ctx.git.cherryPick(picks, { noCommit: message.payload.noCommit });
      // Optional follow-up push (only meaningful when a commit was created).
      // A cherry-pick adds a new commit, so the push needs no force.
      let cherryPushFailed = false;
      if (message.payload.pushAfter && !message.payload.noCommit) {
        try {
          await ctx.git.pushCurrentBranch();
        } catch (err) {
          cherryPushFailed = true;
          ctx.post({ type: 'error', payload: { message: t('pushAfterCherryPickFailed', err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'cherryPick', success: true } });
      const cherryLabel = picks.length > 1
        ? t('nCommits', String(picks.length))
        : await ctx.abbrev(picks[0]);
      if (message.payload.pushAfter && !message.payload.noCommit && !cherryPushFailed) {
        vscode.window.showInformationMessage(t('cherryPickedAndPushed', cherryLabel));
      } else {
        vscode.window.showInformationMessage(t('cherryPicked', cherryLabel));
      }
      await ctx.refreshAll();
    },

    revert: async (message) => {
      await ctx.git.revert(message.payload.commit, { noCommit: message.payload.noCommit });
      // Optional follow-up push (only meaningful when a commit was created).
      // A revert adds a new commit, so the push needs no force.
      let revertPushFailed = false;
      if (message.payload.pushAfter && !message.payload.noCommit) {
        try {
          await ctx.git.pushCurrentBranch();
        } catch (err) {
          revertPushFailed = true;
          ctx.post({ type: 'error', payload: { message: t('pushAfterRevertFailed', err instanceof Error ? err.message : String(err)) } });
        }
      }
      ctx.post({ type: 'operationComplete', payload: { operation: 'revert', success: true } });
      if (message.payload.pushAfter && !message.payload.noCommit && !revertPushFailed) {
        vscode.window.showInformationMessage(t('revertedAndPushed', await ctx.abbrev(message.payload.commit)));
      } else {
        vscode.window.showInformationMessage(t('reverted', await ctx.abbrev(message.payload.commit)));
      }
      await ctx.refreshAll();
    },

    commitFixup: async (message) => {
      await ctx.git.commitFixup(message.payload.commit);
      ctx.post({ type: 'operationComplete', payload: { operation: 'commitFixup', success: true } });
      vscode.window.showInformationMessage(t('committedFixup', await ctx.abbrev(message.payload.commit)));
      await ctx.refreshAll();
    },

    commitSquash: async (message) => {
      await ctx.git.commitSquash(message.payload.commit);
      ctx.post({ type: 'operationComplete', payload: { operation: 'commitSquash', success: true } });
      vscode.window.showInformationMessage(t('committedSquash', await ctx.abbrev(message.payload.commit)));
      await ctx.refreshAll();
    },

    commitAmendFixup: async (message) => {
      await ctx.git.commitAmendFixup(message.payload.commit, message.payload.message);
      ctx.post({ type: 'operationComplete', payload: { operation: 'commitAmendFixup', success: true } });
      vscode.window.showInformationMessage(t('committedAmendFixup', await ctx.abbrev(message.payload.commit)));
      await ctx.refreshAll();
    },

    reverseCommitChanges: async (message) => {
      const { commit, file, hunkIndex, lineIndices } = message.payload;
      await ctx.git.reverseCommitChanges(commit, file, { hunkIndex, lineIndices });
      ctx.post({ type: 'operationComplete', payload: { operation: 'reverseCommitChanges', success: true } });
      vscode.window.showInformationMessage(t('reversedFileChange', path.basename(file)));
      await ctx.refreshAll();
    },

    saveCommitPatch: async (message) => {
      const { hash, paths } = message.payload;
      const patch = await ctx.git.formatPatch(hash, paths);
      const isSubset = Array.isArray(paths) && paths.length > 0;
      const fileName = `${await ctx.abbrev(hash)}${isSubset ? '-partial' : ''}.patch`;
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(ctx.repoPath, fileName)),
        filters: { 'Patch files': ['patch'] },
      });
      if (uri) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(patch, 'latin1'));
      }
    },

    getCommitData: async (message) => {
      const commit = await ctx.git.searchByHash(message.payload.hash);
      if (commit) {
        ctx.post({ type: 'commitData', payload: { commit } });
      }
    },

    getSignatureStatuses: async (message) => {
      // Visible graph rows, batched by the webview (issue #73).
      const statuses = await ctx.git.getSignatureStatuses(message.payload.hashes);
      ctx.post({ type: 'signatureStatuses', payload: { statuses } });
    },

    getCommitSignature: async (message) => {
      const signature = await ctx.git.getCommitSignature(message.payload.hash);
      ctx.post({ type: 'commitSignatureData', payload: { hash: message.payload.hash, signature } });
    },

    getCommitStats: async (message) => {
      // The sidebar hover card's "N files changed, +A, -D" line.
      const { hash } = message.payload;
      const stats = await ctx.git.commitShortStat(hash).catch(() => null);
      ctx.post({ type: 'commitStats', payload: { hash, stats } });
    },

    getCommitFileStats: async (message) => {
      // The sidebar file list's "+A -D" per file, filled in after the list.
      const { hash } = message.payload;
      const stats = await ctx.git.commitNumstat(hash).catch(() => null);
      ctx.post({ type: 'commitFileStats', payload: { hash, stats } });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
