import * as vscode from 'vscode';
import type { GitService } from '../git/git-service';
import { GitError } from '../git/git-service';
import { formatGitError } from '../git/git-error-formatter';
import { MainPanel } from '../panels/MainPanel';
import { openFileAtRef, openRefDiff } from '../services/diff-opener';
import { changeNavigator, diffSide, EMPTY_TREE, refsChangeList } from '../services/change-navigator';
import { SequenceGuard } from '../utils/sequence-guard';
import { relativeInside, samePath } from '../utils/path';
import { t } from '../utils/l10n';
import type { ChangedFile } from '../git/types';
import type { BranchesWebview } from './branches-webview';

/**
 * Compare two branches inside the Branches view: Compare Branches... (its
 * toolbar, a branch's context menu, the Source Control menu) takes the selected
 * branch and asks for the one to compare it with (the webviews' own branch
 * picker from the view's toolbar and the branch menus, which send the pair back;
 * VS Code's quick pick from the Command Palette and the Source Control menu); the view then lists the files
 * that differ between the two tips (`git diff base compare`) under a
 * `← base <> compare` row that leads back. The list is the webview's (BranchesWebview),
 * with each file's lines added/removed filled in after it.
 */

export interface BranchCompareDeps {
  context: vscode.ExtensionContext;
  branches: BranchesWebview;
  getRepoPath(): string;
  getGitService(): GitService;
}

export type ViewMode = 'tree' | 'list';

export interface BranchCompare {
  readonly active: boolean;
  /** Recomputes an open comparison (refs may have moved). */
  refresh(): Promise<void>;
  /** The active repo changed: a comparison from another repo ends. */
  onRepoChanged(repoPath: string): void;
  start(base: string, compare: string): Promise<void>;
}

interface CompareState {
  repoPath: string;
  git: GitService;
  base: string;
  compare: string;
  files: ChangedFile[] | null;
  /** The two tips' commits the files were listed for ("base compare"). */
  tips?: string;
  /** Bumped per listing, so line counts of an older one are dropped. */
  listing: number;
}

function sameFiles(a: readonly ChangedFile[] | null, b: readonly ChangedFile[]): boolean {
  return !!a && a.length === b.length && a.every((f, i) => f.path === b[i].path && f.status === b[i].status && f.oldPath === b[i].oldPath);
}

const VIEW_MODE_KEY = 'graphx.changesViewMode';
const ACTIVE_KEY = 'graphx.branchCompareActive';

function errorText(err: unknown): string {
  if (err instanceof GitError) return formatGitError(err.stderr) || err.message;
  return err instanceof Error ? err.message : String(err);
}

/** The comparison's name, on the row above its files. */
export function compareTitle(base: string, compare: string): string {
  return `${base} <> ${compare}`;
}

interface RefPickItem extends vscode.QuickPickItem { ref?: string }

/**
 * Pick a ref, laid out like the editor graph's branch filter: a filter box,
 * the local branches, then each remote's branches under the remote's name,
 * then tags. Anything typed that matches nothing (a commit hash, `HEAD~3`) is
 * taken as a revision. `exclude` is left out of the list. Resolves undefined
 * when dismissed.
 */
export async function pickRef(git: GitService, title: string, placeholder: string, exclude?: string): Promise<string | undefined> {
  const [branches, tags] = await Promise.all([
    git.branches().catch(() => []),
    git.tags().catch(() => []),
  ]);
  const local = branches.filter(b => !b.remote && b.name !== exclude);
  // Each remote's branches, in the order git lists them; `origin/HEAD` (shown
  // by git as plain `origin`) is a pointer, not a branch.
  const byRemote = new Map<string, typeof branches>();
  for (const b of branches) {
    if (!b.remote || b.name === exclude || b.name === b.remote || b.name === `${b.remote}/HEAD`) continue;
    const list = byRemote.get(b.remote) ?? [];
    list.push(b);
    byRemote.set(b.remote, list);
  }
  const items: RefPickItem[] = [];
  if (local.length) {
    items.push({ label: t('compareRefLocalBranches'), kind: vscode.QuickPickItemKind.Separator });
    for (const b of local) items.push({ label: b.name, ref: b.name, description: b.current ? t('branchCurrent') : undefined, iconPath: new vscode.ThemeIcon('git-branch') });
  }
  for (const [remote, list] of byRemote) {
    items.push({ label: remote, kind: vscode.QuickPickItemKind.Separator });
    for (const b of list) items.push({ label: b.name, ref: b.name, iconPath: new vscode.ThemeIcon('cloud') });
  }
  const tagItems = tags.filter(tag => tag.name !== exclude);
  if (tagItems.length) {
    items.push({ label: t('compareRefTags'), kind: vscode.QuickPickItemKind.Separator });
    for (const tag of tagItems) items.push({ label: tag.name, ref: tag.name, iconPath: new vscode.ThemeIcon('tag') });
  }

  return new Promise<string | undefined>(resolve => {
    const qp = vscode.window.createQuickPick<RefPickItem>();
    qp.title = title;
    qp.placeholder = placeholder;
    qp.items = items;
    qp.matchOnDescription = true;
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

/** The ref a Branches/Remotes/Tags tree item stands for. */
function itemRef(item: unknown): string | undefined {
  const i = item as { branch?: { name?: string }; tag?: { name?: string } } | undefined;
  return i?.branch?.name ?? i?.tag?.name;
}

export function registerBranchCompare(deps: BranchCompareDeps): BranchCompare {
  const { context, branches } = deps;

  let viewMode: ViewMode = context.globalState.get<ViewMode>(VIEW_MODE_KEY, 'tree') === 'list' ? 'list' : 'tree';
  void vscode.commands.executeCommand('setContext', VIEW_MODE_KEY, viewMode);
  void vscode.commands.executeCommand('setContext', ACTIVE_KEY, false);

  const guard = new SequenceGuard();
  let state: CompareState | null = null;
  let compareId = 0;
  let shownId = 0;

  function show(s: CompareState, extra: { files?: ChangedFile[] | null; error?: string | null } = {}): void {
    branches.setCompare({
      id: shownId,
      title: compareTitle(s.base, s.compare),
      files: extra.files !== undefined ? extra.files : s.files,
      error: extra.error ?? null,
      viewMode,
    });
  }

  /**
   * Load the comparison; a new one shows "Comparing…". A refresh keeps the
   * comparison (same id: selection, open folders and line counts stay) and
   * only lists the files again when a tip moved: the file watcher refreshes on
   * every write in the working tree (a background build), which cannot change
   * a diff between two commits.
   */
  async function run(fresh: boolean): Promise<void> {
    const s = state;
    if (!s) return;
    const ticket = guard.issue();
    if (fresh) {
      shownId = ++compareId;
      show(s, { files: null });
    }
    try {
      const tips = await s.git.resolveCommits([s.base, s.compare]).then(h => h.join(' '), () => undefined);
      if (!guard.isCurrent(ticket) || state !== s) return;
      if (!fresh && s.files && tips !== undefined && tips === s.tips) return;
      const files = await s.git.diffFiles(s.base, s.compare);
      if (!guard.isCurrent(ticket) || state !== s) return;
      const changed = !sameFiles(s.files, files);
      s.files = files;
      s.tips = tips;
      const listing = ++s.listing;
      const id = shownId;
      if (fresh || changed) show(s);
      followActiveDiff();
      // Lines added/removed per file come after the list, which shows at once.
      if (files.length) {
        s.git.diffNumstat(s.base, s.compare)
          .then(stats => { if (state === s && s.listing === listing) branches.setCompareLineStats(id, stats); })
          .catch(() => { /* rows just go without the counts */ });
      }
    } catch (err) {
      if (!guard.isCurrent(ticket) || state !== s) return;
      s.files = null;
      show(s, { files: null, error: errorText(err) });
    }
  }

  async function start(base: string, compare: string): Promise<void> {
    state = { repoPath: deps.getRepoPath(), git: deps.getGitService(), base, compare, files: null, listing: 0 };
    void vscode.commands.executeCommand('setContext', ACTIVE_KEY, true);
    void vscode.commands.executeCommand('graphx.branches.focus');
    await run(true);
  }

  function stop(): void {
    guard.issue();
    state = null;
    branches.setCompare(null);
    void vscode.commands.executeCommand('setContext', ACTIVE_KEY, false);
  }

  async function currentBranchOrHead(git: GitService): Promise<string> {
    const current = (await git.branches().catch(() => [])).find(b => b.current && !b.remote);
    return current?.name ?? 'HEAD';
  }

  /** The branch to compare from: the clicked item, else the one selected in the view, else the current branch. */
  async function baseFor(item: unknown, git: GitService): Promise<string> {
    return itemRef(item)
      ?? (state ? undefined : branches.selectedBranch)
      ?? state?.base
      ?? await currentBranchOrHead(git);
  }

  /**
   * Select the file whose diff is in front (opened from the view, by Next/
   * Previous Change, or by switching tabs) when it belongs to the comparison.
   */
  function followActiveDiff(): void {
    const s = state;
    if (!s?.files || !branches.visible) return;
    const DiffInput = vscode.TabInputTextDiff;
    const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
    if (!DiffInput || !(input instanceof DiffInput)) return;
    const right = diffSide(input.modified);
    const left = diffSide(input.original);
    // A file the compare side deleted shows the empty tree on the right: go by the left.
    const side = right && right.ref === s.compare ? right
      : left && left.ref === s.base && (!right || right.ref === EMPTY_TREE) ? left
      : null;
    const rel = side && relativeInside(s.repoPath, side.fsPath)?.replace(/\\/g, '/').toLowerCase();
    const file = rel ? s.files.find(f => f.path.toLowerCase() === rel) : undefined;
    if (file) branches.showCompareActiveDiff(shownId, file.path);
  }

  async function openDiff(path: string, oldPath?: string): Promise<void> {
    const s = state;
    if (!s?.files) return;
    try {
      const diffLabel = `${s.base} ↔ ${s.compare}`;
      changeNavigator.remember(refsChangeList(s.repoPath, s.git, s.base, s.compare, s.files, diffLabel));
      await openRefDiff(s.git, {
        repoPath: s.repoPath,
        file: path,
        oldPath,
        leftRef: s.base,
        rightRef: s.compare,
        title: `${path.split('/').pop()} (${diffLabel})`,
      });
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  async function openFile(path: string): Promise<void> {
    const s = state;
    if (!s) return;
    try {
      const opened = await openFileAtRef(s.git, s.repoPath, path, s.compare);
      if (!opened) void vscode.window.showWarningMessage(t('fileNotFoundToOpen', path));
    } catch (err) {
      void vscode.window.showErrorMessage(errorText(err));
    }
  }

  branches.setCompareHandlers({ openDiff: (p, o) => void openDiff(p, o), openFile: p => void openFile(p), start: (b, c) => void start(b, c) });

  MainPanel.onCompareRequested = async ({ git, base, compare }) => {
    await start(base ?? await currentBranchOrHead(git), compare);
  };

  const setViewMode = (mode: ViewMode) => {
    viewMode = mode;
    if (state) show(state);
    void context.globalState.update(VIEW_MODE_KEY, mode);
    void vscode.commands.executeCommand('setContext', VIEW_MODE_KEY, mode);
  };

  context.subscriptions.push(
    { dispose: () => { MainPanel.onCompareRequested = null; branches.setCompareHandlers(null); } },
    vscode.window.tabGroups?.onDidChangeTabs?.(() => followActiveDiff()) ?? { dispose() {} },
    vscode.window.onDidChangeActiveTextEditor?.(() => followActiveDiff()) ?? { dispose() {} },
    branches.onDidChangeVisibility(visible => { if (visible) followActiveDiff(); }),
    // The Command Palette, the Source Control "…" menu: VS Code's quick pick.
    vscode.commands.registerCommand('graphx.compareRefs', async (item?: unknown) => {
      const git = deps.getGitService();
      const base = await baseFor(item, git);
      const target = await pickRef(git, t('comparePickCompareTitle', base), t('comparePickComparePlaceholder'), base);
      if (!target) return;
      await start(base, target);
    }),
    // The Branches view's title bar: the view's own branch picker (the quick pick when it can't show one).
    vscode.commands.registerCommand('graphx.compareRefsInView', async (item?: unknown) => {
      const base = await baseFor(item, deps.getGitService());
      if (!branches.openComparePicker(base)) await vscode.commands.executeCommand('graphx.compareRefs', item);
    }),
    vscode.commands.registerCommand('graphx.compareWithCurrent', async (item?: unknown) => {
      const target = itemRef(item);
      if (!target) return;
      await start(await currentBranchOrHead(deps.getGitService()), target);
    }),
    vscode.commands.registerCommand('graphx.compareBack', () => stop()),
    vscode.commands.registerCommand('graphx.changesViewAsList', () => setViewMode('list')),
    vscode.commands.registerCommand('graphx.changesViewAsTree', () => setViewMode('tree')),
  );

  return {
    get active() { return state !== null; },
    refresh: () => run(false),
    start,
    onRepoChanged(repoPath: string) {
      if (state && !samePath(state.repoPath, repoPath)) stop();
    },
  };
}
