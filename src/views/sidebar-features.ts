import * as vscode from 'vscode';
import type { GitService } from '../git/git-service';
import type { CompareMode } from '../git/types';
import { GitError } from '../git/git-service';
import { formatGitError } from '../git/git-error-formatter';
import { MainPanel } from '../panels/MainPanel';
import { openFileAtRef, openRefDiff } from '../services/diff-opener';
import { changeNavigator, refsChangeList } from '../services/change-navigator';
import { SequenceGuard } from '../utils/sequence-guard';
import { samePath } from '../utils/path';
import { t } from '../utils/l10n';
import {
  ChangeDecorationProvider,
  ChangeSetTreeProvider,
  type ChangeNode,
  type CommitNode,
  type FileNode,
  type ViewMode,
} from './changed-files-view';

/**
 * The views added to the Source Control panel next to the graph webview view
 * (a MainPanel in sidebar mode, which shows a commit's changed files itself on
 * double-click): the native Compare tree (two refs, with ahead/behind commit
 * lists). This module owns that tree, the ref picker and their commands.
 */

export interface SidebarDeps {
  context: vscode.ExtensionContext;
  getRepoPath(): string;
  getGitService(): GitService;
}

export interface SidebarFeatures {
  /** The active repo changed: drop results that belong to another repo. */
  onRepoChanged(repoPath: string): void;
  /** For the sidebar refresh loop: recomputes an open comparison (refs may have moved). */
  readonly compareView: vscode.TreeView<unknown>;
  readonly compareRefresher: { refresh(): Promise<void> };
}

interface CompareState {
  repoPath: string;
  git: GitService;
  base: string;
  compare: string;
  mode: CompareMode;
}

const VIEW_MODE_KEY = 'gitGraphPlus.changesViewMode';

function errorText(err: unknown): string {
  if (err instanceof GitError) return formatGitError(err.stderr) || err.message;
  return err instanceof Error ? err.message : String(err);
}

/** `base...compare` (since the split) or `base..compare` (tip diff). */
export function compareLabel(base: string, compare: string, mode: CompareMode): string {
  return `${base}${mode === 'three-dot' ? '...' : '..'}${compare}`;
}

interface RefPickItem extends vscode.QuickPickItem { ref?: string }

/**
 * Pick a ref: local branches, remote branches, tags, or anything typed (a
 * commit hash, `HEAD~3`). Resolves undefined when dismissed.
 */
export async function pickRef(git: GitService, title: string, placeholder: string, preferred?: string): Promise<string | undefined> {
  const [branches, tags] = await Promise.all([
    git.branches().catch(() => []),
    git.tags().catch(() => []),
  ]);
  const local = branches.filter(b => !b.remote);
  const remote = branches.filter(b => b.remote && !b.name.endsWith('/HEAD'));
  const items: RefPickItem[] = [{ label: 'HEAD', ref: 'HEAD', iconPath: new vscode.ThemeIcon('target') }];
  if (local.length) {
    items.push({ label: t('compareRefLocalBranches'), kind: vscode.QuickPickItemKind.Separator });
    for (const b of local) items.push({ label: b.name, ref: b.name, description: b.current ? t('branchCurrent') : undefined, iconPath: new vscode.ThemeIcon('git-branch') });
  }
  if (remote.length) {
    items.push({ label: t('compareRefRemoteBranches'), kind: vscode.QuickPickItemKind.Separator });
    for (const b of remote) items.push({ label: b.name, ref: b.name, iconPath: new vscode.ThemeIcon('cloud') });
  }
  if (tags.length) {
    items.push({ label: t('compareRefTags'), kind: vscode.QuickPickItemKind.Separator });
    for (const tag of tags) items.push({ label: tag.name, ref: tag.name, iconPath: new vscode.ThemeIcon('tag') });
  }

  return new Promise<string | undefined>(resolve => {
    const qp = vscode.window.createQuickPick<RefPickItem>();
    qp.title = title;
    qp.placeholder = placeholder;
    qp.items = items;
    qp.matchOnDescription = true;
    const pre = preferred ? items.find(i => i.ref === preferred) : undefined;
    if (pre) qp.activeItems = [pre];
    let done = false;
    const finish = (value: string | undefined) => {
      if (done) return;
      done = true;
      resolve(value);
      qp.dispose();
    };
    qp.onDidAccept(() => {
      const picked = qp.selectedItems[0] ?? qp.activeItems[0];
      // Typed text that matches no item is taken as a revision (hash, HEAD~2).
      finish(picked?.ref ?? (qp.value.trim() || undefined));
    });
    qp.onDidHide(() => finish(undefined));
    qp.show();
  });
}

export function registerSidebarFeatures(deps: SidebarDeps): SidebarFeatures {
  const { context } = deps;

  const compare = new ChangeSetTreeProvider();
  const initialMode = context.globalState.get<ViewMode>(VIEW_MODE_KEY, 'tree') === 'list' ? 'list' : 'tree';
  compare.setViewMode(initialMode);
  void vscode.commands.executeCommand('setContext', VIEW_MODE_KEY, initialMode);

  const compareView = vscode.window.createTreeView<ChangeNode>('gitGraphPlus.compare', { treeDataProvider: compare, showCollapseAll: true });

  context.subscriptions.push(
    compare, compareView,
    vscode.window.registerFileDecorationProvider(new ChangeDecorationProvider()),
  );

  // --- Compare ------------------------------------------------------------
  const compareGuard = new SequenceGuard();
  let compareState: CompareState | null = null;

  function setCompareContext(): void {
    void vscode.commands.executeCommand('setContext', 'gitGraphPlus.compareActive', compareState !== null);
    void vscode.commands.executeCommand('setContext', 'gitGraphPlus.compareMode', compareState?.mode ?? 'three-dot');
  }
  setCompareContext();

  async function runCompare(): Promise<void> {
    const state = compareState;
    if (!state) return;
    const ticket = compareGuard.issue();
    const label = compareLabel(state.base, state.compare, state.mode);
    compareView.description = label;
    compareView.message = t('comparing');
    try {
      const r = await state.git.compareRefs(state.base, state.compare, state.mode);
      if (!compareGuard.isCurrent(ticket)) return;
      compare.setChangeSet({
        repoPath: state.repoPath,
        git: state.git,
        title: label,
        diffLabel: label,
        leftRef: r.leftRef,
        rightRef: r.rightRef,
        files: r.files,
        commitGroups: [
          { label: t(r.ahead === 1 ? 'compareOnlyOnOne' : 'compareOnlyOn', r.ahead, state.compare), icon: 'arrow-up', commits: r.aheadCommits, total: r.ahead },
          { label: t(r.behind === 1 ? 'compareOnlyOnOne' : 'compareOnlyOn', r.behind, state.base), icon: 'arrow-down', commits: r.behindCommits, total: r.behind },
        ],
      });
      compareView.message = state.mode === 'three-dot'
        ? t('compareModeThreeDot', state.compare, state.base)
        : t('compareModeTwoDot', state.base, state.compare);
    } catch (err) {
      if (!compareGuard.isCurrent(ticket)) return;
      compare.setChangeSet(null);
      compareView.message = errorText(err);
    }
  }

  async function startCompare(state: CompareState): Promise<void> {
    compareState = state;
    setCompareContext();
    void vscode.commands.executeCommand('gitGraphPlus.compare.focus');
    await runCompare();
  }

  function clearCompare(): void {
    compareGuard.issue();
    compareState = null;
    compare.setChangeSet(null);
    compareView.description = undefined;
    compareView.message = undefined;
    setCompareContext();
  }

  async function currentBranchOrHead(git: GitService): Promise<string> {
    const current = (await git.branches().catch(() => [])).find(b => b.current && !b.remote);
    return current?.name ?? 'HEAD';
  }

  MainPanel.onCompareRequested = async ({ repoPath, git, base, compare: target }) => {
    await startCompare({ repoPath, git, base: base ?? await currentBranchOrHead(git), compare: target, mode: compareState?.mode ?? 'three-dot' });
  };
  context.subscriptions.push({ dispose: () => { MainPanel.onCompareRequested = null; } });

  /** The ref a Branches/Remotes/Tags tree item stands for. */
  function itemRef(item: unknown): string | undefined {
    const i = item as { branch?: { name?: string }; tag?: { name?: string } } | undefined;
    return i?.branch?.name ?? i?.tag?.name;
  }

  const setViewMode = (mode: ViewMode) => {
    compare.setViewMode(mode);
    void context.globalState.update(VIEW_MODE_KEY, mode);
    void vscode.commands.executeCommand('setContext', VIEW_MODE_KEY, mode);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('gitGraphPlus.openChange', async (node?: FileNode) => {
      if (!node?.changeSet) return;
      const cs = node.changeSet;
      try {
        const leftRef = cs.leftRef ?? await cs.git.resolveDiffBaseRef(cs.rightRef);
        changeNavigator.remember(refsChangeList(cs.repoPath, cs.git, leftRef, cs.rightRef, cs.files, cs.diffLabel));
        await openRefDiff(cs.git, {
          repoPath: cs.repoPath,
          file: node.file.path,
          oldPath: node.file.oldPath,
          leftRef,
          rightRef: cs.rightRef,
          title: `${node.label as string} (${cs.diffLabel})`,
        });
      } catch (err) {
        void vscode.window.showErrorMessage(errorText(err));
      }
    }),
    vscode.commands.registerCommand('gitGraphPlus.openChangedFile', async (node?: FileNode) => {
      if (!node?.changeSet) return;
      const cs = node.changeSet;
      try {
        const opened = await openFileAtRef(cs.git, cs.repoPath, node.file.path, cs.rightRef);
        if (!opened) void vscode.window.showWarningMessage(t('fileNotFoundToOpen', node.file.path));
      } catch (err) {
        void vscode.window.showErrorMessage(errorText(err));
      }
    }),
    vscode.commands.registerCommand('gitGraphPlus.showChangedCommit', (node?: CommitNode) => {
      if (!node?.commit) return;
      const { repoPath } = node.changeSet;
      // The sidebar graph shows the commit's files in place of the graph; the
      // editor graph selects it and opens its Changes tab.
      const sidebar = MainPanel.sidebarView;
      if (sidebar?.isVisible() && samePath(sidebar.getRepoPath(), repoPath)) {
        sidebar.revealCommit(node.commit.hash, true);
      } else {
        MainPanel.revealInGraph(context.extensionUri, repoPath, node.commit.hash);
      }
    }),
    vscode.commands.registerCommand('gitGraphPlus.changesViewAsList', () => setViewMode('list')),
    vscode.commands.registerCommand('gitGraphPlus.changesViewAsTree', () => setViewMode('tree')),
    vscode.commands.registerCommand('gitGraphPlus.compareRefs', async () => {
      const git = deps.getGitService();
      const repoPath = deps.getRepoPath();
      const current = await currentBranchOrHead(git);
      const defaultBase = compareState?.base ?? (await git.defaultBranch().catch(() => null)) ?? undefined;
      const base = await pickRef(git, t('comparePickBaseTitle'), t('comparePickBasePlaceholder'), defaultBase);
      if (!base) return;
      const target = await pickRef(git, t('comparePickCompareTitle', base), t('comparePickComparePlaceholder'), current !== base ? current : undefined);
      if (!target) return;
      await startCompare({ repoPath, git, base, compare: target, mode: compareState?.mode ?? 'three-dot' });
    }),
    vscode.commands.registerCommand('gitGraphPlus.compareWithCurrent', async (item?: unknown) => {
      const target = itemRef(item);
      if (!target) return;
      const git = deps.getGitService();
      await startCompare({ repoPath: deps.getRepoPath(), git, base: await currentBranchOrHead(git), compare: target, mode: compareState?.mode ?? 'three-dot' });
    }),
    vscode.commands.registerCommand('gitGraphPlus.compareSwap', async () => {
      if (!compareState) return;
      compareState = { ...compareState, base: compareState.compare, compare: compareState.base };
      await runCompare();
    }),
    vscode.commands.registerCommand('gitGraphPlus.compareShowTipDiff', async () => {
      if (!compareState) return;
      compareState = { ...compareState, mode: 'two-dot' };
      setCompareContext();
      await runCompare();
    }),
    vscode.commands.registerCommand('gitGraphPlus.compareShowBranchChanges', async () => {
      if (!compareState) return;
      compareState = { ...compareState, mode: 'three-dot' };
      setCompareContext();
      await runCompare();
    }),
    vscode.commands.registerCommand('gitGraphPlus.compareRefresh', () => runCompare()),
    vscode.commands.registerCommand('gitGraphPlus.compareClear', () => clearCompare()),
  );

  return {
    compareView: compareView as vscode.TreeView<unknown>,
    compareRefresher: { refresh: () => runCompare() },
    onRepoChanged(repoPath: string) {
      if (compareState && !samePath(compareState.repoPath, repoPath)) clearCompare();
    },
  };
}
