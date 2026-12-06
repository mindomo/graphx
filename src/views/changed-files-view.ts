import * as vscode from 'vscode';
import * as path from 'path';
import type { GitService } from '../git/git-service';
import type { ChangedFile, Commit } from '../git/types';
import { t } from '../utils/l10n';

/**
 * A native tree of changed files, used by the Compare view (two refs) and open
 * to any future change list (e.g. PRs). Native rather than a
 * webview: it opens instantly, takes the file icon theme, and its rows get the
 * same coloured change badges as Source Control (via the decoration provider
 * below, keyed on {@link CHANGE_URI_SCHEME}).
 */

/** Scheme of the rows' resourceUri: the icon theme matches on the path, and
 *  only our decoration provider answers for it, so the badge shows the change
 *  in the commit rather than the file's current working-tree state. */
export const CHANGE_URI_SCHEME = 'gitgraphplus-change';

export interface CommitGroup {
  label: string;
  icon: string;
  commits: Commit[];
  /** Real count; more than `commits.length` when the list was capped. */
  total: number;
}

/** What a tree shows: a list of files changed between two revisions. */
export interface ChangeSet {
  repoPath: string;
  git: GitService;
  /** The view's description, e.g. `abc1234 Fix login` or `main...feature`. */
  title: string;
  /** Appended to a file's name in the diff editor tab, e.g. `abc1234`. */
  diffLabel: string;
  /** Left side of every diff; null = the first parent of `rightRef`, resolved on open. */
  leftRef: string | null;
  rightRef: string;
  files: ChangedFile[];
  /** Commit lists shown above the files (the Compare view's ahead/behind). */
  commitGroups?: CommitGroup[];
}

export type ViewMode = 'tree' | 'list';

interface DirEntry {
  name: string;
  /** Repo-relative path of this folder ('' for the root). */
  path: string;
  dirs: Map<string, DirEntry>;
  files: ChangedFile[];
}

/** Group files into folders. With `compact`, a folder whose only child is
 *  another folder merges into it (`src/git`), like the Explorer and SCM. */
export function buildFileTree(files: ChangedFile[], compact = true): DirEntry {
  const root: DirEntry = { name: '', path: '', dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      let next = dir.dirs.get(name);
      if (!next) {
        next = { name, path: dir.path ? `${dir.path}/${name}` : name, dirs: new Map(), files: [] };
        dir.dirs.set(name, next);
      }
      dir = next;
    }
    dir.files.push(file);
  }
  if (compact) {
    const squash = (d: DirEntry): DirEntry => {
      let cur = d;
      while (cur !== root && cur.files.length === 0 && cur.dirs.size === 1) {
        const only = [...cur.dirs.values()][0];
        cur = { ...only, name: `${cur.name}/${only.name}` };
      }
      cur.dirs = new Map([...cur.dirs.values()].map(child => {
        const s = squash(child);
        return [s.name, s];
      }));
      return cur;
    };
    return squash(root);
  }
  return root;
}

const STATUS_LABELS: Record<string, string> = {
  A: 'changeStatusAdded',
  M: 'changeStatusModified',
  D: 'changeStatusDeleted',
  R: 'changeStatusRenamed',
  C: 'changeStatusCopied',
  T: 'changeStatusTypeChanged',
  U: 'changeStatusConflicted',
};

const STATUS_COLORS: Record<string, string> = {
  A: 'gitDecoration.addedResourceForeground',
  M: 'gitDecoration.modifiedResourceForeground',
  D: 'gitDecoration.deletedResourceForeground',
  R: 'gitDecoration.renamedResourceForeground',
  C: 'gitDecoration.addedResourceForeground',
  T: 'gitDecoration.modifiedResourceForeground',
  U: 'gitDecoration.conflictingResourceForeground',
};

/** First letter of a `--name-status` code (`R100` → `R`). */
export function statusLetter(status: string): string {
  return (status || 'M').charAt(0).toUpperCase();
}

export function statusLabel(status: string): string {
  const key = STATUS_LABELS[statusLetter(status)];
  return key ? t(key) : status;
}

function changeUri(repoPath: string, relPath: string, status?: string): vscode.Uri {
  return vscode.Uri.file(path.join(repoPath, relPath)).with({
    scheme: CHANGE_URI_SCHEME,
    query: status ? `status=${statusLetter(status)}` : '',
  });
}

/** Colours a changed-file row's name and adds the status letter badge. */
export class ChangeDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== CHANGE_URI_SCHEME) return undefined;
    const match = /(?:^|&)status=([A-Z])/.exec(uri.query);
    if (!match) return undefined;
    const letter = match[1];
    const color = STATUS_COLORS[letter];
    return new vscode.FileDecoration(letter, statusLabel(letter), color ? new vscode.ThemeColor(color) : undefined);
  }
}

export class FileNode extends vscode.TreeItem {
  readonly kind = 'file';
  constructor(public readonly changeSet: ChangeSet, public readonly file: ChangedFile, mode: ViewMode) {
    super(path.posix.basename(file.path), vscode.TreeItemCollapsibleState.None);
    this.resourceUri = changeUri(changeSet.repoPath, file.path, file.status);
    this.iconPath = vscode.ThemeIcon.File;
    const dir = path.posix.dirname(file.path);
    if (mode === 'list' && dir !== '.') this.description = dir;
    const renamed = file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ` : '';
    this.tooltip = `${renamed}${file.path} • ${statusLabel(file.status)}`;
    this.contextValue = 'changedFile';
    this.command = { command: 'gitGraphPlus.openChange', title: t('openChanges'), arguments: [this] };
  }
}

export class FolderNode extends vscode.TreeItem {
  readonly kind = 'folder';
  constructor(public readonly changeSet: ChangeSet, public readonly entry: DirEntry, public readonly mode: ViewMode) {
    super(entry.name, vscode.TreeItemCollapsibleState.Expanded);
    this.resourceUri = changeUri(changeSet.repoPath, entry.path);
    this.iconPath = vscode.ThemeIcon.Folder;
    this.tooltip = entry.path;
    this.contextValue = 'changedFolder';
  }
}

export class CommitGroupNode extends vscode.TreeItem {
  readonly kind = 'commitGroup';
  constructor(public readonly changeSet: ChangeSet, public readonly group: CommitGroup) {
    super(group.label, group.commits.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon(group.icon);
    this.contextValue = 'changedCommitGroup';
  }
}

export class CommitNode extends vscode.TreeItem {
  readonly kind = 'commit';
  constructor(public readonly changeSet: ChangeSet, public readonly commit: Commit) {
    super(commit.subject || commit.abbreviatedHash, vscode.TreeItemCollapsibleState.None);
    this.description = `${commit.abbreviatedHash} · ${commit.author.name}`;
    this.tooltip = `${commit.abbreviatedHash} — ${commit.author.name} <${commit.author.email}>\n${commit.author.date}\n\n${commit.subject}`;
    this.iconPath = new vscode.ThemeIcon('git-commit');
    this.contextValue = 'changedCommit';
    this.command = { command: 'gitGraphPlus.showChangedCommit', title: t('showInGraph'), arguments: [this] };
  }
}

export class FilesGroupNode extends vscode.TreeItem {
  readonly kind = 'filesGroup';
  constructor(public readonly changeSet: ChangeSet) {
    super(
      changeSet.files.length === 1 ? t('filesChangedOne') : t('filesChanged', changeSet.files.length),
      changeSet.files.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
    );
    this.iconPath = new vscode.ThemeIcon('files');
    this.contextValue = 'changedFilesGroup';
  }
}

export class MessageNode extends vscode.TreeItem {
  readonly kind = 'message';
  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
  }
}

export type ChangeNode = FileNode | FolderNode | CommitGroupNode | CommitNode | FilesGroupNode | MessageNode;

export class ChangeSetTreeProvider implements vscode.TreeDataProvider<ChangeNode> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<ChangeNode | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private changeSet: ChangeSet | null = null;
  private mode: ViewMode = 'tree';

  getChangeSet(): ChangeSet | null { return this.changeSet; }

  setChangeSet(changeSet: ChangeSet | null): void {
    this.changeSet = changeSet;
    this._onDidChangeTreeData.fire();
  }

  get viewMode(): ViewMode { return this.mode; }

  setViewMode(mode: ViewMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this._onDidChangeTreeData.fire();
  }

  dispose(): void { this._onDidChangeTreeData.dispose(); }

  getTreeItem(element: ChangeNode): vscode.TreeItem { return element; }

  getChildren(element?: ChangeNode): ChangeNode[] {
    const cs = this.changeSet;
    if (!cs) return [];
    if (!element) {
      if (cs.commitGroups) {
        return [...cs.commitGroups.map(g => new CommitGroupNode(cs, g)), new FilesGroupNode(cs)];
      }
      return cs.files.length > 0 ? this.fileChildren(cs) : [new MessageNode(t('noFilesChanged'))];
    }
    switch (element.kind) {
      case 'filesGroup': return this.fileChildren(cs);
      case 'folder': return this.dirChildren(cs, element.entry);
      case 'commitGroup': {
        const nodes: ChangeNode[] = element.group.commits.map(c => new CommitNode(cs, c));
        const hidden = element.group.total - element.group.commits.length;
        if (hidden > 0) nodes.push(new MessageNode(t('moreCommits', hidden)));
        return nodes;
      }
      default: return [];
    }
  }

  private fileChildren(cs: ChangeSet): ChangeNode[] {
    if (this.mode === 'list') {
      return [...cs.files]
        .sort((a, b) => path.posix.basename(a.path).localeCompare(path.posix.basename(b.path)) || a.path.localeCompare(b.path))
        .map(f => new FileNode(cs, f, 'list'));
    }
    return this.dirChildren(cs, buildFileTree(cs.files));
  }

  private dirChildren(cs: ChangeSet, dir: DirEntry): ChangeNode[] {
    const dirs = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map(d => new FolderNode(cs, d, this.mode));
    const files = [...dir.files].sort((a, b) => a.path.localeCompare(b.path)).map(f => new FileNode(cs, f, 'tree'));
    return [...dirs, ...files];
  }
}
