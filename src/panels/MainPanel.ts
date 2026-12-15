import * as vscode from 'vscode';
import * as path from 'path';
import { readFile, access } from 'fs/promises';
import { GitService, GitError } from '../git/git-service';
import { formatGitError, isAuthFailure, transportFromRemoteUrl } from '../git/git-error-formatter';
import { samePath } from '../utils/path';
import { readTimeoutMs, readInitialCommitCount, readLoadMoreCommitCount, readAutoLoadHistory, readInteractiveRebaseMode, readShowReflogCommits, readShowSignatureStatus, readAvatarMode, readDateFormat, readCommitDetailsDefaultTab, readDiffEncoding, readGraphStyle, readAutoWriteCommitGraph, readBundleParallelLines, readGraphColors } from '../utils/config';
import { buildFullGraph, GraphLayout, type BuildGraphOptions, type FullGraphData } from '../git/git-graph-builder';
import { uncommittedRowFromCounts } from '../git/service/history';
import type { LogCursor } from '../git/log-cursor';
import { diffGraph } from '@shared/graph/append';

type LogPage = { commits: Commit[]; hasMore: boolean; cursor: LogCursor | null };
import { applyGraphFilters, expandableMerges, SIMPLIFIED } from '../git/commit-filter';
import type { AuthorFilter, BranchInfo, Commit, CommitGraphData, LogOptions } from '../git/types';
import { compileBranchColorRules, makeBranchColorResolver } from '../git/branch-color-resolver';
import { triggerVSCodeGitAuth } from '../git/vscode-git-bridge';
import { registry, type RepoHandle } from '../repo/repo-registry';
import type { RepoChange } from '../repo/repo-state';
import { ALL_DOMAINS } from '../repo/domains';
import { avatarFolder, resolveAvatars, setAvatarCacheDir } from '../services/avatar-resolver';
import { resolveGitDirs } from '../services/file-watcher-helpers';
import { RepoDiscoveryService, RepoInfo } from '../services/repo-discovery';
import type { ExtensionMessage, WebviewMessage, ModalDefaults, ShowModalPayload } from '@shared/protocol/messages';
import type { RpcCancel, RpcRequest, RpcResponse } from '@shared/protocol/rpc';
import { RpcServer } from '../utils/rpc-server';
import type { Feature, FeatureContext, HandlerTable } from '../features/context';
import { branchesFeature } from '../features/branches';
import { rebaseFeature } from '../features/rebase';
import { commitsFeature } from '../features/commits';
import { syncFeature } from '../features/sync';
import { remotesFeature } from '../features/remotes';
import { tagsFeature } from '../features/tags';
import { stashFeature } from '../features/stash';
import { worktreesFeature } from '../features/worktrees';
import { diffFeature } from '../features/diff';
import { conflictsFeature } from '../features/conflicts';
import { bisectFeature } from '../features/bisect';
import { flowFeature } from '../features/flow';
import { lfsFeature } from '../features/lfs';
import { miscFeature } from '../features/misc';
import { resolveCommitLinkRules, type LinkRule } from '../git/commit-link-rules';
import {
  resolveRepoRelativePath as resolveRepoRelativePathUtil,
  assertSafeArgPath as assertSafeArgPathUtil,
} from '../utils/path-validation';
import { buildLanguageMaps, type FileIconTheme } from '../utils/icon-theme';
import { findColorTheme, loadColorTheme } from '../utils/color-theme';
import { collectGrammars, loadGrammarBundle, type GrammarContribution, type GrammarRegistration } from '../utils/grammars';
import { resolveDefaultWorktreePath } from '../utils/worktree-path';
import { t } from '../utils/l10n';
import { baseResourceRoots, colorThemeKind, loadWebviewIconTheme, readTreeSettings, webviewHtml } from './webview-support';
import { diffSide } from '../services/change-navigator';
import { relativeInside } from '../utils/path';
import { CURRENT_BRANCH_FOCUS } from '@shared/graph/focus';

/** The sidebar graph's remembered scope: 'current' (default) or 'all'. */
const SIDEBAR_SCOPE_KEY = 'graphx.sidebarScope';

/**
 * Where a graph webview lives: an editor tab (WebviewPanel) or the graph view
 * in the Source Control panel (WebviewView). MainPanel talks to either through this, so the same
 * controller drives both; `kind` picks the bundle and the few behaviours that
 * differ (the sidebar loads a slim bundle without the diff viewer and skips
 * work only the details panel needs).
 */
export interface GraphHost {
  readonly kind: 'panel' | 'sidebar';
  readonly webview: vscode.Webview;
  readonly visible: boolean;
  reveal(preserveFocus?: boolean): void;
  onDidDispose(listener: () => void, thisArgs?: unknown, disposables?: vscode.Disposable[]): vscode.Disposable;
  onDidChangeVisibility(listener: () => void, thisArgs?: unknown, disposables?: vscode.Disposable[]): vscode.Disposable;
  /** The view's header (the sidebar's title and the grey text after it); the editor tab keeps its title. */
  setHeader(title: string, description: string | undefined): void;
  dispose(): void;
}

function panelHost(panel: vscode.WebviewPanel): GraphHost {
  return {
    kind: 'panel',
    webview: panel.webview,
    get visible() { return panel.visible ?? true; },
    reveal: (preserveFocus?: boolean) => preserveFocus === undefined ? panel.reveal() : panel.reveal(panel.viewColumn, preserveFocus),
    onDidDispose: (l, t, d) => panel.onDidDispose(l, t, d),
    onDidChangeVisibility: (l, t, d) => panel.onDidChangeViewState?.(() => l(), t, d) ?? { dispose() {} },
    setHeader: () => {},
    dispose: () => panel.dispose(),
  };
}

function viewHost(view: vscode.WebviewView): GraphHost {
  return {
    kind: 'sidebar',
    webview: view.webview,
    get visible() { return view.visible; },
    reveal: (preserveFocus?: boolean) => view.show(preserveFocus ?? true),
    onDidDispose: (l, t, d) => view.onDidDispose(l, t, d),
    onDidChangeVisibility: (l, t, d) => view.onDidChangeVisibility(l, t, d),
    setHeader: (title, description) => {
      view.title = title;
      view.description = description;
    },
    // A view can't be closed from code; dropping the controller is enough.
    dispose: () => {},
  };
}

/**
 * Whether `rows` begins with the commits of `prefix` (the same objects; the
 * Working Changes row may have been swapped for new counts, which doesn't
 * change its layout).
 */
function startsWith(rows: readonly Commit[], prefix: readonly Commit[]): boolean {
  if (rows.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (rows[i] !== prefix[i] && !(rows[i].hash === 'UNCOMMITTED' && prefix[i].hash === 'UNCOMMITTED')) return false;
  }
  return true;
}

/** A failure as the user sees it. GitError: its stderr, without the "git xxx failed (exit N):" prefix. */
function describeError(err: unknown): string {
  return err instanceof GitError ? formatGitError(err.stderr) : err instanceof Error ? err.message : String(err);
}

/** "Compare with current branch" from a graph; base undefined = the current branch. */
export interface CompareRequest {
  repoPath: string;
  git: GitService;
  base?: string;
  compare: string;
}

export class MainPanel {
  public static currentPanel: MainPanel | undefined;
  /** The graph view in the Source Control panel, while its view is resolved. */
  public static sidebarView: MainPanel | undefined;
  private static readonly viewType = 'graphx';
  private static savedRemoteFilter: string[] | undefined = undefined;
  private static savedBranchFilter: string[] | undefined = undefined;
  // Graph view state (#95 Simplify + collapsed merges), kept for the session
  // like the filters above and restored by the next panel's first getLog.
  private static savedSimplifyGraph = false;
  private static savedCollapsedMerges: string[] = [];
  private static extraEnv: Record<string, string> | undefined = undefined;
  // Shared across panels in this extension host. The on-disk cache lives under
  // globalStorage so every VS Code window reuses the same avatars instead of
  // each one re-fetching from gravatar.com (issue #38).

  private readonly panel: GraphHost;
  private readonly extensionUri: vscode.Uri;
  private repoPath: string;
  private gitService: GitService;
  /** This repository's shared state (refs, stash, worktrees, working-tree counts). */
  private repo: RepoHandle;
  private repoSubscription: vscode.Disposable | undefined;
  private disposables: vscode.Disposable[] = [];
  private allConflictFiles: string[] = [];
  private currentLimit = 1000;
  private currentRemoteFilter: string[] | undefined = undefined;
  private currentBranchFilter: string[] | undefined = undefined;
  /** A branch label was clicked: the log shows only this full ref until Back.
   *  Overrides the branch filter without replacing it, and is never saved. */
  private focusedBranch: string | undefined = undefined;
  /** Only this author's commits, listed flat (no layout) until cleared.
   *  Combines with the branch focus and filters; never saved. */
  private authorFilter: AuthorFilter | undefined = undefined;
  private isFirstGetLog = true;
  private graphStateRestored = false;
  private simplifyGraph = false;
  private collapsedMerges = new Set<string>();
  /** Last normal (unpinned) log, so view toggles re-render without git log. */
  private rawLog: { commits: Commit[]; branches: BranchInfo[]; hasMore: boolean; remoteFilter: string[] | undefined; branchFilter: string[] | undefined; focus: string | undefined; author: string | undefined; limit: number } | null = null;
  /** Layout of the unfiltered rawLog, reused when every view filter is off. */
  private fullGraphCache: { raw: Commit[]; data: FullGraphData } | null = null;
  /** The lane assignment of the last laid-out rows, continued by layoutRows. */
  private graphLayout: { layout: GraphLayout; rows: Commit[]; colorKey: string; colorCount: number } | null = null;
  /** The last log payload posted (its `version`): getLog replies may be a delta against it. */
  private posted: CommitGraphData | null = null;
  private logVersion = 0;
  /** The commits behind the last graph payload, bodies included (commitBodies, searchBodies). */
  private postedRaw: readonly Commit[] = [];
  private bodyIndex: { of: readonly Commit[]; map: Map<string, string> } = { of: [], map: new Map() };
  private readonly wireCommits = new WeakMap<Commit, Commit>();
  /** The walk behind rawLog, paused after its last commit: Load more reads on from it. */
  private logCursor: { cursor: LogCursor; key: string } | null = null;
  private logSequence = 0;
  private reflogSequence = 0;
  private statsSequence = 0;
  private repoGeneration = 0;
  // Two independent guards: selecting a commit (loads its file list) and
  // selecting a file (loads that file's diff) are different axes, so a file
  // request must not invalidate a pending commit-files request and vice versa.
  // getFileDiff and getUncommittedFileDiff share `fileDiffSequence` because
  // both deliver `fileDiffData` to the same panel — a newer file selection
  // should supersede an older one regardless of committed/uncommitted source.
  private cachedRepos: RepoInfo[] = [];
  private disposed = false;
  private headerSequence = 0;
  public static onRepoChange: ((repoPath: string) => void) | null = null;
  /** A graph asked to compare two refs. */
  public static onCompareRequested: ((req: CompareRequest) => void | Promise<void>) | null = null;
  /** The sidebar graph's lane colour of each branch (the Branches view colours its rows with them). */
  public static onLaneColors: ((colors: Record<string, string>) => void) | null = null;
  /** Set while the sidebar view is hidden and a refresh was skipped. */
  private staleWhileHidden = false;

  /** Safe postMessage: drops messages after disposal and swallows the throw
   *  that VS Code raises if the underlying webview has gone away. Use this
   *  in every async path that may resolve after the user closes the panel. */
  private post(msg: ExtensionMessage | RpcResponse): void {
    if (this.disposed) return;
    try {
      this.panel.webview.postMessage(msg);
    } catch {
      // Webview was torn down between our check and the call (e.g., user
      // closed the panel mid-flight). Nothing to do.
    }
  }

  public static setExtraEnv(env: Record<string, string>): void {
    this.extraEnv = env;
    this.currentPanel?.gitService.setExtraEnv(env);
    this.sidebarView?.gitService.setExtraEnv(env);
  }

  /** Directory for the persistent avatar cache (typically under globalStorage). */
  public static setAvatarCacheDir(dir: string): void {
    setAvatarCacheDir(dir);
  }

  private static globalState: vscode.Memento | undefined;
  public static setGlobalState(memento: vscode.Memento): void {
    MainPanel.globalState = memento;
  }

  private static readUiPrefs(): { diffMode: 'inline' | 'side-by-side'; fileViewMode: 'tree' | 'list'; fileSortKey: 'path' | 'name' | 'status' } {
    const stored = MainPanel.globalState?.get<{ diffMode?: 'inline' | 'side-by-side'; fileViewMode?: 'tree' | 'list'; fileSortKey?: 'path' | 'name' | 'status' }>('graphx.uiPrefs') ?? {};
    return { diffMode: stored.diffMode ?? 'inline', fileViewMode: stored.fileViewMode ?? 'tree', fileSortKey: stored.fileSortKey ?? 'path' };
  }

  /** This webview's last view of the avatar folder; null until first checked. */
  private avatarFolderSignature: string | null = null;

  /** Tells the webview to re-request its avatars when a picture in the folder
   *  was added, removed or replaced since the last check. */
  private async checkAvatarFolder(): Promise<void> {
    if (readAvatarMode() === 'off') return;
    const signature = await avatarFolder().signature().catch(() => null);
    if (signature === null) return;
    const previous = this.avatarFolderSignature;
    this.avatarFolderSignature = signature;
    if (previous !== null && previous !== signature) this.post({ type: 'avatarsChanged' });
  }

  private resolveRepoRelativePath(rel: unknown, op: string): string {
    return resolveRepoRelativePathUtil(this.repoPath, rel, op);
  }

  private assertSafeArgPath(p: unknown, op: string): string {
    return assertSafeArgPathUtil(p, op);
  }

  private createGitService(repoPath: string): GitService {
    const svc = new GitService(repoPath);
    if (MainPanel.extraEnv) svc.setExtraEnv(MainPanel.extraEnv);
    svc.setWarningHandler(msg => {
      // Surface non-fatal git failures (e.g., stash log / uncommitted status / remote list
      // failures) to the webview so the user knows the displayed graph may be incomplete.
      this.post({ type: 'error', payload: { message: `Graphx: ${msg}` } });
    });
    // On auth failure (missing/invalid HTTPS credentials), route through the
    // built-in `vscode.git` extension so the user sees the same credential
    // prompt as the SCM panel. Once they sign in, the OS credential helper
    // caches it and our retried spawn-based command succeeds.
    svc.setAuthRetryHandler(remote => triggerVSCodeGitAuth(repoPath, remote));
    svc.setDefaultTimeout(readTimeoutMs());
    svc.setFallbackEncoding(readDiffEncoding(repoPath));
    return svc;
  }

  private readModalDefaults(): ModalDefaults {
    const cfg = vscode.workspace.getConfiguration('graphx');
    const g = <T>(key: string, fallback: T): T => cfg.get<T>(`defaults.${key}`, fallback);
    return {
      push: { force: g('push.force', 'none'), setUpstream: g('push.setUpstream', true), allTags: g('push.allTags', false) },
      pull: { rebase: g('pull.rebase', true), stash: g('pull.stash', false) },
      fetch: { allRemotes: g('fetch.allRemotes', false) },
      merge: { mode: g('merge.mode', 'default'), pushAfter: g('merge.pushAfter', false), deleteSource: g('merge.deleteSource', false) },
      rebase: { autostash: g('rebase.autostash', false), pushAfter: g('rebase.pushAfter', false) },
      amend: { keepMessage: g('amend.keepMessage', true), resetDate: g('amend.resetDate', false), resetAuthor: g('amend.resetAuthor', false), only: g('amend.only', false), pushAfter: g('amend.pushAfter', false) },
      checkout: { dirty: g('checkout.dirty', 'keep') },
      checkoutRemote: { dirty: g('checkoutRemote.dirty', 'keep') },
      createBranch: { checkout: g('createBranch.checkout', true), publish: g('createBranch.publish', false) },
      createTag: { push: g('createTag.push', true) },
      cherryPick: { noCommit: g('cherryPick.noCommit', false), pushAfter: g('cherryPick.pushAfter', false) },
      revert: { noCommit: g('revert.noCommit', false), pushAfter: g('revert.pushAfter', false) },
      reset: { mode: g('reset.mode', 'mixed') },
      stashSave: { includeUntracked: g('stashSave.includeUntracked', true), keepIndex: g('stashSave.keepIndex', false) },
      deleteBranch: { force: g('deleteBranch.force', false), deleteRemote: g('deleteBranch.deleteRemote', false) },
      deleteTag: { deleteRemote: g('deleteTag.deleteRemote', false) },
      removeWorktree: { deleteBranch: g('removeWorktree.deleteBranch', false) },
    } as ModalDefaults;
  }

  /**
   * Use VS Code's built-in Git extension as an authoritative source for repos
   * already discovered by the editor. The filesystem scanner below is still
   * useful as a fallback/supplement, but it intentionally has depth/ignore
   * limits and can miss repos that VS Code's SCM view already knows about.
   */
  private async getVsCodeGitRepoPaths(): Promise<string[]> {
    try {
      const gitExtension = vscode.extensions.getExtension('vscode.git');
      if (!gitExtension) return [];

      const extensionExports = gitExtension.isActive
        ? gitExtension.exports
        : await gitExtension.activate();
      const api = (extensionExports as {
        getAPI?: (version: number) => {
          repositories?: Array<{ rootUri?: vscode.Uri }>;
        };
      } | undefined)?.getAPI?.(1);

      return (api?.repositories ?? [])
        .map(repo => repo.rootUri?.fsPath)
        .filter((repoPath): repoPath is string => typeof repoPath === 'string' && repoPath.length > 0);
    } catch {
      return [];
    }
  }

  // Width (px) of the colored branch-badge bar, mapped from the user setting.
  private readBadgeBarWidth(): number {
    const level = vscode.workspace
      .getConfiguration('graphx')
      .get<'thin' | 'medium' | 'thick'>('branchBadgeBarThickness', 'thin');
    return level === 'thick' ? 8 : level === 'medium' ? 6 : 4;
  }

  private makeBranchColorResolver(): (name: string) => string | undefined {
    const raw = vscode.workspace.getConfiguration('graphx').get('branchColors');
    return makeBranchColorResolver(compileBranchColorRules(raw));
  }

  /** The lane colours for the active theme (light themes have their own list). */
  private graphColors(): string[] {
    const kind = MainPanel.colorThemeKind();
    return readGraphColors(kind === 'light' || kind === 'highContrastLight');
  }

  /** The colour settings or the theme changed: send the colours, and lay the
   *  log out again when there are more or fewer of them to hand out. */
  private updateGraphColors(): void {
    const colors = this.graphColors();
    this.post({ type: 'setGraphColors', payload: { colors } });
    if (!this.graphLayout || this.graphLayout.colorCount === colors.length) return;
    this.fullGraphCache = null;
    this.postFilteredLog();
  }

  // Resolve commit-message link rules from settings + the origin remote URL.
  private async getCommitLinkRules(): Promise<LinkRule[]> {
    const cfg = vscode.workspace.getConfiguration('graphx');
    const custom = cfg.get('commitMessageLinks');
    const autoDetect = cfg.get<boolean>('autoDetectRepoLinks', true);
    let remoteUrl: string | null = null;
    if (autoDetect) {
      try {
        remoteUrl = await this.gitService.getRemoteUrl('origin');
      } catch {
        // No origin (or no remote) — built-in detection simply yields nothing.
        remoteUrl = null;
      }
    }
    return resolveCommitLinkRules(custom, autoDetect, remoteUrl);
  }

  private async postCommitLinkRules(): Promise<void> {
    const rules = await this.getCommitLinkRules();
    this.post({ type: 'setCommitLinkRules', payload: { rules } });
  }

  private constructor(
    panel: GraphHost,
    extensionUri: vscode.Uri,
    repoPath: string
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.repoPath = repoPath;
    this.gitService = this.createGitService(repoPath);

    this.repo = this.attachRepo(repoPath);
    this.focusedBranch = this.baseFocus();
    void this.updateHeader();

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('graphx.graphSortOrder')) {
          this.refreshAll();
        }
        if (e.affectsConfiguration('graphx.interactiveRebase.mode')) {
          this.post({ type: 'setInteractiveRebaseMode', payload: { mode: readInteractiveRebaseMode() } });
        }
        if (e.affectsConfiguration('graphx.defaults')) {
          this.post({ type: 'setDefaults', payload: this.readModalDefaults() });
        }
        if (e.affectsConfiguration('graphx.branchBadgeBarThickness')) {
          this.post({ type: 'setBadgeBarThickness', payload: { width: this.readBadgeBarWidth() } });
        }
        if (e.affectsConfiguration('graphx.loadMoreCommitCount')) {
          this.post({ type: 'setLoadMoreCount', payload: { count: readLoadMoreCommitCount() } });
        }
        if (e.affectsConfiguration('graphx.graphStyle')) {
          this.post({ type: 'setGraphStyle', payload: { style: readGraphStyle() } });
        }
        if (e.affectsConfiguration('graphx.bundleParallelLines')) {
          // Re-lay out the loaded log; the cached layout was built with the old value.
          this.fullGraphCache = null;
          this.postFilteredLog();
        }
        if (e.affectsConfiguration('graphx.autoLoadHistory')) {
          this.post({ type: 'setAutoLoadHistory', payload: { enabled: readAutoLoadHistory() } });
        }
        if (e.affectsConfiguration('graphx.commitDetails.defaultTab')) {
          this.post({ type: 'setCommitDetailsDefaultTab', payload: { tab: readCommitDetailsDefaultTab() } });
        }
        if (e.affectsConfiguration('graphx.showSignatureStatus')) {
          // Icons are fetched lazily by the webview, so no log reload is needed.
          this.post({ type: 'setShowSignatureStatus', payload: { enabled: readShowSignatureStatus() } });
        }
        if (e.affectsConfiguration('graphx.avatars') || e.affectsConfiguration('graphx.showAvatars')) {
          this.post({ type: 'setAvatarMode', payload: { mode: readAvatarMode() } });
        }
        if (
          e.affectsConfiguration('graphx.dateType') ||
          e.affectsConfiguration('graphx.dateFormat') ||
          e.affectsConfiguration('graphx.dateFormatPattern') ||
          e.affectsConfiguration('graphx.dateLocale')
        ) {
          this.post({ type: 'setDateFormat', payload: readDateFormat() });
        }
        if (e.affectsConfiguration('graphx.showReflogCommits')) {
          this.post({ type: 'setShowReflogCommits', payload: { enabled: readShowReflogCommits() } });
          this.refreshAll();
        }
        if (e.affectsConfiguration('graphx.branchColors')) {
          this.refreshAll();
        }
        if (e.affectsConfiguration('graphx.graphColors') || e.affectsConfiguration('graphx.graphColorsLight')) {
          this.updateGraphColors();
        }
        if (
          e.affectsConfiguration('graphx.commitMessageLinks') ||
          e.affectsConfiguration('graphx.autoDetectRepoLinks')
        ) {
          void this.postCommitLinkRules();
        }
        if (e.affectsConfiguration('workbench.tree.indent') || e.affectsConfiguration('workbench.tree.renderIndentGuides')) {
          this.postTreeSettings();
        }
        if (e.affectsConfiguration('workbench.iconTheme')) {
          void this.postFileIconTheme().catch(() => {});
        }
        if (e.affectsConfiguration('graphx.timeout')) {
          this.gitService.setDefaultTimeout(readTimeoutMs());
        }
        if (e.affectsConfiguration('graphx.diffEncoding') || e.affectsConfiguration('files.encoding')) {
          // Applies to the next diff the user opens.
          this.gitService.setFallbackEncoding(readDiffEncoding(this.repoPath));
        }
      })
    );

    // Light/high-contrast themes pick different icon variants (resend the
    // kind), and light ones have their own lane colours.
    const colorThemeSub = vscode.window.onDidChangeActiveColorTheme?.(() => {
      this.updateGraphColors();
      this.post({ type: 'setFileIconTheme', payload: { theme: this.fileIconTheme, kind: MainPanel.colorThemeKind() } });
      if (this.panel.kind === 'sidebar') return;
      void this.postSyntaxTheme().catch(() => {});
    });
    if (colorThemeSub) this.disposables.push(colorThemeSub);

    // The sidebar's changed-files list selects the file of the active diff
    // (opened from the list, by Next/Previous Change, or by switching tabs).
    if (this.panel.kind === 'sidebar') {
      const onTabs = vscode.window.tabGroups?.onDidChangeTabs?.(() => this.postActiveDiff());
      const onEditor = vscode.window.onDidChangeActiveTextEditor?.(() => this.postActiveDiff());
      for (const sub of [onTabs, onEditor]) if (sub) this.disposables.push(sub);
    }

    this.panel.webview.html = this.getHtmlForWebview(this.panel.webview);

    // Posted now, and again on `webviewReady`: messages that arrive before the
    // webview script has attached its listener are dropped, so on first open
    // these could be lost and the settings ignored until changed.
    this.postInitialSettings();

    this.panel.webview.onDidReceiveMessage(
      (message: WebviewMessage | RpcRequest | RpcCancel) => RpcServer.isMessage(message) ? this.rpc.handle(message) : this.handleMessage(message),
      null,
      this.disposables
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // A hidden sidebar view skips refreshes (see refreshAll) and catches up
    // when it is shown again.
    this.panel.onDidChangeVisibility(() => {
      if (this.panel.visible && this.staleWhileHidden) {
        this.staleWhileHidden = false;
        void this.refreshAll();
      }
    }, null, this.disposables);

    // Discover repos (including submodules) once on init
    this.sendRepoList();
    // One writer is enough: the sidebar graph only writes the commit-graph
    // file when no editor graph is open to do it.
    if (this.panel.kind === 'panel' || !MainPanel.currentPanel) this.maybeWriteCommitGraph();
  }

  /**
   * Host the graph in the sidebar's webview view. Called from the view
   * provider each time VS Code (re)creates the view.
   */
  public static resolveSidebarView(view: vscode.WebviewView, extensionUri: vscode.Uri, repoPath: string): void {
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: MainPanel.baseResourceRoots(extensionUri),
    };
    MainPanel.sidebarView?.dispose();
    MainPanel.sidebarView = new MainPanel(viewHost(view), extensionUri, repoPath);
  }

  public getRepoPath(): string { return this.repoPath; }

  public isVisible(): boolean { return !this.disposed && this.panel.visible; }

  /** Select and scroll to `hash` in this graph. */
  /** Select and scroll to a commit; `showFiles` also lists its changed files
   *  (the sidebar swaps its graph for the list, the editor graph opens its Changes tab). */
  public revealCommit(hash: string, showFiles = false): void {
    this.panel.reveal(true);
    this.post({ type: 'revealCommit', payload: showFiles ? { hash, detailsTab: 'changes' } : { hash } });
  }

  public static createOrShow(extensionUri: vscode.Uri, repoPathHint?: string): void {
    let repoPath: string | undefined = repoPathHint;

    if (!repoPath) {
      // Try to find the repo associated with the active editor
      const activeEditor = vscode.window.activeTextEditor;
      if (activeEditor) {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri);
        if (workspaceFolder) {
          repoPath = workspaceFolder.uri.fsPath;
        }
      }
    }

    // Fallback to first workspace folder
    if (!repoPath) {
      repoPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }

    if (!repoPath) {
      vscode.window.showWarningMessage('Graphx: No workspace folder open.');
      return;
    }

    if (MainPanel.currentPanel) {
      // If a specific repo is requested, switch to it before revealing
      if (repoPathHint && MainPanel.currentPanel.repoPath !== repoPathHint) {
        MainPanel.currentPanel.switchRepo(repoPathHint);
      }
      // No column: reveal where the user left it instead of pulling it back
      // into the first editor group.
      MainPanel.currentPanel.panel.reveal();
      return;
    }

    // Open in the active editor group, like any other editor.
    const panel = vscode.window.createWebviewPanel(
      MainPanel.viewType,
      'Graphx',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: MainPanel.baseResourceRoots(extensionUri),
      }
    );

    MainPanel.attach(panel, extensionUri, repoPath);
  }

  /** Webview type id, for registering the panel serializer. */
  public static readonly panelViewType = MainPanel.viewType;

  /**
   * Restore a graph tab VS Code kept across a window reload. The serializer
   * hands back a bare panel: its options and icon are set again here, then it
   * is wired up exactly like a newly created one. A second restored panel
   * (only possible from an older session) is closed, keeping the single-panel
   * invariant.
   */
  public static revive(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, repoPath: string): void {
    if (MainPanel.currentPanel) {
      panel.dispose();
      return;
    }
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: MainPanel.baseResourceRoots(extensionUri),
    };
    MainPanel.attach(panel, extensionUri, repoPath);
  }

  private static attach(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, repoPath: string): void {
    // Set tab icon (light bg → dark icon, dark bg → light icon)
    panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'resources', 'icon-light.svg'),
      dark: vscode.Uri.joinPath(extensionUri, 'resources', 'icon-dark.svg'),
    };
    MainPanel.currentPanel = new MainPanel(panelHost(panel), extensionUri, repoPath);
  }

  public async postRefresh(): Promise<void> {
    await this.refreshAll();
  }

  /**
   * Point the panel at a different repo: rebuild the GitService, reset
   * repo-specific state, swap the file watcher, notify repo-bound webview
   * widgets, and notify the sidebar. Callers still own posting the repo list
   * and triggering the refresh.
   *
   * NOTE: the sequence guards (logSequence/*Sequence) are
   * intentionally NOT reset. They stay monotonic for the panel's lifetime and
   * are advanced on repo switches so any request still in flight against the old
   * repo cannot paint stale data over the current repo.
   */
  private swapRepo(newPath: string): void {
    this.repoGeneration++;
    for (const feature of Object.values(this.features) as Feature[]) feature.onRepoSwap?.();
    this.logSequence++;
    this.reflogSequence++;
    this.statsSequence++;

    this.repoPath = newPath;
    this.gitService.dispose();
    this.gitService = this.createGitService(newPath);

    this.allConflictFiles = [];
    this.isFirstGetLog = true;
    this.currentRemoteFilter = undefined;
    this.currentBranchFilter = undefined;
    this.focusedBranch = this.baseFocus();
    this.authorFilter = undefined;
    // Collapsed merges are hashes of the old repo; Simplify is a view mode and stays.
    this.collapsedMerges.clear();
    this.rawLog = null;
    this.fullGraphCache = null;
    this.graphLayout = null;
    this.posted = null;
    this.dropLogCursor();

    this.detachRepo();
    this.repo = this.attachRepo(newPath);
    void this.updateHeader();

    MainPanel.onRepoChange?.(newPath);
    this.post({ type: 'repoChanged', payload: { what: 'repo' } });
    this.maybeWriteCommitGraph();
  }

  public async switchRepo(newPath: string): Promise<void> {
    if (samePath(newPath, this.repoPath)) { return; }
    this.swapRepo(newPath);

    // The discovered list can lag behind the repo VS Code's SCM switched to
    // (e.g. it sits deeper than discovery scans). Add the active repo so the
    // webview can resolve its header/dropdown entry instead of falling back to
    // the first repo while the graph already shows the new one. See issue #96.
    if (!this.cachedRepos.some(r => samePath(r.path, this.repoPath))) {
      this.cachedRepos = [...this.cachedRepos, { path: this.repoPath, name: path.basename(this.repoPath), type: 'root' }];
    }

    this.post({
      type: 'repoList',
      payload: { repos: this.cachedRepos, active: this.repoPath },
    });

    await this.refreshAll();
  }

  /** Opens the Add Worktree dialog in this graph (its menu, the picker, the Graph view's "…" menu). */
  public async showAddWorktree(startPoint?: string): Promise<void> {
    const defaultPath = await resolveDefaultWorktreePath(this.gitService, this.gitService.rootPath);
    this.postShowModal({ modal: 'addWorktree', defaultPath, startPoint });
  }

  /** Shows this graph, focused (the dialog takes the keyboard), and opens the dialog in it. */
  public postShowModal(payload: ShowModalPayload): void {
    this.panel.reveal(false);
    this.post({ type: 'showModal', payload });
  }

  private static pendingModal: ShowModalPayload | null = null;

  public static showModalWithPanel(extensionUri: vscode.Uri, payload: ShowModalPayload): void {
    if (MainPanel.currentPanel) {
      MainPanel.currentPanel.postShowModal(payload);
    } else {
      MainPanel.pendingModal = payload;
      MainPanel.createOrShow(extensionUri);
    }
  }

  private static baseResourceRoots(extensionUri: vscode.Uri): vscode.Uri[] {
    return baseResourceRoots(extensionUri);
  }

  private fileIconTheme: FileIconTheme | null = null;

  private postTreeSettings(): void {
    this.post({ type: 'setTreeSettings', payload: readTreeSettings() });
  }

  private static colorThemeKind(): 'light' | 'dark' | 'highContrast' | 'highContrastLight' {
    return colorThemeKind();
  }

  /** The file icon theme for the file lists (see loadWebviewIconTheme). */
  private async postFileIconTheme(): Promise<void> {
    this.fileIconTheme = await loadWebviewIconTheme(this.panel.webview, this.extensionUri);
    this.post({ type: 'setFileIconTheme', payload: { theme: this.fileIconTheme, kind: MainPanel.colorThemeKind() } });
  }

  private grammars: GrammarContribution[] | null = null;

  /**
   * Send the user's color theme and language maps so the diff view highlights
   * code like the editor does (issue #60). A null theme means "use Dark+/Light+".
   */
  private async postSyntaxTheme(): Promise<void> {
    const extensions = vscode.extensions?.all ?? [];
    const themeId = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
    const located = findColorTheme(themeId, extensions);
    const theme = located ? await loadColorTheme(located.manifest, located.type, p => readFile(p, 'utf8')) : null;
    const languages = buildLanguageMaps(
      extensions.flatMap(e => (e.packageJSON as { contributes?: { languages?: [] } })?.contributes?.languages ?? []),
    );
    this.post({ type: 'setSyntaxTheme', payload: { theme, languages } });
  }

  private async loadGrammar(languageId: string): Promise<GrammarRegistration[] | null> {
    this.grammars ??= collectGrammars(vscode.extensions?.all ?? []);
    return loadGrammarBundle(languageId, this.grammars, p => readFile(p, 'utf8')).catch(() => null);
  }

  /** Request/response calls from the webview (shared/protocol/rpc.ts). Reads
   *  `this.gitService` per call, so a repo switch applies to the next one. */
  private readonly rpc = new RpcServer({
    checkDirty: () => this.gitService.isDirty(),
    predictConflicts: ({ ours, theirs, mode, mergeBase }) => mode === 'rebase'
      ? this.gitService.predictRebaseConflicts(ours, theirs)
      : this.gitService.predictConflicts(ours, theirs, mergeBase),
    predictCherryPickConflicts: ({ commits }) => this.gitService.predictCherryPickConflicts(commits),
    getGrammar: ({ languageId }) => this.loadGrammar(languageId),
    commitBodies: ({ hashes }) => this.commitBodies(hashes),
    searchBodies: ({ query }) => this.searchBodies(query),
    workingLineStats: ({ untracked }) => this.gitService.uncommittedNumstat(untracked),
    branchCreators: () => this.repo.state.branchCreators(),
    remoteBranchMergeState: ({ remote, name }) => this.gitService.remoteBranchMergeState(name, remote),
  }, msg => this.post(msg), describeError);

  /**
   * A commit as posted in a graph payload: without its body (the webview
   * asks for the ones it shows, commitBodies). One copy per commit, so the
   * rows of successive payloads stay the same objects (diffGraph). The
   * Working Changes row keeps its body: the counts.
   */
  private toWire(c: Commit): Commit {
    if (c.body === undefined || c.hash === 'UNCOMMITTED') return c;
    let w = this.wireCommits.get(c);
    if (!w) {
      const { body: _body, ...rest } = c;
      w = rest;
      this.wireCommits.set(c, w);
    }
    return w;
  }

  /** The bodies of the commits last posted, by hash (rebuilt when those change). */
  private loadedBodies(): Map<string, string> {
    if (this.bodyIndex.of !== this.postedRaw) {
      const map = new Map<string, string>();
      for (const c of this.postedRaw) if (c.body !== undefined) map.set(c.hash, c.body);
      this.bodyIndex = { of: this.postedRaw, map };
    }
    return this.bodyIndex.map;
  }

  private async commitBodies(hashes: string[]): Promise<Record<string, string>> {
    const loaded = this.loadedBodies();
    const bodies: Record<string, string> = {};
    const missing: string[] = [];
    for (const h of hashes) {
      const b = loaded.get(h);
      if (b !== undefined) bodies[h] = b;
      else missing.push(h);
    }
    // Not in the graph (any more): a pinned slice replaced, a refresh in between.
    if (missing.length > 0) Object.assign(bodies, await this.gitService.commitBodies(missing));
    return bodies;
  }

  /** The search bar's body matches (its own haystack has no bodies). */
  private searchBodies(query: string): string[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hashes: string[] = [];
    for (const c of this.postedRaw) {
      if (c.hash !== 'UNCOMMITTED' && c.body && c.body.toLowerCase().includes(q)) hashes.push(c.hash);
    }
    return hashes;
  }

  private static pendingReveal: string | null = null;

  /**
   * Show `hash` in the graph with the details panel on its Changes tab
   * (sidebar stash click). An open panel on the same repo gets it right away;
   * otherwise it is queued and sent once the (new or switched) webview has
   * loaded, so the reveal can find the commit in the normal graph first.
   */
  public static revealInGraph(extensionUri: vscode.Uri, repoPath: string, hash: string): void {
    const current = MainPanel.currentPanel;
    if (current && samePath(current.repoPath, repoPath)) {
      current.panel.reveal();
      current.postRevealCommit(hash);
      return;
    }
    if (current) {
      current.panel.reveal();
      void current.switchRepo(repoPath).then(() => current.postRevealCommit(hash));
      return;
    }
    MainPanel.pendingReveal = hash;
    MainPanel.createOrShow(extensionUri, repoPath);
  }

  private static pendingSidebarReveal: string | null = null;

  /**
   * Select `hash` in the Source Control panel's graph (sidebar branch, remote
   * branch or tag click), keeping focus where it is. A graph view VS Code has
   * not created yet (collapsed, never shown or hidden) is shown, and gets the
   * reveal once its webview has loaded.
   */
  public static revealInSidebar(repoPath: string, hash: string): void {
    const sidebar = MainPanel.sidebarView;
    if (sidebar && !sidebar.disposed) {
      if (samePath(sidebar.repoPath, repoPath)) {
        sidebar.revealCommit(hash);
      } else {
        void sidebar.switchRepo(repoPath).then(() => sidebar.revealCommit(hash));
      }
      return;
    }
    MainPanel.pendingSidebarReveal = hash;
    void vscode.commands.executeCommand('graphx.graphView.focus');
  }

  private static pendingSidebarModal: ShowModalPayload | null = null;

  /**
   * Open a dialog in the Source Control panel's graph on `repoPath` (the branch
   * operations of the Branches view and the sidebar picker), not in the editor
   * graph. A graph view VS Code has not created yet is shown, and gets the
   * dialog once its webview has loaded.
   */
  public static showModalInSidebar(repoPath: string, payload: ShowModalPayload): void {
    const sidebar = MainPanel.sidebarView;
    if (sidebar && !sidebar.disposed) {
      if (samePath(sidebar.repoPath, repoPath)) {
        sidebar.postShowModal(payload);
      } else {
        void sidebar.switchRepo(repoPath).then(() => sidebar.postShowModal(payload));
      }
      return;
    }
    MainPanel.pendingSidebarModal = payload;
    void vscode.commands.executeCommand('graphx.graphView.focus');
  }

  /** A full commit hash shortened like git's `%h`; branch and tag names (and
   *  already-short hashes) are returned as they are. */
  private async abbrev(ref: string): Promise<string> {
    return /^[0-9a-f]{40}$/i.test(ref) ? this.gitService.shortHash(ref) : ref;
  }

  private postRevealCommit(hash: string): void {
    this.post({ type: 'revealCommit', payload: { hash, detailsTab: 'changes' } });
  }

  private processPendingReveal(): void {
    if (MainPanel.pendingReveal) {
      const hash = MainPanel.pendingReveal;
      MainPanel.pendingReveal = null;
      this.postRevealCommit(hash);
    }
  }

  public processPendingModal(): void {
    if (MainPanel.pendingModal) {
      const payload = MainPanel.pendingModal;
      MainPanel.pendingModal = null;
      this.post({ type: 'showModal', payload });
    }
  }

  /** Every setting the webview mirrors; sent on creation and when it reports ready. */
  private lastActiveDiff = '';

  /** Tell the webview which file of this repo the active diff editor shows (see the sidebar's file list). */
  private postActiveDiff(force = false): void {
    const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
    const DiffInput = vscode.TabInputTextDiff;
    if (!input || !DiffInput || !(input instanceof DiffInput)) return;
    const side = diffSide(input.modified);
    const rel = side && relativeInside(this.repoPath, side.fsPath);
    if (!side || !rel) return;
    const key = `${rel}|${side.ref}`;
    if (!force && key === this.lastActiveDiff) return;
    this.lastActiveDiff = key;
    this.post({ type: 'activeDiff', payload: { path: rel, ref: side.ref } });
  }

  private postInitialSettings(): void {
    const homeDir = process.env.HOME || process.env.USERPROFILE || '';
    this.post({ type: 'setHomeDir', payload: { homeDir } });
    if (this.panel.kind === 'sidebar') this.postActiveDiff(true);
    this.post({ type: 'setDefaults', payload: this.readModalDefaults() });
    this.post({ type: 'setBadgeBarThickness', payload: { width: this.readBadgeBarWidth() } });
    this.post({ type: 'setGraphColors', payload: { colors: this.graphColors() } });
    this.post({ type: 'setLoadMoreCount', payload: { count: readLoadMoreCommitCount() } });
    this.post({ type: 'setGraphStyle', payload: { style: readGraphStyle() } });
    this.post({ type: 'setAutoLoadHistory', payload: { enabled: readAutoLoadHistory() } });
    this.post({ type: 'setCommitDetailsDefaultTab', payload: { tab: readCommitDetailsDefaultTab() } });
    this.post({ type: 'setShowReflogCommits', payload: { enabled: readShowReflogCommits() } });
    this.post({ type: 'setShowSignatureStatus', payload: { enabled: readShowSignatureStatus() } });
    this.post({ type: 'setAvatarMode', payload: { mode: readAvatarMode() } });
    void this.checkAvatarFolder(); // baseline, so later changes are noticed
    this.post({ type: 'setDateFormat', payload: readDateFormat() });
    this.post({ type: 'setInteractiveRebaseMode', payload: { mode: readInteractiveRebaseMode() } });
    this.post({ type: 'setUiPrefs', payload: MainPanel.readUiPrefs() });
    void this.postCommitLinkRules();
    // File icons and tree settings serve the file lists (details panel, and the
    // sidebar's changed-files list); the syntax theme only the details panel's
    // diff viewer, which the sidebar bundle doesn't have.
    this.postTreeSettings();
    void this.postFileIconTheme().catch(err => console.warn('Graphx: file icon theme load failed:', err));
    if (this.panel.kind === 'sidebar') return;
    void this.postSyntaxTheme().catch(err => console.warn('Graphx: syntax theme load failed:', err));
  }

  /**
   * The messages MainPanel answers itself: the log and its view state, search,
   * reflog, stats, repos and the host. The others are in src/features/.
   */
  private graphHandlers() {
    return {
      webviewReady: async () => {
        this.postInitialSettings();
      },
      getLog: async (message) => {
        // Manual Refresh: everything is re-read, and the sidebar views hear
        // of it. Started before any await, so a getBranches right behind
        // this message waits for it (settled()).
        const forced = message.payload.refresh
          ? this.repo.state.refresh(ALL_DOMAINS, { origin: this, force: true }).catch(() => {})
          : undefined;
        const cfg = vscode.workspace.getConfiguration('graphx');
        const sortOrder = cfg.get<'author-date' | 'date' | 'topological'>('graphSortOrder', 'topological');
        const requestedLimit = message.payload.limit ?? readInitialCommitCount();
        this.currentLimit = requestedLimit;
        // On first load, apply saved filter if the webview didn't specify one.
        if (message.payload.focusBranch !== undefined) this.setFocus(message.payload.focusBranch);
        if (message.payload.author !== undefined) this.setAuthorFilter(message.payload.author);
        const keepFilters = message.payload.keepFilters === true && !this.isFirstGetLog;
        const effectiveFilter = keepFilters
          ? this.currentRemoteFilter
          : this.isFirstGetLog && message.payload.remoteFilter === undefined
            ? MainPanel.savedRemoteFilter
            : message.payload.remoteFilter;
        const effectiveBranchFilter = keepFilters
          ? this.currentBranchFilter
          : this.isFirstGetLog && message.payload.branches === undefined
            ? MainPanel.savedBranchFilter
            : message.payload.branches;
        this.isFirstGetLog = false;
        this.restoreGraphState();
        this.currentRemoteFilter = effectiveFilter;
        this.currentBranchFilter = effectiveBranchFilter;
        const { refresh: _refresh, author: _author, ...requested } = message.payload;
        const logPayload = { ...requested, remoteFilter: effectiveFilter, branches: effectiveBranchFilter, limit: requestedLimit, sortOrder, includeReflog: readShowReflogCommits() };
        const seq = ++this.logSequence;
        await forced;
        // A manual Refresh walks again even when the window size didn't change.
        if (forced) this.dropLogCursor();
        const [{ hasMore, commits }, logBranches] = await Promise.all([
          this.loadLogWindow(logPayload, () => seq === this.logSequence),
          this.repo.state.branches(),
        ]);
        if (seq !== this.logSequence) return;
        const prev = this.posted;
        const payload = this.buildLogPayload(commits, logBranches, hasMore, effectiveFilter, effectiveBranchFilter, requestedLimit);
        // Load more: the webview has `prev`, so only the rows below it (and
        // the line tails reaching them) go over.
        const delta = prev && message.payload.have === prev.version ? diffGraph(prev, payload, prev.version!, payload.version!) : null;
        this.post(delta ? { type: 'logAppend', payload: delta } : { type: 'logData', payload });
      },
      setSimplifyGraph: async (message) => {
        this.simplifyGraph = message.payload.enabled === true;
        this.postFilteredLog();
      },
      setMergeCollapsed: async (message) => {
        if (message.payload.collapsed) this.collapsedMerges.add(message.payload.hash);
        else this.collapsedMerges.delete(message.payload.hash);
        this.postFilteredLog();
      },
      setAllMergesCollapsed: async (message) => {
        this.collapsedMerges = message.payload.collapsed && this.rawLog
          ? expandableMerges(this.rawLog.commits)
          : new Set();
        this.postFilteredLog();
      },
      revealHidden: async (message) => {
        this.unhide(message.payload.hash);
        this.postFilteredLog();
      },
      revealCommitInGraph: async (message) => {
        // Reflog "Show in Graph" for a commit outside the loaded window
        // (older or dangling). Resolve the hash first so an unknown/stale
        // entry produces a clean error instead of a git failure, then walk
        // history from that commit alone and pin the resulting slice.
        const found = await this.gitService.searchByHash(message.payload.hash);
        if (!found) {
          this.post({ type: 'error', payload: { message: `Commit not found: ${message.payload.hash}` } });
          return;
        }
        // A stash isn't reachable from its own ancestry walk the way the graph
        // draws it, so pin from its base commit; insertStashRows then shows
        // the stash attached right above that base.
        const pinnedStash = (await this.repo.state.stashList()).find(s => s.hash === found.hash);
        const pinnedStart = pinnedStash?.parentHash ?? found.hash;
        const pinnedLimit = readInitialCommitCount();
        const pinnedCfg = vscode.workspace.getConfiguration('graphx');
        const pinnedOptions = {
          sortOrder: pinnedCfg.get<'author-date' | 'date' | 'topological'>('graphSortOrder', 'topological'),
        };
        // Share the log sequence guard: a normal getLog/refresh arriving
        // while this fetch is in flight supersedes the pinned response.
        const pinnedSeq = ++this.logSequence;
        const [pinnedCommits, pinnedBranches] = await Promise.all([
          this.gitService.logPinnedCommit(pinnedStart, pinnedLimit, pinnedOptions),
          this.repo.state.branches(),
        ]);
        if (pinnedSeq !== this.logSequence) return;
        // A pinned slice replaces the branch focus; the pin's Clear returns to
        // all branches (the sidebar: to its remembered scope).
        this.focusedBranch = this.baseFocus();
        this.authorFilter = undefined;
        const pinnedColorResolver = this.makeBranchColorResolver();
        const pinnedGraph = pinnedCommits.length > 0
          ? buildFullGraph(pinnedCommits, pinnedBranches, pinnedColorResolver, {
            bundleIdleLanes: readBundleParallelLines(),
            colorCount: this.graphColors().length,
          })
          : { paths: [], links: [], dots: [], commitLeftMargin: [] };
        this.postedRaw = pinnedCommits;
        this.post({
          type: 'logData',
          payload: {
            commits: pinnedCommits.map(c => this.toWire(c)),
            hasMore: false,
            // Keep the normal graph's window size, not the slice's: Clear
            // reloads with this limit, so history the user had loaded with
            // "Load more" comes back instead of resetting to the default.
            currentLimit: this.currentLimit || pinnedLimit,
            paths: pinnedGraph.paths,
            links: pinnedGraph.links,
            dots: pinnedGraph.dots,
            commitLeftMargin: pinnedGraph.commitLeftMargin,
            pinnedHash: found.hash,
            version: ++this.logVersion,
          },
        });
        this.posted = null;
      },
      getBranches: async () => {
        await this.repo.state.settled();
        this.post({ type: 'branchData', payload: await this.repo.state.snapshot() });
        // Follow the repository's own bisect state so a bisect started or
        // reset in a terminal shows/clears the banner like a UI-driven one.
        this.post({ type: 'bisectState', payload: { message: await this.gitService.bisectStatus().catch(() => null) } });
        // Queued modals/reveals wait for the editor graph, not the sidebar's.
        if (this.panel.kind === 'panel') {
          this.processPendingModal();
          this.processPendingReveal();
        } else {
          if (MainPanel.pendingSidebarReveal) {
            const hash = MainPanel.pendingSidebarReveal;
            MainPanel.pendingSidebarReveal = null;
            this.revealCommit(hash);
          }
          if (MainPanel.pendingSidebarModal) {
            const payload = MainPanel.pendingSidebarModal;
            MainPanel.pendingSidebarModal = null;
            this.postShowModal(payload);
          }
        }
      },
      getRepoList: async () => {
        await this.sendRepoList(true);
      },
      compareRefs: async (message) => {
        await MainPanel.onCompareRequested?.({ repoPath: this.repoPath, git: this.gitService, base: message.payload.base, compare: message.payload.compare });
      },
      laneColors: async (message) => {
        if (this.panel.kind === 'sidebar') MainPanel.onLaneColors?.(message.payload.colors);
      },
      openInEditorGraph: async (message) => {
        MainPanel.revealInGraph(this.extensionUri, this.repoPath, message.payload.hash);
      },
      openScmView: async (message) => {
        await vscode.commands.executeCommand('workbench.view.scm');
        // When opened alongside the amend modal, return focus to the webview
        // so the modal stays keyboard-interactive (Escape to close, typing in
        // the message). Without this, focus stays in the SCM view.
        if (message.payload?.returnFocus) {
          this.panel.reveal(false);
        }
      },
      toggleReflogCommits: async (message) => {
        // Search-bar toggle (#64). Persist it as a setting, in the most
        // specific scope that already defines it (otherwise a workspace value
        // would silently override a global write); the configuration
        // listener then re-posts the state and refreshes the graph.
        const reflogCfg = vscode.workspace.getConfiguration('graphx');
        const scope = reflogCfg.inspect<boolean>('showReflogCommits');
        const target = scope?.workspaceFolderValue !== undefined
          ? vscode.ConfigurationTarget.WorkspaceFolder
          : scope?.workspaceValue !== undefined
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global;
        await reflogCfg.update('showReflogCommits', message.payload.enabled === true, target);
      },
      worktreeAddModalRequest: async (message) => {
        await this.showAddWorktree(message.payload.startPoint);
      },
      getReflog: async (message) => {
        const seq = ++this.reflogSequence;
        const result = await this.gitService.getReflog(message.payload?.limit ?? 200, message.payload?.ref ?? 'HEAD');
        if (seq !== this.reflogSequence) return;
        this.post({ type: 'reflogData', payload: result });
      },
      getStats: async () => {
        const seq = ++this.statsSequence;
        const { byAuthor, byWeekdayHour } = await this.gitService.commitStats();
        if (seq !== this.statsSequence) return;
        this.post({
          type: 'statsData',
          payload: { byAuthor, byWeekdayHour },
        });
      },
      getAvatars: async (message) => {
        // The reply names the mode it was resolved in, so the webview can
        // drop a slow Gravatar fetch that lands after a switch to local/off.
        const emails = Array.isArray(message.payload?.emails) ? message.payload.emails.filter(e => typeof e === 'string') : [];
        const mode = readAvatarMode();
        await resolveAvatars(emails, mode, avatars => this.post({ type: 'avatarData', payload: { mode, avatars } }));
      },
      switchRepo: async (message) => {
        const newPath = message.payload.path;
        // Constrain to repos we discovered for the workspace. Without this
        // guard the webview could point the extension at any directory on
        // disk and every subsequent git command would run there.
        if (typeof newPath !== 'string' || newPath.length === 0) {
          throw new Error('Invalid path for switchRepo');
        }
        const allowed = this.cachedRepos.some(r => r.path === newPath);
        if (!allowed) {
          throw new Error(`Repo not in discovered list: ${newPath}`);
        }
        this.swapRepo(newPath);

        // Update repo list in webview with cached repos but new active path.
        // Send this BEFORE refreshAll so the dropdown updates instantly.
        this.post({
          type: 'repoList',
          payload: { repos: this.cachedRepos, active: this.repoPath },
        });

        await this.refreshAll();
      },
      setUiPref: async (message) => {
        const current = MainPanel.readUiPrefs();
        void MainPanel.globalState?.update('graphx.uiPrefs', { ...current, ...message.payload });
      },
    } satisfies Partial<HandlerTable>;
  }

  /** What the features (src/features/) see of this panel. */
  private makeContext(): FeatureContext {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return {
      get git() { return self.gitService; },
      get repoPath() { return self.repoPath; },
      get extensionUri() { return self.extensionUri; },
      get allConflictFiles() { return self.allConflictFiles; },
      set allConflictFiles(files: string[]) { self.allConflictFiles = files; },
      post: msg => self.post(msg),
      refreshAll: scope => self.refreshAll(scope),
      abbrev: ref => self.abbrev(ref),
      resolveRepoRelativePath: (rel, op) => self.resolveRepoRelativePath(rel, op),
      assertSafeArgPath: (p, op) => self.assertSafeArgPath(p, op),
      maybeWriteCommitGraph: () => self.maybeWriteCommitGraph(),
    };
  }

  private readonly features = (() => {
    const ctx = this.makeContext();
    return {
      branches: branchesFeature(ctx),
      rebase: rebaseFeature(ctx),
      commits: commitsFeature(ctx),
      sync: syncFeature(ctx),
      remotes: remotesFeature(ctx),
      tags: tagsFeature(ctx),
      stash: stashFeature(ctx),
      worktrees: worktreesFeature(ctx),
      diff: diffFeature(ctx),
      conflicts: conflictsFeature(ctx),
      bisect: bisectFeature(ctx),
      flow: flowFeature(ctx),
      lfs: lfsFeature(ctx),
      misc: miscFeature(ctx),
    } satisfies Record<string, Feature>;
  })();

  /** Every message type the graph webview sends, and what handles it (a missing one is a type error). */
  private readonly handlers: HandlerTable = {
    ...this.graphHandlers(),
    ...this.features.branches.handlers,
    ...this.features.rebase.handlers,
    ...this.features.commits.handlers,
    ...this.features.sync.handlers,
    ...this.features.remotes.handlers,
    ...this.features.tags.handlers,
    ...this.features.stash.handlers,
    ...this.features.worktrees.handlers,
    ...this.features.diff.handlers,
    ...this.features.conflicts.handlers,
    ...this.features.bisect.handlers,
    ...this.features.flow.handlers,
    ...this.features.lfs.handlers,
    ...this.features.misc.handlers,
  };

  private async handleMessage(message: WebviewMessage): Promise<void> {
    try {
      const handler = this.handlers[message.type] as ((m: WebviewMessage) => Promise<void> | void) | undefined;
      await handler?.(message);
    } catch (err: unknown) {
      const errorMessage = describeError(err);

      // Detect non-git-repo errors early to avoid unnecessary follow-up git calls
      if (err instanceof GitError && /not a git repository/.test(err.stderr)) {
        this.post({ type: 'notGitRepo' });
        return;
      }

      // Detect authentication errors and show a helpful message
      if (err instanceof GitError && isAuthFailure(err.stderr)) {
        let remoteUrl = '';
        try {
          remoteUrl = await this.gitService.getRemoteUrl('origin');
        } catch { /* ignore */ }

        const transport = transportFromRemoteUrl(remoteUrl);

        let msg: string;
        let hint: string;
        if (transport === 'ssh') {
          msg = t('SSH authentication failed. Check that your SSH key is configured correctly.');
          hint = 'ssh-add ~/.ssh/id_ed25519  (or your key path)';
        } else if (transport === 'https') {
          msg = t('HTTPS authentication failed. Your credentials may have expired.');
          hint = 'gh auth login  (or reconfigure your credential helper)';
        } else {
          msg = t('Authentication required. Please configure your Git credentials.');
          hint = '';
        }

        const detail = err.stderr.trim().split('\n')[0];
        this.post({ type: 'error', payload: { message: msg } });

        const action = await vscode.window.showErrorMessage(
          `${msg}${hint ? `\n→ ${hint}` : ''}`,
          { detail, modal: false },
          t('Open Terminal'),
          t('Show Error'),
        );
        if (action === t('Open Terminal')) {
          vscode.commands.executeCommand('workbench.action.terminal.new');
        } else if (action === t('Show Error')) {
          vscode.window.showErrorMessage(err.stderr.trim());
        }
        return;
      }

      // Check if this is a merge/rebase conflict
      const conflictFiles = await this.gitService.getConflictFiles();
      if (conflictFiles.length > 0) {
        this.allConflictFiles = conflictFiles;
        const opState = await this.gitService.getOperationState();
        this.post({
          type: 'conflictData',
          payload: { operation: (opState.type === 'squash' ? 'merge' : opState.type) ?? 'merge', files: conflictFiles.map(f => ({ path: f, resolved: false })) },
        });
        // If we entered the catch with an existing conflict (e.g. stageFile / refreshConflicts
        // failed while in a paused merge, or an abort failed), still surface the underlying
        // error — otherwise the failure is invisible because the conflict UI just re-renders
        // unchanged.
        if (message.type === 'stageFile' || message.type === 'refreshConflicts' || message.type === 'abortOperation') {
          this.post({
            type: 'error',
            payload: { message: errorMessage, source: message.type },
          });
        }
        // Focus the Source Control sidebar so the user can resolve conflicts
        vscode.commands.executeCommand('workbench.view.scm');
        await this.refreshAll();
      } else {
        this.post({
          type: 'error',
          payload: { message: errorMessage, source: message.type },
        });
      }
    }
  }

  private refreshing = false;
  private refreshQueued = false;
  // Scope of a refresh coalesced while another was in flight. 'full' wins over
  // 'status' so a branch/ref change never gets downgraded to a log-only update.
  private queuedScope: 'full' | 'status' = 'status';

  private restoreGraphState(): void {
    if (this.graphStateRestored) return;
    this.graphStateRestored = true;
    this.simplifyGraph = MainPanel.savedSimplifyGraph;
    this.collapsedMerges = new Set(MainPanel.savedCollapsedMerges);
  }

  /**
   * Build a normal (unpinned) logData payload: remember the raw log, then apply
   * the graph view filters. Reads the view state when called, i.e. after the
   * log's await, so a response that lands after a toggle still renders with
   * the toggle applied.
   */
  private buildLogPayload(
    commits: Commit[],
    branches: BranchInfo[],
    hasMore: boolean,
    remoteFilter: string[] | undefined,
    branchFilter: string[] | undefined,
    limit: number,
    viewOnly = false,
  ): CommitGraphData {
    this.rawLog = { commits, branches, hasMore, remoteFilter, branchFilter, focus: this.focusedBranch, author: this.authorFilter?.email, limit };
    if (this.authorFilter) return this.authorListPayload(commits, hasMore, remoteFilter, branchFilter, limit, viewOnly);
    // The sidebar graph doesn't fold: no fold arrows, and no fold carried over from the editor
    // graph that it would have no way to open again.
    const folds = this.panel.kind !== 'sidebar';
    const filtered = applyGraphFilters(commits, { collapsed: folds ? this.collapsedMerges : new Set(), simplify: this.simplifyGraph });
    let layout: FullGraphData;
    if (filtered.commits.length === 0) {
      layout = { paths: [], links: [], dots: [], commitLeftMargin: [] };
    } else if (filtered.commits === commits && this.fullGraphCache?.raw === commits) {
      layout = this.fullGraphCache.data;
    } else {
      layout = this.layoutRows(filtered.commits, branches, {
        foldState: folds ? filtered.foldState : undefined,
        foldKind: filtered.foldKind,
        bundleIdleLanes: readBundleParallelLines(),
      });
      if (filtered.commits === commits) this.fullGraphCache = { raw: commits, data: layout };
    }
    // The graph is laid out from the rewired parents, but the webview gets
    // every commit's real parents (squash, rebase base and details rely on
    // them); the rewired ones go separately for topology walks.
    let visibleCommits = filtered.commits;
    let graphParents: Record<string, string[]> | undefined;
    if (filtered.commits !== commits) {
      const rawByHash = new Map(commits.map(c => [c.hash, c] as const));
      visibleCommits = filtered.commits.map(c => {
        const real = rawByHash.get(c.hash)!;
        if (real !== c) (graphParents ??= {})[c.hash] = c.parents;
        return real;
      });
    }
    this.postedRaw = commits;
    const payload: CommitGraphData = {
      commits: visibleCommits.map(c => this.toWire(c)),
      hasMore,
      // The window size of the request that loaded this log, not a newer
      // in-flight Load more's (a toggle can re-post while one is running).
      currentLimit: limit,
      paths: layout.paths,
      links: layout.links,
      dots: layout.dots,
      commitLeftMargin: layout.commitLeftMargin,
      remoteFilter,
      branches: branchFilter,
      simplifyGraph: this.simplifyGraph,
    };
    if (this.focusedBranch) payload.focusBranch = this.focusedBranch;
    if (filtered.collapsedCount.size > 0) payload.collapsedCount = Object.fromEntries(filtered.collapsedCount);
    if (filtered.simplifiedCount.size > 0) payload.simplifiedCount = Object.fromEntries(filtered.simplifiedCount);
    if (filtered.hiddenBy.size > 0) payload.hiddenHashes = [...filtered.hiddenBy.keys()];
    if (graphParents) payload.graphParents = graphParents;
    if (viewOnly) payload.viewOnly = true;
    payload.version = ++this.logVersion;
    this.posted = payload;
    return payload;
  }

  /**
   * An author filter's payload: the commits as a flat list. Their parents are
   * mostly not in it, so there is nothing to lay out, and folds and Simplify
   * (which rewire parents) don't apply.
   */
  private authorListPayload(
    commits: Commit[],
    hasMore: boolean,
    remoteFilter: string[] | undefined,
    branchFilter: string[] | undefined,
    limit: number,
    viewOnly: boolean,
  ): CommitGraphData {
    this.postedRaw = commits;
    const payload: CommitGraphData = {
      commits: commits.map(c => this.toWire(c)),
      hasMore,
      currentLimit: limit,
      paths: [],
      links: [],
      dots: [],
      commitLeftMargin: [],
      remoteFilter,
      branches: branchFilter,
      simplifyGraph: this.simplifyGraph,
      authorFilter: this.authorFilter,
    };
    if (this.focusedBranch) payload.focusBranch = this.focusedBranch;
    if (viewOnly) payload.viewOnly = true;
    payload.version = ++this.logVersion;
    this.posted = payload;
    return payload;
  }

  /**
   * The layout of `rows`: continued from the last one when `rows` starts
   * with the rows laid out then (Load more), so only the new rows go through
   * the lane assignment; laid out from the top otherwise.
   */
  private layoutRows(rows: Commit[], branches: BranchInfo[], options: BuildGraphOptions): FullGraphData {
    const colorKey = JSON.stringify(vscode.workspace.getConfiguration('graphx').get('branchColors') ?? null);
    const colorCount = this.graphColors().length;
    const kept = this.graphLayout;
    let layout: GraphLayout;
    if (kept && kept.colorKey === colorKey && kept.colorCount === colorCount && rows.length >= kept.layout.rows && startsWith(rows, kept.rows)) {
      layout = kept.layout;
      layout.push(rows.slice(layout.rows));
    } else {
      layout = new GraphLayout(this.makeBranchColorResolver(), colorCount);
      layout.push(rows);
    }
    this.graphLayout = { layout, rows, colorKey, colorCount };
    return layout.result(rows, branches, options);
  }

  /**
   * `git log` for the graph: only the focused branch while one is focused.
   * When that log fails (the branch was deleted or renamed) the focus ends
   * and the normal log runs, so the graph never gets stuck on an error.
   */
  private async focusedLog(options: LogOptions & { limit: number }): Promise<LogPage> {
    if (this.authorFilter) options = { ...options, authors: [this.authorFilter.email] };
    const focus = this.focusedBranch;
    if (!focus) return this.gitService.logPage(options);
    try {
      return await this.gitService.logPage({ ...options, branches: await this.focusRefs(focus) });
    } catch (err) {
      if (this.focusedBranch !== focus) throw err;
      // A deleted branch falls back to the remembered scope, and that (or
      // an unborn HEAD) to every branch.
      const base = this.baseFocus();
      this.focusedBranch = base !== focus ? base : undefined;
      return this.focusedLog(options);
    }
  }

  /**
   * The start points of a focus: CURRENT_BRANCH_FOCUS is HEAD and its
   * upstream. In the sidebar a local branch also brings its upstream, so the
   * commits waiting to be fast-forwarded show (the scope bar's ↓ chip).
   */
  private async focusRefs(focus: string): Promise<string[]> {
    const isCurrent = focus === CURRENT_BRANCH_FOCUS;
    const local = !isCurrent && this.panel.kind === 'sidebar' && focus.startsWith('refs/heads/') ? focus.slice('refs/heads/'.length) : undefined;
    if (!isCurrent && !local) return [focus];
    const start = isCurrent ? 'HEAD' : focus;
    const branches = await this.repo.state.branches();
    const branch = branches.find(b => !b.remote && (isCurrent ? b.current : b.name === local));
    const upstream = branch?.upstream;
    if (!upstream || branch.upstreamGone) return [start];
    // Remote branches are listed as `origin/x` (name) or `x` with remote `origin`.
    const remote = branches.some(b => b.remote && (b.name === upstream || `${b.remote}/${b.name}` === upstream));
    if (remote) return [start, `refs/remotes/${upstream}`];
    return branches.some(b => !b.remote && b.name === upstream) ? [start, `refs/heads/${upstream}`] : [start];
  }

  /**
   * The focus a walk falls back to: the sidebar's remembered scope (its
   * checked-out branch unless All branches was picked), every branch in the
   * editor graph.
   */
  private baseFocus(): string | undefined {
    if (this.panel.kind !== 'sidebar') return undefined;
    return MainPanel.globalState?.get<string>(SIDEBAR_SCOPE_KEY) === 'all' ? undefined : CURRENT_BRANCH_FOCUS;
  }

  /** A focus the webview asked for; the sidebar remembers This branch / All branches. */
  private setFocus(focus: string | null): void {
    this.focusedBranch = focus ?? undefined;
    if (this.panel.kind === 'sidebar' && (focus === null || focus === CURRENT_BRANCH_FOCUS)) {
      void MainPanel.globalState?.update(SIDEBAR_SCOPE_KEY, focus === null ? 'all' : 'current');
    }
  }

  /** An author filter the webview asked for (null ends it); a malformed one is ignored. */
  private setAuthorFilter(author: AuthorFilter | null): void {
    if (author === null) { this.authorFilter = undefined; return; }
    if (typeof author?.email !== 'string') return;
    this.authorFilter = { name: typeof author.name === 'string' ? author.name : '', email: author.email };
  }

  /** What makes two walks the same walk (Load more may continue one). */
  private logKey(options: LogOptions): string {
    return JSON.stringify([
      options.remoteFilter ?? [], options.branches ?? [], options.branch ?? null,
      this.focusedBranch ?? null, this.authorFilter?.email ?? null, options.sortOrder ?? null, !!options.includeReflog,
    ]);
  }

  private dropLogCursor(): void {
    this.logCursor?.cursor.close();
    this.logCursor = null;
  }

  /** Keeps a new walk's cursor for Load more, if its page is the one shown. */
  private keepLogCursor(page: LogPage, options: LogOptions, current: boolean): void {
    if (!current) { page.cursor?.close(); return; }
    // The previous walk is never continued once a new one is shown.
    this.dropLogCursor();
    if (page.cursor) this.logCursor = { cursor: page.cursor, key: this.logKey(options) };
  }

  /**
   * A new walk from the top (focusedLog), with the stash list, working-tree
   * counts and tag start points from RepoState (usually cached, or from VS
   * Code's git extension) so the log doesn't run `git stash list` and `git
   * status` itself.
   */
  private async logWithRepoState(options: LogOptions & { limit: number }): Promise<LogPage> {
    const [stashes, workingChanges, tagRefs] = await Promise.all([
      this.repo.state.stashList(),
      // On failure the log runs status itself (and warns, as before).
      this.repo.state.workingCounts().catch(() => undefined),
      this.repo.state.tagRefsForLog().catch(() => undefined),
    ]);
    return this.focusedLog({ ...options, stashes, workingChanges, tagRefs });
  }

  /**
   * The window of `options.limit` commits: when it only extends the loaded
   * window of the same walk (Load more), the next commits are read from the
   * paused walk, so the cost is the new page's; anything else walks again.
   */
  private async loadLogWindow(options: LogOptions & { limit: number }, isCurrent: () => boolean): Promise<{ commits: Commit[]; hasMore: boolean }> {
    const raw = this.rawLog;
    const lc = this.logCursor;
    if (
      lc && raw && raw.hasMore && lc.cursor.alive && lc.key === this.logKey(options)
      && options.limit > raw.limit && lc.cursor.taken === raw.limit
    ) {
      try {
        const page = await lc.cursor.take(options.limit - raw.limit);
        return { commits: [...raw.commits, ...page.commits], hasMore: page.hasMore };
      } catch {
        // Closed meanwhile (idle) or git failed: walk again below.
        if (this.logCursor === lc) this.logCursor = null;
      }
    }
    const page = await this.logWithRepoState(options);
    this.keepLogCursor(page, options, isCurrent());
    return page;
  }

  /** Re-render the last log with the current view state (no git call). */
  private postFilteredLog(): void {
    const raw = this.rawLog;
    if (!raw) return;
    this.post({
      type: 'logData',
      payload: this.buildLogPayload(raw.commits, raw.branches, raw.hasMore, raw.remoteFilter, raw.branchFilter, raw.limit, true),
    });
  }

  /** Expand folds (outermost first) and/or turn Simplify off until `hash` shows. */
  private unhide(hash: string): void {
    const raw = this.rawLog;
    if (!raw) return;
    for (let guard = this.collapsedMerges.size + 1; guard >= 0; guard--) {
      const by = applyGraphFilters(raw.commits, { collapsed: this.collapsedMerges, simplify: this.simplifyGraph }).hiddenBy.get(hash);
      if (by === undefined) return;
      if (by === SIMPLIFIED) this.simplifyGraph = false;
      else this.collapsedMerges.delete(by);
    }
  }

  /**
   * @param scope 'full' (default) reloads the graph plus all ref data
   *   (branches/tags/remotes/stashes/worktrees) and the sidebar. 'status' is a
   *   working-tree/index edit: refs are unchanged, so it reloads only the log
   *   (for the uncommitted summary row) — skipping four git spawns and the
   *   sidebar refresh — and sends a logData message that leaves branchData as-is.
   */
  private async refreshAll(scope: 'full' | 'status' = 'full', opts: { fromRepoChange?: boolean } = {}): Promise<void> {
    // A hidden sidebar graph is retained but nobody sees it: catch up on show.
    if (this.panel.kind === 'sidebar' && !this.panel.visible) {
      this.staleWhileHidden = true;
      return;
    }
    void this.checkAvatarFolder();
    if (this.refreshing) {
      this.refreshQueued = true;
      if (scope === 'full') this.queuedScope = 'full';
      return;
    }
    this.refreshing = true;
    this.refreshQueued = false;
    const repoGeneration = this.repoGeneration;
    try {
      // After our own operation: re-read what may have changed and tell the
      // other views (they get it with origin = this panel). A refresh run for
      // a RepoState change already has fresh data. The watcher's echo of the
      // operation then finds nothing new: one for-each-ref, no redraw.
      // The log doesn't wait for it (see the full scope below).
      const refreshed = opts.fromRepoChange ? Promise.resolve()
        : this.repo.state.refresh(scope === 'status' ? ['workingTree'] : ALL_DOMAINS, { origin: this }).then(() => {});
      const refreshCfg = vscode.workspace.getConfiguration('graphx');
      const sortOrder = refreshCfg.get<'author-date' | 'date' | 'topological'>('graphSortOrder', 'topological');
      const refreshLimit = this.currentLimit || readInitialCommitCount();
      // Until the webview's first getLog establishes this session's filter,
      // mirror the saved filter that getLog will apply (same logic as the
      // getLog handler). Otherwise an early refresh — triggered by the file
      // watcher, a repo auto-switch, or a config change before that first
      // getLog — renders the full *unfiltered* graph (all branches/remotes),
      // which the filtered getLog then corrects: a visible flash of a tangled,
      // repo-unrelated "demo"-looking graph.
      const remoteFilter = this.isFirstGetLog ? MainPanel.savedRemoteFilter : this.currentRemoteFilter;
      const branchFilter = this.isFirstGetLog ? MainPanel.savedBranchFilter : this.currentBranchFilter;
      const logArgs = { limit: refreshLimit, sortOrder, remoteFilter, branches: branchFilter, includeReflog: readShowReflogCommits() };
      // Refs may have moved: Load more after this continues the new walk.
      const keep = (page: LogPage) => this.keepLogCursor(page, logArgs, repoGeneration === this.repoGeneration);

      const buildLogData = ({ hasMore, commits: allCommits }: LogPage, branches: BranchInfo[]) => {
        // Until the first getLog, mirror the graph view state it will restore.
        if (this.isFirstGetLog) this.restoreGraphState();
        return this.buildLogPayload(allCommits, branches, hasMore, remoteFilter, branchFilter, this.currentLimit);
      };

      const raw = this.rawLog;
      const sameFilter = (a: string[] | undefined, b: string[] | undefined) =>
        JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
      if (scope === 'status') {
        await refreshed;
        if (repoGeneration !== this.repoGeneration) return;
      }
      if (
        scope === 'status' && raw && !this.isFirstGetLog
        && raw.limit === this.currentLimit
        && sameFilter(raw.remoteFilter, remoteFilter) && sameFilter(raw.branchFilter, branchFilter)
        && raw.focus === this.focusedBranch
        && raw.author === this.authorFilter?.email
      ) {
        // An author's list has no Working Changes row: nothing to update.
        if (this.authorFilter) return;
        // A working-tree/index edit can't move any commit or ref: only the
        // "Working Changes" row can change its counts. Swap that row into the
        // last loaded log instead of re-running a `git log` over the whole
        // loaded window on every save.
        const row = await this.repo.state.workingCounts().then(uncommittedRowFromCounts, (err: unknown) => {
          this.post({ type: 'error', payload: { message: `Graphx: failed to check uncommitted status: ${err instanceof Error ? err.message : err}` } });
          return null;
        });
        if (repoGeneration !== this.repoGeneration || this.rawLog !== raw) return;
        const old = raw.commits[0];
        if (row && old?.hash === 'UNCOMMITTED') {
          // The row stays, only its counts change: no layout, no log payload.
          if (old.subject === row.subject && old.body === row.body) return;
          // In place, so the array (and the layout cached for it) stays valid,
          // and the posted payload matches what the webview now shows.
          raw.commits[0] = row;
          if (this.posted?.commits[0]?.hash === 'UNCOMMITTED' && this.posted.commits !== raw.commits) this.posted.commits[0] = row;
          this.post({ type: 'workingChanges', payload: { row } });
          return;
        }
        const real = old?.hash === 'UNCOMMITTED' ? raw.commits.slice(1) : raw.commits;
        const commits = row && real.length > 0 ? [row, ...real] : real;
        this.post({
          type: 'logData',
          payload: this.buildLogPayload(commits, raw.branches, raw.hasMore, raw.remoteFilter, raw.branchFilter, raw.limit),
        });
      } else if (scope === 'status') {
        // branches is still needed to colour the graph, but the rest of the ref
        // data and the sidebar can't have changed from a working-tree edit.
        const [page, branches] = await Promise.all([
          this.logWithRepoState(logArgs),
          this.repo.state.branches(),
        ]);
        keep(page);
        if (repoGeneration !== this.repoGeneration) return;
        this.post({ type: 'logData', payload: buildLogData(page, branches) });
      } else {
        // The walk starts alongside the refresh rather than after it: it
        // takes the stash list checked against its files, and the counts the
        // refresh is reading. Refs are read once the refresh has them.
        const [page, branchData, bisect] = await Promise.all([
          Promise.all([
            this.repo.state.freshStashList(),
            this.repo.state.tagRefsForLog().catch(() => undefined),
          ]).then(([stashes, tagRefs]) => this.focusedLog({
            ...logArgs,
            stashes,
            tagRefs,
            workingChanges: refreshed.then(() => this.repo.state.workingCounts()).catch(() => undefined),
          })),
          refreshed.then(() => this.repo.state.snapshot()),
          this.gitService.bisectStatus().catch(() => null),
        ]);
        keep(page);
        if (repoGeneration !== this.repoGeneration) return;
        // Send as single combined message to ensure atomic update
        this.post({
          type: 'fullRefresh',
          payload: {
            logData: buildLogData(page, branchData.branches),
            branchData,
          },
        });
        // A bisect started, advanced or reset in a terminal moves HEAD, which
        // lands here: keep the banner in step with the repository.
        this.post({ type: 'bisectState', payload: { message: bisect } });
      }
    } catch (err) {
      console.warn('Graphx: refresh failed:', err instanceof Error ? err.message : err);
      if (repoGeneration === this.repoGeneration && err instanceof GitError && /not a git repository/.test(err.stderr)) {
        try { this.post({ type: 'notGitRepo' }); } catch { /* panel disposed */ }
      }
    } finally {
      this.refreshing = false;
      if (this.refreshQueued) {
        this.refreshQueued = false;
        const next = this.queuedScope;
        this.queuedScope = 'status';
        this.refreshAll(next);
      }
    }
  }

  /**
   * Write or refresh the commit-graph file in the background (see
   * GitService.ensureCommitGraph): on open, on repo switch, and after a fetch
   * or pull brought in new commits. Fire-and-forget; it never surfaces an error.
   */
  private maybeWriteCommitGraph(): void {
    if (!readAutoWriteCommitGraph()) return;
    void this.gitService.ensureCommitGraph().catch(() => {});
  }

  private repoListPending: Promise<void> | null = null;
  private repoListForceQueued = false;

  public sendRepoList(forceDiscovery = false): Promise<void> {
    // Deduplicate concurrent calls
    if (this.repoListPending) {
      if (!forceDiscovery) {
        return this.repoListPending;
      }
      this.repoListForceQueued = true;
      return this.repoListPending.then(() => {
        if (!this.repoListForceQueued) return;
        this.repoListForceQueued = false;
        return this.sendRepoList(true);
      });
    }

    this.repoListPending = this.doSendRepoList(forceDiscovery).finally(() => { this.repoListPending = null; });
    return this.repoListPending;
  }

  private async doSendRepoList(forceDiscovery = false): Promise<void> {
    try {
      if (forceDiscovery) {
        RepoDiscoveryService.clearCache();
      }
      const workspacePaths = new Set<string>();
      for (const f of vscode.workspace.workspaceFolders ?? []) {
        workspacePaths.add(f.uri.fsPath);
      }
      for (const repoPath of await this.getVsCodeGitRepoPaths()) {
        workspacePaths.add(repoPath);
      }
      workspacePaths.add(this.repoPath);
      const discovered = await RepoDiscoveryService.discoverRepos([...workspacePaths]);
      // Canonicalize every path to VS Code's fsPath so the repo list and the
      // active path share one format. `git rev-parse --show-toplevel` returns
      // forward slashes (and a lowercase drive on Windows) while VS Code paths
      // use backslashes; without this the membership check below — and the
      // webview's dropdown lookup — fail to match and fall back to repos[0].
      // See issue #30.
      const repos = discovered.map(r => ({ ...r, path: vscode.Uri.file(r.path).fsPath }));
      this.cachedRepos = repos;

      let active = vscode.Uri.file(this.repoPath).fsPath;
      this.repoPath = active;
      if (repos.length > 0 && !repos.some(r => samePath(r.path, active))) {
        // Current path is not a repo, switch to the first discovered one
        active = repos[0].path;
        this.swapRepo(active);

        // Full refresh of the graph
        this.refreshAll();
      }

      this.post({
        type: 'repoList',
        payload: { repos, active },
      });
    } catch {
      // ignore
    }
  }

  /** Shares this repository's RepoState, kept fresh while the panel lives. */
  private attachRepo(repoPath: string): RepoHandle {
    const handle = registry.acquire(repoPath);
    const fresh = handle.state.keepFresh();
    const sub = handle.state.onDidChange(change => { void this.onRepoChanged(change); });
    this.repoSubscription = { dispose: () => { sub.dispose(); fresh.dispose(); } };
    return handle;
  }

  /**
   * The sidebar view's header: "Graphx" and "✓ <checked-out branch>" after it
   * ("✓ <short hash> (detached)" when HEAD is detached, nothing on an unborn
   * branch); the ✓ is the mark the graph and the ScopeBar put on it.
   * Read from RepoState's cached refs, so it costs no git process.
   */
  private async updateHeader(): Promise<void> {
    if (this.panel.kind !== 'sidebar') return;
    const seq = ++this.headerSequence;
    const state = this.repo.state;
    let label: string | undefined;
    try {
      const [branches, head] = await Promise.all([state.branches(), state.head()]);
      label = head.detached
        ? (head.hash ? t('graphHeaderDetached', head.hash.slice(0, 7)) : undefined)
        : (name => (name ? t('graphHeaderBranch', name) : undefined))(branches.find(b => b.current && !b.remote)?.name);
    } catch {
      label = undefined;
    }
    if (seq !== this.headerSequence || this.disposed) return;
    this.panel.setHeader(t('graphViewTitle'), label);
  }

  private detachRepo(): void {
    this.repoSubscription?.dispose();
    this.repoSubscription = undefined;
    this.repo.dispose();
  }

  /**
   * Something in the repository changed: from the watcher (a terminal, VS
   * Code's SCM, another tool), or from an operation run here or in the other
   * graph host (`origin`). Only what really changed arrives here.
   */
  private async onRepoChanged(change: RepoChange): Promise<void> {
    const d = change.domains;
    const refsLevel = d.has('refs') || d.has('stash') || d.has('worktrees') || d.has('remotes');
    const what = refsLevel ? 'refs' : d.has('operation') ? 'operation' : 'status';
    if (d.has('refs')) void this.updateHeader();
    this.post({
      type: 'repoChanged',
      payload: { what },
    });

    // Our own refreshAll is already showing this change.
    if (change.origin !== this && (refsLevel || d.has('workingTree'))) {
      // A pure working-tree/index edit ('status') only affects the log's
      // uncommitted row, so do a log-only partial refresh.
      await this.refreshAll(refsLevel ? 'full' : 'status', { fromRepoChange: change.verified });
    }
    // Commit-link rules derive from the remote URL.
    if (d.has('remotes')) void this.postCommitLinkRules();

    // Skip the conflict + operation state probe (2 git subprocess spawns)
    // when we already know no operation is in progress: nothing in memory
    // says we have unresolved conflicts, and none of the on-disk markers
    // (MERGE_HEAD / REBASE_HEAD / CHERRY_PICK_HEAD / REVERT_HEAD) exist.
    // For pure working-tree edits the watcher fires often; this avoids
    // spawning two git processes for every keystroke.
    if (this.allConflictFiles.length === 0) {
      // For linked worktrees, `.git` is a *file* and these markers live in
      // the worktree's resolved gitdir. Using `<repo>/.git/MERGE_HEAD`
      // unconditionally would suppress the conflict UI inside a worktree
      // even when a real merge / rebase is in progress.
      const gitDir = resolveGitDirs(this.repoPath).gitDir;
      const markers = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
      const anyMarker = (await Promise.all(markers.map(m =>
        access(path.join(gitDir, m)).then(() => true).catch(() => false),
      ))).some(Boolean);
      if (!anyMarker) return;
    }

    // Detect conflict state (from external terminal operations or index changes)
    const conflictFiles = await this.gitService.getConflictFiles();
    const opState = await this.gitService.getOperationState();

    if (conflictFiles.length > 0 && opState.type) {
      // New or updated conflict (merge/rebase started externally or in-progress)
      if (this.allConflictFiles.length === 0) {
        this.allConflictFiles = conflictFiles;
      }
      const conflictSet = new Set(conflictFiles);
      this.post({
        type: 'conflictData',
        payload: {
          operation: opState.type,
          files: this.allConflictFiles.map(f => ({ path: f, resolved: !conflictSet.has(f) })),
        },
      });
    } else if (conflictFiles.length === 0 && opState.type === 'rebase') {
      // Same worktree concern as the marker check above — rebase-merge state
      // lives in the per-worktree gitdir.
      const gitDir = resolveGitDirs(this.repoPath).gitDir;
      const stoppedShaPath = path.join(gitDir, 'rebase-merge', 'stopped-sha');
      const editPaused = await access(stoppedShaPath).then(() => true).catch(() => false);
      if (editPaused) {
        this.post({
          type: 'operationPaused',
          payload: { operation: 'rebase' },
        });
      }
    } else if (this.allConflictFiles.length > 0 && !opState.type) {
      // Operation was completed or aborted externally - notify webview to dismiss conflict UI
      this.allConflictFiles = [];
      this.post({
        type: 'operationComplete',
        payload: { operation: 'merge', success: true },
      });
    }
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    // The sidebar gets its own slim bundle: graph only, no Shiki diff viewer.
    return webviewHtml(webview, this.extensionUri, this.panel.kind === 'sidebar' ? 'sidebar' : 'main');
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rpc.dispose();
    this.dropLogCursor();
    this.gitService.dispose();
    this.detachRepo();
    if (this.panel.kind === 'sidebar') {
      if (MainPanel.sidebarView === this) MainPanel.sidebarView = undefined;
      while (this.disposables.length) this.disposables.pop()?.dispose();
      return;
    }
    MainPanel.savedRemoteFilter = this.currentRemoteFilter;
    MainPanel.savedBranchFilter = this.currentBranchFilter;
    MainPanel.savedSimplifyGraph = this.simplifyGraph;
    MainPanel.savedCollapsedMerges = [...this.collapsedMerges];
    // Drop any modal request that was queued for this panel but never delivered
    // (panel closed before the webview was ready). A fresh panel opened later
    // for an unrelated reason should not surface a stale modal.
    MainPanel.pendingModal = null;
    MainPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
