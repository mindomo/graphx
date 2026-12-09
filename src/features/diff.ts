// Diffs and files: commit/working-tree/compare diffs for the details panel, and opening files and diffs in the editor.
// Handlers for the graph webview's messages (see context.ts).

import { trimDiffContent } from '../git/diff-content';
import * as vscode from 'vscode';
import * as path from 'path';
import { SequenceGuard } from '../utils/sequence-guard';
import { changeNavigator, commitChangeList, refsChangeList, uncommittedChangeList } from '../services/change-navigator';
import { readFile } from 'fs/promises';
import { t } from '../utils/l10n';
import { toGitDiffUri as toGitDiffUriShared, workingTreeDiffUri as workingTreeDiffUriShared, openFileAtRef } from '../services/diff-opener';
import type { FeatureContext, HandlerTable } from './context';

export function diffFeature(ctx: FeatureContext) {
  const commitFilesSequence = new SequenceGuard();
  const fileDiffSequence = new SequenceGuard();
  const multiCommitSectionsSequence = new SequenceGuard();

  /** See diff-opener's toGitDiffUri: falls back to the empty tree when `file` is absent at `ref`. */
  async function toGitDiffUri(fullPath: string, file: string, ref: string): Promise<vscode.Uri> {
    return toGitDiffUriShared(ctx.git, fullPath, file, ref);
  }

  /** See diff-opener's workingTreeDiffUri. */
  async function workingTreeDiffUri(fullPath: string): Promise<vscode.Uri> {
    return workingTreeDiffUriShared(ctx.git, fullPath);
  }

  /** Open a repo file in the editor (#122); see diff-opener's openFileAtRef. */
  async function openFileInEditor(file: string, ref?: string): Promise<void> {
    if (!(await openFileAtRef(ctx.git, ctx.repoPath, file, ref))) {
      vscode.window.showWarningMessage(t('fileNotFoundToOpen', file));
    }
  }

  async function openDiffInEditor(
    file: string,
    staged?: boolean,
    commitHash?: string,
    /** A renamed file's path before the commit: the left side is read from it. */
    oldPath?: string,
  ): Promise<void> {
    // Validate that the webview-supplied path stays inside the repo before
    // we feed it to vscode.diff / build URIs. resolveRepoRelativePath throws
    // on traversal (`../etc/passwd`) and absolute paths.
    const fullPath = ctx.resolveRepoRelativePath(file, 'openDiff');

    if (commitHash) {
      // Commit diff: parent vs commit. Resolve the parent to a full SHA — the
      // `<sha>~1` shorthand isn't understood by markdown-diff tooling (#51).
      const parentRef = await ctx.git.resolveDiffBaseRef(commitHash);
      const leftFile = oldPath && oldPath !== file ? oldPath : file;
      const leftFull = leftFile === file ? fullPath : ctx.resolveRepoRelativePath(leftFile, 'openDiff');
      const leftUri = await toGitDiffUri(leftFull, leftFile, parentRef);
      const rightUri = await toGitDiffUri(fullPath, file, commitHash);
      const title = `${file} (${await ctx.abbrev(commitHash)})`;
      await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title);
    } else if (staged) {
      // Staged diff: HEAD vs index.
      const leftUri = await toGitDiffUri(fullPath, file, 'HEAD');
      const rightUri = await toGitDiffUri(fullPath, file, '');
      await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${file} (Staged)`);
    } else {
      // Unstaged diff: index vs working tree.
      const leftUri = await toGitDiffUri(fullPath, file, '');
      const rightUri = await workingTreeDiffUri(fullPath);
      await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${file} (Working Tree)`);
    }
  }

  async function openCompareDiffInEditor(file: string, ref1: string, ref2: string): Promise<void> {
    // Same validation as openDiffInEditor — the path must stay inside the repo
    // before being embedded in the diff editor and the content-provider URI.
    const fullPath = ctx.resolveRepoRelativePath(file, 'openCompareDiff');
    // ref1 = 'working' means compare ref2 against working tree
    if (ref1 === 'working' || ref2 === 'working') {
      const commitRef = ref1 === 'working' ? ref2 : ref1;
      const commitUri = await toGitDiffUri(fullPath, file, commitRef);
      const workingUri = await workingTreeDiffUri(fullPath);
      await vscode.commands.executeCommand('vscode.diff', commitUri, workingUri, `${file} (${await ctx.abbrev(commitRef)} ↔ Working Tree)`);
    } else {
      const leftUri = await toGitDiffUri(fullPath, file, ref1);
      const rightUri = await toGitDiffUri(fullPath, file, ref2);
      const label1 = await ctx.abbrev(ref1);
      const label2 = await ctx.abbrev(ref2);
      await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${file} (${label1} ↔ ${label2})`);
    }
  }

  const handlers = {
    getCommitDiff: async (message) => {
      // Guard against rapid clicks on different commits: only the most
      // recently requested file list is delivered to the webview.
      const ticket = commitFilesSequence.issue();
      const commitFiles = await ctx.git.showCommitFiles(message.payload.hash);
      if (!commitFilesSequence.isCurrent(ticket)) return;
      ctx.post({
        type: 'commitDiffData',
        payload: { hash: message.payload.hash, files: commitFiles },
      });
    },

    getFileDiff: async (message) => {
      // A prefetch takes no ticket: issuing one would make a click that's
      // already in flight look stale. The webview merges diffs by file, so
      // delivering a prefetched one is harmless (and makes the click instant).
      // A failed prefetch stays silent: the user hasn't asked for it, and a
      // real click retries and reports the error normally.
      const { hash, file, prefetch } = message.payload;
      if (prefetch) {
        const diffs = await ctx.git.showCommitDiff(hash, file).catch(() => null);
        if (diffs?.[0]) ctx.post({ type: 'fileDiffData', payload: { hash, file, diff: trimDiffContent(diffs[0]) } });
        return;
      }
      const ticket = fileDiffSequence.issue();
      const diffs = await ctx.git.showCommitDiff(hash, file);
      if (!fileDiffSequence.isCurrent(ticket)) return;
      ctx.post({
        type: 'fileDiffData',
        payload: { hash: message.payload.hash, file: message.payload.file, diff: trimDiffContent(diffs[0] || null) },
      });
    },

    getMultiCommitSections: async (message) => {
      const ticket = multiCommitSectionsSequence.issue();
      const result = await ctx.git.multiCommitSections(message.payload.hashes);
      if (!multiCommitSectionsSequence.isCurrent(ticket)) return;
      ctx.post({
        type: 'multiCommitSectionsData',
        payload: {
          files: result.files.map(f => ({ path: f.path, status: f.status })),
          sections: result.sections.map(sec => ({ ...sec, diff: trimDiffContent(sec.diff) })),
        },
      });
    },

    getUncommittedDiff: async () => {
      const result = await ctx.git.getUncommittedDiff();
      ctx.post({ type: 'uncommittedDiffData', payload: result });
    },

    getUncommittedFileDiff: async (message) => {
      // Same guard as getFileDiff: rapid switching between uncommitted files
      // must not let a slow earlier diff overwrite the current selection.
      const ticket = fileDiffSequence.issue();
      const diff = await ctx.git.getUncommittedFileDiff(message.payload.file, message.payload.staged);
      if (!fileDiffSequence.isCurrent(ticket)) return;
      const key = (message.payload.staged ? 'staged' : 'unstaged') + ':' + message.payload.file;
      ctx.post({ type: 'fileDiffData', payload: { hash: 'UNCOMMITTED', file: message.payload.file, key, diff: trimDiffContent(diff) } });
    },

    openDiff: async (message) => {
      // Next/Previous Change step through the list this diff came from.
      const { ref1, ref2, commitHash } = message.payload;
      if (ref1 && ref2) {
        if (ref1 !== 'working' && ref2 !== 'working') changeNavigator.remember(refsChangeList(ctx.repoPath, ctx.git, ref1, ref2));
      } else {
        changeNavigator.remember(commitHash
          ? commitChangeList(ctx.repoPath, ctx.git, commitHash)
          : uncommittedChangeList(ctx.repoPath, ctx.git));
      }
      if (message.payload.ref1 && message.payload.ref2) {
        await openCompareDiffInEditor(message.payload.file, message.payload.ref1, message.payload.ref2);
      } else {
        await openDiffInEditor(
          message.payload.file,
          message.payload.staged ?? false,
          message.payload.commitHash,
          message.payload.oldPath,
        );
      }
    },

    openExternalDiff: async (message) => {
      // Hand one changed file to git's configured difftool (#83) - binary
      // files in particular can't be shown in VS Code's text diff. The
      // service spawns the GUI detached and returns once it has launched;
      // with no difftool configured it launches nothing and returns false.
      try {
        const file = ctx.assertSafeArgPath(message.payload.file, 'openExternalDiff');
        ctx.resolveRepoRelativePath(file, 'openExternalDiff');
        const launched = await ctx.git.openExternalDiff(message.payload.hash, file);
        if (!launched) {
          vscode.window.showWarningMessage(t('externalDiffToolNotConfigured'));
        }
      } catch (err) {
        vscode.window.showErrorMessage(
          t('externalDiffFailed', err instanceof Error ? err.message : String(err)),
        );
      }
    },

    openFile: async (message) => {
      await openFileInEditor(message.payload.file, message.payload.ref);
    },

    revealInExplorer: async (message) => {
      const fullPath = ctx.resolveRepoRelativePath(message.payload.file, 'revealInExplorer');
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(fullPath));
    },

    copyFilePath: async (message) => {
      const fullPath = ctx.resolveRepoRelativePath(message.payload.file, 'copyFilePath');
      await vscode.env.clipboard.writeText(fullPath);
      ctx.post({ type: 'operationComplete', payload: { operation: 'copied', success: true } });
    },

    // Compare mode sends the file list only; each file's diff is fetched
    // when it is opened (getCompareFileDiff). Shipping every diff with both
    // sides' full text up front spawned two `git show` per changed file and
    // could push hundreds of MB over IPC for distant commits.
    compareToWorking: async (message) => {
      const workingFiles = await ctx.git.diffFiles(message.payload.hash);
      ctx.post({ type: 'commitDiffData', payload: { hash: '', files: workingFiles } });
    },

    compareCommits: async (message) => {
      const compareFiles = await ctx.git.diffFiles(message.payload.ref1, message.payload.ref2);
      ctx.post({ type: 'commitDiffData', payload: { hash: '', files: compareFiles } });
    },

    getCompareFileDiff: async (message) => {
      const { ref1, ref2, file, oldPath } = message.payload;
      const paths = oldPath && oldPath !== file ? [oldPath, file] : [file];
      const ticket = fileDiffSequence.issue();
      const diffs = ref2
        ? await ctx.git.diffCommits(ref1, ref2, paths)
        : await ctx.git.diffCommitToWorking(ref1, paths);
      if (!fileDiffSequence.isCurrent(ticket)) return;
      const found = diffs.find(d => d.file === file || d.newFile === file) ?? diffs[0];
      // Keyed by the requested path: the webview caches diffs by `file`, and a
      // mismatch would make it ask for the same file again.
      const diff = found ? { ...found, file } : null;
      ctx.post({ type: 'fileDiffData', payload: { hash: '', file, diff: trimDiffContent(diff), compare: { ref1, ref2 } } });
    },

    getImageAtRef: async (message) => {
      const { ref, path: filePath } = message.payload;
      const mimeMap: Record<string, string> = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
        '.webp': 'image/webp', '.ico': 'image/x-icon',
      };
      const ext = '.' + filePath.split('.').pop()?.toLowerCase();
      const mimeType = mimeMap[ext] || 'image/png';

      try {
        let buffer: Buffer;
        if (ref === 'working') {
          // Read from working tree
          const fullPath = path.join(ctx.repoPath, filePath);
          const relative = path.relative(ctx.repoPath, fullPath);
          if (relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error('Invalid file path');
          }
          buffer = await readFile(fullPath);
        } else {
          buffer = await ctx.git.getImageBytes(ref, filePath);
        }
        // Posted as bytes (the webview gets an ArrayBuffer, not a base64 string
        // a third larger). Copied: a Buffer can be a view into a shared pool.
        ctx.post({
          type: 'imageData',
          payload: { ref, path: filePath, bytes: new Uint8Array(buffer), mimeType },
        });
      } catch {
        ctx.post({
          type: 'imageData',
          payload: { ref, path: filePath, bytes: null, mimeType },
        });
      }
    },

    lsTree: async (message) => {
      const entries = await ctx.git.lsTree(message.payload.ref, message.payload.path);
      ctx.post({ type: 'lsTreeData', payload: { ref: message.payload.ref, path: message.payload.path, entries } });
    },
  } satisfies Partial<HandlerTable>;

  return {
    handlers,
    onRepoSwap() {
      // Any request still in flight against the old repo must not paint over the new one.
      commitFilesSequence.issue();
      fileDiffSequence.issue();
      multiCommitSectionsSequence.issue();
    },
  };
}
