import * as vscode from 'vscode';
import * as path from 'path';
import { access } from 'fs/promises';
import type { GitService } from '../git/git-service';
import { resolveRepoRelativePath } from '../utils/path-validation';

/**
 * Opening repository files in VS Code's own diff editor. Shared by the graph
 * panel, the sidebar graph's file list and the Branches view's comparison so every entry point
 * builds the same `git:` URIs (and so markdown-diff tooling recognises them).
 */

/**
 * Builds a `git:`-scheme URI in the exact format VS Code's built-in Git
 * extension understands (mirrors its internal `toGitUri`). Using the standard
 * scheme — rather than our own provider — lets the built-in content provider
 * serve the blob and, crucially, lets markdown-diff tooling recognise the
 * comparison: "Reopen editor with…" and extensions like `mddiff` only handle
 * the `git:` scheme. (#51)
 *
 * ref conventions match the built-in extension: '' → index (stage 0),
 * 'HEAD'/<sha>/<sha>~1 → that revision (`git show <ref>:<path>`). The query
 * `path` is the absolute fsPath; the URI path keeps the file extension so the
 * editor still infers the language.
 */
export function toGitUri(fullPath: string, ref: string): vscode.Uri {
  const fileUri = vscode.Uri.file(fullPath);
  return fileUri.with({
    scheme: 'git',
    query: JSON.stringify({ path: fileUri.fsPath, ref }),
  });
}

/**
 * Build a `git:` diff URI for `file` at `ref`, falling back to the empty tree
 * when the file doesn't exist there. A file added or deleted across a diff is
 * absent on one side; the built-in git content provider renders a missing
 * file as empty content *only* for the empty-tree ref and throws
 * `FileNotFound` (surfaced as "cannot open editor, file not found") for any
 * other ref. `ref === ''` is the index.
 */
export async function toGitDiffUri(git: GitService, fullPath: string, file: string, ref: string): Promise<vscode.Uri> {
  const usableRef = (await git.fileExistsAtRef(ref, file))
    ? ref
    : await git.getEmptyTreeRef();
  return toGitUri(fullPath, usableRef);
}

/** The working-tree file URI, or an empty `git:` URI when the file is gone
 *  from disk (e.g. an unstaged deletion) so the diff renders it as removed. */
export async function workingTreeDiffUri(git: GitService, fullPath: string): Promise<vscode.Uri> {
  try {
    await access(fullPath);
    return vscode.Uri.file(fullPath);
  } catch {
    return toGitUri(fullPath, await git.getEmptyTreeRef());
  }
}

/** A full commit hash shortened like git's `%h`; branch and tag names (and
 *  already-short hashes) are returned as they are. */
export async function abbrevRef(git: GitService, ref: string): Promise<string> {
  return /^[0-9a-f]{40}$/i.test(ref) ? git.shortHash(ref) : ref;
}

export interface RefDiffRequest {
  repoPath: string;
  /** Repo-relative path on the right side. */
  file: string;
  /** Repo-relative path on the left side, for a rename/copy. */
  oldPath?: string;
  leftRef: string;
  rightRef: string;
  /** Overrides the default `file (left ↔ right)` editor title. */
  title?: string;
}

/**
 * Open `file` as it changed between two revisions in VS Code's diff editor.
 * A rename shows its old path on the left, so the diff pairs the two names
 * instead of rendering the file as added.
 */
export async function openRefDiff(git: GitService, req: RefDiffRequest): Promise<void> {
  const rightPath = resolveRepoRelativePath(req.repoPath, req.file, 'openDiff');
  const leftFile = req.oldPath && req.oldPath !== req.file ? req.oldPath : req.file;
  const leftPath = leftFile === req.file ? rightPath : resolveRepoRelativePath(req.repoPath, leftFile, 'openDiff');
  const [leftUri, rightUri] = await Promise.all([
    toGitDiffUri(git, leftPath, leftFile, req.leftRef),
    toGitDiffUri(git, rightPath, req.file, req.rightRef),
  ]);
  const title = req.title ?? `${path.basename(req.file)} (${await abbrevRef(git, req.leftRef)} ↔ ${await abbrevRef(git, req.rightRef)})`;
  await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title);
}

/**
 * Open a repo file in the editor (#122). The working-tree copy is preferred;
 * when it is gone (deleted or renamed since `ref`, or `ref` is on another
 * branch) fall back to a read-only `git:` view of the file at `ref`, or at
 * its parent when `ref` itself deleted the file. Resolves false when the file
 * exists nowhere it was looked for.
 */
export async function openFileAtRef(git: GitService, repoPath: string, file: string, ref?: string): Promise<boolean> {
  const fullPath = resolveRepoRelativePath(repoPath, file, 'openFile');
  let uri: vscode.Uri | undefined;
  try {
    await access(fullPath);
    uri = vscode.Uri.file(fullPath);
  } catch {
    if (ref) {
      if (await git.fileExistsAtRef(ref, file)) {
        uri = toGitUri(fullPath, ref);
      } else {
        const parentRef = await git.resolveDiffBaseRef(ref);
        if (await git.fileExistsAtRef(parentRef, file)) {
          uri = toGitUri(fullPath, parentRef);
        }
      }
    }
  }
  if (!uri) return false;
  await vscode.window.showTextDocument(uri, { preview: false });
  return true;
}
