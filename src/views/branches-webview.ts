import * as vscode from 'vscode';
import type { GitService } from '../git/git-service';
import type { BranchInfo, LineStat, RemoteInfo } from '../git/types';
import type { BranchesHostMessage, BranchesViewMessage, BranchViewCommand, CompareViewState } from '@shared/protocol/messages';
import type { FileIconTheme } from '../utils/icon-theme';
import { baseResourceRoots, colorThemeKind, loadWebviewIconTheme, readTreeSettings, webviewHtml } from '../panels/webview-support';

/** The `gitGraphPlus.*` commands the page's right-click menus may run. */
const BRANCH_VIEW_COMMANDS: ReadonlySet<string> = new Set<BranchViewCommand>([
  'checkoutBranch', 'mergeBranch', 'renameBranch', 'deleteBranch',
  'checkoutRemoteBranch', 'deleteRemoteBranch',
  'compareRefs', 'compareWithCurrent', 'createBranch',
  'openRemoteInBrowser', 'manageRemotes', 'removeRemote',
]);

/** What Compare Branches does with a file of the comparison. */
export interface CompareFileHandlers {
  openDiff(path: string, oldPath?: string): void;
  openFile(path: string): void;
}

/**
 * The Branches view in the Source Control panel, as a webview (bundle
 * `branches.js`, BranchesApp.svelte): Local and each remote's branches in a
 * virtualized tree, and Compare Branches' file list. The extension side keeps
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

  private branchData: { branches: BranchInfo[]; remotes: RemoteInfo[]; error?: string } | null = null;
  private fetchId = 0;
  private pending: Promise<void> | null = null;

  private compare: CompareViewState | null = null;
  private compareStats: { id: number; stats: Record<string, LineStat | null> } | null = null;
  private compareActive: { id: number; path: string } | null = null;
  private compareHandlers: CompareFileHandlers | null = null;
  private iconTheme: FileIconTheme | null = null;

  /** The branch last selected in the view (Compare Branches starts from it). */
  selectedBranch: string | null = null;

  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;

  constructor(private readonly extensionUri: vscode.Uri, private gitService: GitService) {}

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
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        this.post({ type: 'setFileIconTheme', payload: { theme: this.iconTheme, kind: colorThemeKind() } });
      }),
    );
  }

  private onMessage(msg: BranchesViewMessage): void {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.post({ type: 'setTreeSettings', payload: readTreeSettings() });
        void this.postIconTheme();
        if (this.branchData) this.post({ type: 'branches', payload: this.branchData });
        else void this.refresh();
        this.post({ type: 'compare', payload: this.compare });
        if (this.compareStats) this.post({ type: 'compareLineStats', payload: this.compareStats });
        if (this.compareActive) this.post({ type: 'compareActiveDiff', payload: this.compareActive });
        break;
      case 'selectBranch':
        this.selectedBranch = msg.payload?.name ?? null;
        break;
      case 'showRefInGraph':
        void vscode.commands.executeCommand('gitGraphPlus.showRefInGraph', { hash: msg.payload.hash });
        break;
      case 'openRemoteInBrowser':
        void vscode.commands.executeCommand('gitGraphPlus.openRemoteInBrowser', { remote: { name: msg.payload.name } });
        break;
      case 'runCommand': {
        // Only the commands the page's menus offer, with the argument shape
        // the native tree items had ({ branch } / { remote }).
        const { command, branch, remote } = msg.payload;
        if (!BRANCH_VIEW_COMMANDS.has(command)) break;
        void vscode.commands.executeCommand(`gitGraphPlus.${command}`, branch ? { branch } : remote ? { remote } : undefined);
        break;
      }
      case 'copyToClipboard':
        void vscode.env.clipboard.writeText(msg.payload.text);
        break;
      case 'compareBack':
        void vscode.commands.executeCommand('gitGraphPlus.compareBack');
        break;
      case 'setCompareViewMode':
        void vscode.commands.executeCommand(msg.payload.mode === 'list' ? 'gitGraphPlus.changesViewAsList' : 'gitGraphPlus.changesViewAsTree');
        break;
      case 'openCompareDiff':
        this.compareHandlers?.openDiff(msg.payload.path, msg.payload.oldPath);
        break;
      case 'openCompareFile':
        this.compareHandlers?.openFile(msg.payload.path);
        break;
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
      const [branches, remotes] = await Promise.all([
        git.branches(),
        // Remotes failing to load only loses the remote URLs.
        git.remotes().catch(() => [] as RemoteInfo[]),
      ]);
      if (id !== this.fetchId) return; // superseded
      const unchanged = !!this.branchData && !this.branchData.error
        && JSON.stringify(this.branchData) === JSON.stringify({ branches, remotes });
      if (unchanged) {
        // Refreshes come with every write in the working tree (a background
        // build): don't re-send (and re-draw) the same branches.
        this.pending = null;
        return;
      }
      this.branchData = { branches, remotes };
      const current = branches.find(b => b.current && !b.remote);
      // A "gone" upstream (remote branch deleted) counts as no upstream so the
      // toolbar shows Publish instead of Push.
      void vscode.commands.executeCommand('setContext', 'gitGraphPlus.currentBranchHasUpstream', current ? (!!current.upstream && !current.upstreamGone) : true);
    } catch (err) {
      if (id !== this.fetchId) return;
      // Keep what was shown; only a first load shows the error.
      this.branchData ??= { branches: [], remotes: [], error: err instanceof Error ? err.message : String(err) };
    }
    if (id === this.fetchId) {
      this.pending = null;
      if (this.branchData) this.post({ type: 'branches', payload: this.branchData });
    }
  }

  setGitService(gitService: GitService): void {
    this.gitService = gitService;
    this.selectedBranch = null;
    this.branchData = null;
    void this.refresh();
  }

  setDescription(description: string): void {
    this.description = description;
    if (this.view) this.view.description = description;
  }

  // --- Compare Branches ---

  setCompareHandlers(handlers: CompareFileHandlers | null): void {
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
