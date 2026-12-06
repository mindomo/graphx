import * as vscode from 'vscode';
import * as path from 'path';
import type { GitService } from '../git/git-service';
import { abbrevRef, openRefDiff, toGitDiffUri, workingTreeDiffUri } from './diff-opener';
import { resolveRepoRelativePath } from '../utils/path-validation';
import { t } from '../utils/l10n';
import { relativeInside } from '../utils/path';

/**
 * Next/Previous Change that carry on into the neighbouring file. Inside a file
 * VS Code's own diff navigation does the work (so "a change" means exactly what
 * the diff editor shows); when it would wrap around (past the last change, or
 * before the first), the neighbouring file of the current change list opens
 * instead: the next file at its first change, the previous one at its last.
 *
 * The current list is whichever list the open diff came from: the last list a
 * diff was opened from through this extension (a commit's files, a Compare
 * result), else the repository's uncommitted changes (staged, then unstaged,
 * like Source Control) when the diff is one of those.
 */

/** One file of a change list; `staged` only for uncommitted changes. */
export interface ChangeEntry { path: string; oldPath?: string; staged?: boolean }

export interface ChangeList {
  readonly repoPath: string;
  /** The files in the order the list shows them. */
  entries(): Promise<ChangeEntry[]>;
  /** Opens one file's diff. */
  open(entry: ChangeEntry): Promise<void>;
  /** Whether a diff whose right side is at `ref` (null = the working-tree file) can be from this list. */
  ownsRef(ref: string | null): boolean;
}

/** `git hash-object -t tree /dev/null`: the right side of a deleted file's diff. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Folders before files at each level, then by name: the order of the file trees. */
export function treeOrder(a: string, b: string): number {
  const pa = a.split('/');
  const pb = b.split('/');
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] === pb[i]) continue;
    const aDir = i < pa.length - 1;
    const bDir = i < pb.length - 1;
    if (aDir !== bDir) return aDir ? -1 : 1;
    return pa[i].localeCompare(pb[i]);
  }
  return pa.length - pb.length;
}

function sameCommit(a: string, b: string): boolean {
  return a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));
}

/** The files a commit changed (against its first parent), as its file trees list them. */
export function commitChangeList(repoPath: string, git: GitService, hash: string): ChangeList {
  let files: Promise<ChangeEntry[]> | null = null;
  let parent: Promise<string> | null = null;
  return {
    repoPath,
    entries: () => (files ??= git.showCommitFiles(hash).then(f => [...f].sort((x, y) => treeOrder(x.path, y.path)))),
    async open(entry) {
      const leftRef = await (parent ??= git.resolveDiffBaseRef(hash));
      await openRefDiff(git, { repoPath, file: entry.path, oldPath: entry.oldPath, leftRef, rightRef: hash, title: `${entry.path} (${await abbrevRef(git, hash)})` });
    },
    ownsRef: ref => ref !== null && (sameCommit(ref, hash) || ref === EMPTY_TREE),
  };
}

/** The files changed between two revisions (a comparison). */
export function refsChangeList(
  repoPath: string, git: GitService, leftRef: string, rightRef: string,
  files?: ReadonlyArray<{ path: string; oldPath?: string }>, label?: string,
): ChangeList {
  let loaded: Promise<ChangeEntry[]> | null = null;
  const sorted = (f: ReadonlyArray<ChangeEntry>) => [...f].sort((x, y) => treeOrder(x.path, y.path));
  return {
    repoPath,
    entries: () => (loaded ??= files ? Promise.resolve(sorted(files)) : git.diffFiles(leftRef, rightRef).then(sorted)),
    open: entry => openRefDiff(git, {
      repoPath, file: entry.path, oldPath: entry.oldPath, leftRef, rightRef,
      ...(label ? { title: `${path.basename(entry.path)} (${label})` } : {}),
    }),
    ownsRef: ref => ref !== null && (ref === rightRef || sameCommit(ref, rightRef) || ref === EMPTY_TREE),
  };
}

/** Uncommitted changes: staged, then unstaged and untracked, each by path (Source Control's default order). */
export function uncommittedChangeList(repoPath: string, git: GitService): ChangeList {
  return {
    repoPath,
    async entries() {
      const { staged, unstaged } = await git.getUncommittedDiff();
      const byPath = (x: { path: string }, y: { path: string }) => x.path.localeCompare(y.path);
      return [
        ...[...staged].sort(byPath).map(f => ({ path: f.path, staged: true })),
        ...[...unstaged].filter(f => f.status !== 'N').sort(byPath).map(f => ({ path: f.path, staged: false })),
      ];
    },
    async open(entry) {
      const fullPath = resolveRepoRelativePath(repoPath, entry.path, 'openDiff');
      const name = path.basename(entry.path);
      if (entry.staged) {
        const [left, right] = await Promise.all([toGitDiffUri(git, fullPath, entry.path, 'HEAD'), toGitDiffUri(git, fullPath, entry.path, '')]);
        await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (${t('changeNavIndex')})`);
      } else {
        const [left, right] = await Promise.all([toGitDiffUri(git, fullPath, entry.path, ''), workingTreeDiffUri(git, fullPath)]);
        await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (${t('changeNavWorkingTree')})`);
      }
    },
    ownsRef: ref => ref === null || ref === '' || ref === EMPTY_TREE,
  };
}

/** The file a diff side shows and the revision it is at (null = the working tree). */
export function diffSide(uri: vscode.Uri): { fsPath: string; ref: string | null } | null {
  if (uri.scheme === 'file') return { fsPath: uri.fsPath, ref: null };
  if (uri.scheme !== 'git') return null;
  try {
    const q = JSON.parse(uri.query) as { path?: unknown; ref?: unknown };
    if (typeof q.path !== 'string' || typeof q.ref !== 'string') return null;
    return { fsPath: q.path, ref: q.ref };
  } catch {
    return null;
  }
}

/** Index in `entries` of the file a diff's right side shows, or -1. */
export function locateEntry(entries: ChangeEntry[], repoPath: string, side: { fsPath: string; ref: string | null }): number {
  const rel = relativeInside(repoPath, side.fsPath);
  if (!rel) return -1;
  const same = (p: string) => p.toLowerCase() === rel;
  // A file both staged and modified again appears twice: '' is the index side.
  const staged = side.ref === '';
  const exact = entries.findIndex(e => same(e.path) && (e.staged === undefined || e.staged === staged));
  return exact >= 0 ? exact : entries.findIndex(e => same(e.path));
}

const NEXT = 'workbench.action.compareEditor.nextChange';
const PREVIOUS = 'workbench.action.compareEditor.previousChange';

export type RepoResolver = (fsPath: string) => { repoPath: string; git: GitService } | null;

export class ChangeNavigator {
  private recent: ChangeList | null = null;
  private resolveRepo: RepoResolver = () => null;
  /** How long to wait for the diff editor to move the cursor. */
  settleMs = 150;
  /** How long a newly opened diff may take to compute and reveal its first change. */
  revealMs = 1000;

  setRepoResolver(resolve: RepoResolver): void { this.resolveRepo = resolve; }

  /** A diff was opened from this list: Next/Previous Change follow it. */
  remember(list: ChangeList): void { this.recent = list; }

  next(): Promise<void> { return this.step(1); }
  previous(): Promise<void> { return this.step(-1); }

  private async step(dir: 1 | -1): Promise<void> {
    const builtin = dir > 0 ? NEXT : PREVIOUS;
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const modifiedUri = input instanceof vscode.TabInputTextDiff ? input.modified : undefined;
    const editor = modifiedUri && vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === modifiedUri.toString());
    if (!modifiedUri || !editor) {
      await vscode.commands.executeCommand(builtin);
      return;
    }

    const saved = editor.selection;
    const before = saved.active.line;
    await this.runAndSettle(editor, builtin);
    const after = editor.selection.active.line;
    // VS Code wraps around past the last (or before the first) change, and
    // stays put when the file has one change or none: that is the file's end.
    const atEnd = dir > 0 ? after <= before : after >= before;
    if (!atEnd) return;

    const side = diffSide(modifiedUri);
    const found = side ? await this.neighbour(side, dir) : undefined;
    if (found === undefined) return; // Not from a known list: keep VS Code's wrap-around.
    if (found === null) {
      editor.selection = saved;
      editor.revealRange(saved, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      vscode.window.setStatusBarMessage(t(dir > 0 ? 'changeNavLast' : 'changeNavFirst'), 3000);
      return;
    }

    this.recent = found.list;
    await found.list.open(found.entry);
    // A new diff reveals its first change; stepping back from there wraps to its last.
    if (dir < 0) await this.goToLastChange();
  }

  /** The file before/after the current one in its list; null at either end; undefined when the diff is in no list. */
  private async neighbour(side: { fsPath: string; ref: string | null }, dir: 1 | -1): Promise<{ list: ChangeList; entry: ChangeEntry } | null | undefined> {
    const candidates: ChangeList[] = [];
    if (this.recent) candidates.push(this.recent);
    const repo = this.resolveRepo(side.fsPath);
    if (repo) candidates.push(uncommittedChangeList(repo.repoPath, repo.git));
    for (const list of candidates) {
      if (!list.ownsRef(side.ref)) continue;
      let entries: ChangeEntry[];
      try {
        entries = await list.entries();
      } catch {
        continue;
      }
      const i = locateEntry(entries, list.repoPath, side);
      if (i < 0) continue;
      const entry = entries[i + dir];
      return entry ? { list, entry } : null;
    }
    return undefined;
  }

  private async runAndSettle(editor: vscode.TextEditor, command: string, waitMs = this.settleMs): Promise<void> {
    let sub: vscode.Disposable | undefined;
    const moved = new Promise<void>(resolve => {
      sub = vscode.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === editor) resolve(); });
    });
    try {
      await vscode.commands.executeCommand(command);
      await Promise.race([moved, new Promise(r => setTimeout(r, waitMs))]);
    } finally {
      sub?.dispose();
    }
  }

  private async goToLastChange(): Promise<void> {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (!(input instanceof vscode.TabInputTextDiff)) return;
    const uri = input.modified.toString();
    const editor = vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === uri);
    if (!editor) return;
    // Wait for the diff to be computed (it then puts the cursor on the first change).
    if (editor.selection.active.line === 0) {
      await new Promise<void>(resolve => {
        const sub = vscode.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === editor) { sub.dispose(); clearTimeout(timer); resolve(); } });
        const timer = setTimeout(() => { sub.dispose(); resolve(); }, this.revealMs);
      });
    }
    await vscode.commands.executeCommand(PREVIOUS);
  }
}

export const changeNavigator = new ChangeNavigator();
