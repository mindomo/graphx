import * as vscode from 'vscode';
import type { RepoReads } from '../repo/repo-state';
import type { BranchCreator, LineStat, RemoteInfo, WorktreeInfo } from '../git/types';
import type { BranchesHostMessage, BranchesViewData, BranchesViewMessage, CompareViewState } from '@shared/protocol/messages';
import type { FileIconTheme } from '../utils/icon-theme';
import { baseResourceRoots, colorThemeKind, loadWebviewIconTheme, readTreeSettings, webviewHtml } from '../panels/webview-support';
import { runBranchViewCommand } from '../features/branch-commands';
import { samePath } from '../utils/path';
import { readAvatarMode } from '../utils/config';
import { resolveAvatars } from '../services/avatar-resolver';

/** What Compare Branches does with a file of the comparison, and with a pair picked in the view. */
export interface CompareHandlers {
  openDiff(path: string, oldPath?: string): void;
  openFile(path: string): void;
  start(base: string, compare: string): void;
}

/**
 * The Branches view in the Source Control panel, as a webview (bundle
 * `branches.js`, BranchesApp.svelte): the worktrees (when there are linked
 * ones), Local and each remote's branches in a virtualized tree, and Compare
 * Branches' file list. The extension side keeps
 * the data (branches, remotes, the comparison) and re-sends it whenever the
 * webview is (re)created. Right-click menus are the page's own (the graph's
 * ContextMenu); a chosen item comes back as `runCommand` and runs the same
 * command the native tree's menu did.
 */
export class BranchesWebview implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private viewSubs: vscode.Disposable[] = [];
  private ready = false;
  private description = '';

  private branchData: BranchesViewData | null = null;
  private laneColors: Record<string, string> = {};
  /** Who each branch is attributed to (by full ref), as last posted. */
  private creators: Record<string, BranchCreator> = {};
  private fetchId = 0;
  private pending: Promise<void> | null = null;

  private compare: CompareViewState | null = null;
  private compareStats: { id: number; stats: Record<string, LineStat | null> } | null = null;
  private compareActive: { id: number; path: string } | null = null;
  private compareHandlers: CompareHandlers | null = null;
  private iconTheme: FileIconTheme | null = null;

  /** The branch last selected in the view (Compare Branches starts from it). */
  selectedBranch: string | null = null;

  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;

  constructor(private readonly extensionUri: vscode.Uri, private gitService: RepoReads) {}

  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.disposeView();
    this.view = view;
    this.ready = false;
    view.webview.options = { enableScripts: true, localResourceRoots: baseResourceRoots(this.extensionUri) };
    view.webview.html = webviewHtml(view.webview, this.extensionUri, 'branches');
    view.description = this.description;

    this.viewSubs.push(
      view.webview.onDidReceiveMessage((msg: BranchesViewMessage) => this.onMessage(msg)),
      view.onDidChangeVisibility(() => this.visibility.fire(view.visible)),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.disposeView();
          this.view = undefined;
          this.visibility.fire(false);
        }
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('workbench.tree.indent') || e.affectsConfiguration('workbench.tree.renderIndentGuides')) {
          this.post({ type: 'setTreeSettings', payload: readTreeSettings() });
        }
        if (e.affectsConfiguration('workbench.iconTheme')) void this.postIconTheme();
        if (e.affectsConfiguration('graphx.avatars') || e.affectsConfiguration('graphx.showAvatars')) {
          this.post({ type: 'setAvatarMode', payload: { mode: readAvatarMode() } });
        }
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.post({ type: 'setFileIconTheme', payload: { theme: this.iconTheme, kind: colorThemeKind() } });
      }),
    );
    // VS Code sends no visibility change for a view it has just created (shown): say so here,
    // or the Graph view's Show/Hide Branches View button stays on Show.
    this.visibility.fire(view.visible);
  }

  private onMessage(msg: BranchesViewMessage): void {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.post({ type: 'setTreeSettings', payload: readTreeSettings() });
        this.post({ type: 'setAvatarMode', payload: { mode: readAvatarMode() } });
        void this.postIconTheme();
        if (this.branchData) this.post({ type: 'branches', payload: this.branchData });
        else void this.refresh();
        this.post({ type: 'laneColors', payload: { colors: this.laneColors } });
        this.post({ type: 'branchCreators', payload: { creators: this.creators } });
        this.post({ type: 'compare', payload: this.compare });
        if (this.compareStats) this.post({ type: 'compareLineStats', payload: this.compareStats });
        if (this.compareActive) this.post({ type: 'compareActiveDiff', payload: this.compareActive });
        break;
      case 'selectBranch':
        this.selectedBranch = msg.payload?.name ?? null;
        break;
      case 'showRefInGraph':
        void vscode.commands.executeCommand('graphx.showRefInGraph', { hash: msg.payload.hash });
        break;
      case 'openRemoteInBrowser':
        void vscode.commands.executeCommand('graphx.openRemoteInBrowser', { remote: { name: msg.payload.name } });
        break;
      case 'runCommand': {
        // Only the commands the page's menus offer, with the argument shape
        // the native tree items had ({ branch } / { remote }).
        runBranchViewCommand(msg.payload);
        break;
      }
      case 'copyToClipboard':
        void vscode.env.clipboard.writeText(msg.payload.text);
        break;
      case 'compareBack':
        void vscode.commands.executeCommand('graphx.compareBack');
        break;
      case 'setCompareViewMode':
        void vscode.commands.executeCommand(msg.payload.mode === 'list' ? 'graphx.changesViewAsList' : 'graphx.changesViewAsTree');
        break;
      case 'openCompareDiff':
        this.compareHandlers?.openDiff(msg.payload.path, msg.payload.oldPath);
        break;
      case 'openCompareFile':
        this.compareHandlers?.openFile(msg.payload.path);
        break;
      case 'compareRefs':
        if (typeof msg.payload?.base === 'string' && typeof msg.payload.compare === 'string') {
          this.compareHandlers?.start(msg.payload.base, msg.payload.compare);
        }
        break;
      case 'getAvatars': {
        // The reply names the mode it was resolved in (the webview drops a stale one).
        const emails = Array.isArray(msg.payload?.emails) ? msg.payload.emails.filter(e => typeof e === 'string') : [];
        const mode = readAvatarMode();
        void resolveAvatars(emails, mode, avatars => this.post({ type: 'avatarData', payload: { mode, avatars } }));
        break;
      }
    }
  }

  private post(msg: BranchesHostMessage): void {
    if (this.view && this.ready) void this.view.webview.postMessage(msg);
  }

  private async postIconTheme(): Promise<void> {
    const view = this.view;
    if (!view) return;
    this.iconTheme = await loadWebviewIconTheme(view.webview, this.extensionUri).catch(() => null);
    this.post({ type: 'setFileIconTheme', payload: { theme: this.iconTheme, kind: colorThemeKind() } });
  }

  // --- Branches ---

  refresh(): Promise<void> {
    this.pending = this.fetch();
    return this.pending;
  }

  /** Load the branches ahead of the view being shown, once. */
  prefetch(): Promise<void> {
    return this.pending ?? this.refresh();
  }

  private async fetch(): Promise<void> {
    const id = ++this.fetchId;
    const git = this.gitService;
    try {
      const [branches, remotes, worktreeList, tagList] = await Promise.all([
        git.branches(),
        // Remotes failing to load only loses the remote URLs; worktrees, their marks; tags, the compare picker's.
        git.remotes().catch(() => [] as RemoteInfo[]),
        git.worktreeList().catch(() => [] as WorktreeInfo[]),
        git.tags().catch(() => []),
      ]);
      const tags = tagList.map(tg => tg.name);
      if (id !== this.fetchId) return; // superseded
      // The worktree this repository is (its folder); unknown: the main one.
      const here = worktreeList.find(w => samePath(w.path, git.rootPath)) ?? worktreeList.find(w => w.isMain);
      // Branches checked out in another worktree (they can't be checked out here).
      const worktrees: Record<string, string> = {};
      for (const w of worktreeList) if (w !== here && !w.detached && w.branch) worktrees[w.branch] = w.path;
      const data: BranchesViewData = { branches, remotes, worktrees, worktreeList, ...(here ? { hereWorktree: here.path } : {}), tags };
      const unchanged = !!this.branchData && !this.branchData.error
        && JSON.stringify(this.branchData) === JSON.stringify(data);
      if (unchanged) {
        // Refreshes come with every write in the working tree (a background
        // build): don't re-send (and re-draw) the same branches.
        this.pending = null;
        void this.fetchCreators(id);
        return;
      }
      this.branchData = data;
      const current = branches.find(b => b.current && !b.remote);
      // A "gone" upstream (remote branch deleted) counts as no upstream so the
      // toolbar shows Publish instead of Push.
      void vscode.commands.executeCommand('setContext', 'graphx.currentBranchHasUpstream', current ? (!!current.upstream && !current.upstreamGone) : true);
    } catch (err) {
      if (id !== this.fetchId) return;
      // Keep what was shown; only a first load shows the error.
      this.branchData ??= { branches: [], remotes: [], error: err instanceof Error ? err.message : String(err) };
    }
    if (id === this.fetchId) {
      this.pending = null;
      if (this.branchData) this.post({ type: 'branches', payload: this.branchData });
      void this.fetchCreators(id);
    }
  }

  /** Who each branch is attributed to: a background walk, cached by RepoState per set of tips. */
  private async fetchCreators(id: number): Promise<void> {
    const creators = await this.gitService.branchCreators?.().catch(() => null);
    if (!creators || id !== this.fetchId) return;
    if (JSON.stringify(creators) === JSON.stringify(this.creators)) return;
    this.creators = creators;
    this.post({ type: 'branchCreators', payload: { creators } });
  }

  setGitService(gitService: RepoReads): void {
    this.gitService = gitService;
    this.selectedBranch = null;
    this.branchData = null;
    this.creators = {};
    this.post({ type: 'branchCreators', payload: { creators: {} } });
    this.setLaneColors({});
    void this.refresh();
  }

  /** The sidebar graph's lane colour of each branch it shows (by graph label). */
  setLaneColors(colors: Record<string, string>): void {
    if (JSON.stringify(colors) === JSON.stringify(this.laneColors)) return;
    this.laneColors = colors;
    this.post({ type: 'laneColors', payload: { colors } });
  }

  setDescription(description: string): void {
    this.description = description;
    if (this.view) this.view.description = description;
  }

  // --- Compare Branches ---

  /**
   * Open the view's branch picker to pick what to compare `base` with; false
   * when the view can't show it (not shown, or its page not loaded yet).
   */
  openComparePicker(base: string): boolean {
    if (!this.view?.visible || !this.ready) return false;
    this.post({ type: 'pickCompare', payload: { base } });
    return true;
  }

  setCompareHandlers(handlers: CompareHandlers | null): void {
    this.compareHandlers = handlers;
  }

  /** Show a comparison in place of the branches (null: back to the branches). */
  setCompare(state: CompareViewState | null): void {
    if (state?.id !== this.compare?.id) {
      this.compareStats = null;
      this.compareActive = null;
    }
    this.compare = state;
    this.post({ type: 'compare', payload: state });
  }

  setCompareLineStats(id: number, stats: Record<string, LineStat | null>): void {
    if (this.compare?.id !== id) return;
    if (this.compareStats?.id === id && JSON.stringify(this.compareStats.stats) === JSON.stringify(stats)) return;
    this.compareStats = { id, stats };
    this.post({ type: 'compareLineStats', payload: this.compareStats });
  }

  /** Select the compared file whose diff is in front. */
  showCompareActiveDiff(id: number, path: string): void {
    if (this.compare?.id !== id) return;
    if (this.compareActive?.id === id && this.compareActive.path === path) return;
    this.compareActive = { id, path };
    this.post({ type: 'compareActiveDiff', payload: this.compareActive });
  }

  private disposeView(): void {
    while (this.viewSubs.length) this.viewSubs.pop()?.dispose();
  }

  dispose(): void {
    this.disposeView();
    this.visibility.dispose();
  }
}
