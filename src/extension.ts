import * as vscode from 'vscode';
import * as path from 'path';
import { existsSync } from 'fs';
import { setGitBinaryPath, isGitAvailable } from './git/git-binary';
import { MainPanel } from './panels/MainPanel';
import { GitService } from './git/git-service';
import { registry, connectGitExtension, type RepoHandle } from './repo/repo-registry';
import { ALL_DOMAINS, type RepoDomain } from './repo/domains';
import { BranchesWebview } from './views/branches-webview';
import { RemotesViewProvider } from './views/remotes-view';
import { TagsViewProvider } from './views/tags-view';
import { StashesViewProvider } from './views/stashes-view';
import { WorktreesViewProvider } from './views/worktrees-view';
import { StatusBarManager } from './views/status-bar';
import { RepoDiscoveryService } from './services/repo-discovery';
import { samePath } from './utils/path';
import { resolveDefaultWorktreePath } from './utils/worktree-path';
import { readTimeoutMs, readAutoWriteCommitGraph } from './utils/config';
import { openRemoteInBrowser } from './utils/open-remote';
import { splitUpstreamRef } from './git/git-parser';
import { initL10n, t } from './utils/l10n';
import { registerBranchCompare } from './views/branch-compare';
import { changeNavigator } from './services/change-navigator';
import { fastForwardBranch } from './features/fast-forward-branch';
import { isInsidePath } from './utils/path';
import type { ShowModalPayload } from '@shared/protocol/messages';

/** Fallback for `context.extension.id` (publisher.name in package.json). */
const EXTENSION_ID = 'mindomo.graphx';

/** `origin/feat/x` → remote `origin`, branch `feat/x`. Uses the remote the
 *  branch list resolved (remote names may contain '/'), else the first segment. */
function remoteBranchParts(branch: { name: string; remote?: string }): { remote: string; branch: string } {
  return splitUpstreamRef(branch.name, branch.remote ? [branch.remote] : []);
}

/**
 * Resolve the `git.path` setting to an existing executable. The setting may be
 * a single path or an array of candidates (VS Code uses the first that exists).
 * Returns undefined when nothing is configured or none of the candidates exist.
 */
export function resolveConfiguredGitPath(): string | undefined {
  const cfg = vscode.workspace.getConfiguration('git').get<string | string[] | null>('path');
  const candidates = Array.isArray(cfg) ? cfg : cfg ? [cfg] : [];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return undefined;
}

const GIT_DOWNLOAD_URL = 'https://git-scm.com/downloads';

/**
 * Tells the user git could not be run, with buttons to download it or to set
 * `git.path` (for installs that are not on PATH).
 */
export async function showGitNotFound(): Promise<void> {
  const download = t('downloadGit');
  const settings = t('openGitPathSetting');
  const choice = await vscode.window.showWarningMessage(t('gitNotFound'), download, settings);
  if (choice === download) {
    void vscode.env.openExternal(vscode.Uri.parse(GIT_DOWNLOAD_URL));
  } else if (choice === settings) {
    void vscode.commands.executeCommand('workbench.action.openSettings', 'git.path');
  }
}

/** Whether `dir` or one of its ancestors holds a `.git` entry (dir or file). */
export function isInsideGitCheckout(dir: string): boolean {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

export function activate(context: vscode.ExtensionContext) {
  initL10n(context.extensionPath);
  // Status bar is always visible regardless of workspace state
  const statusBar = new StatusBarManager();
  context.subscriptions.push(statusBar);

  // Persistent avatar cache lives under globalStorage so every window reuses
  // the same avatars instead of re-fetching from gravatar.com (issue #38).
  MainPanel.setAvatarCacheDir(vscode.Uri.joinPath(context.globalStorageUri, 'avatars').fsPath);
  MainPanel.setGlobalState(context.globalState);

  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    context.subscriptions.push(
      vscode.commands.registerCommand('graphx.open', () => {
        vscode.window.showWarningMessage('Graphx: No workspace folder open.');
      }),
    );
    // A graph tab restored from a previous session has nothing to show.
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(MainPanel.panelViewType, {
        async deserializeWebviewPanel(panel: vscode.WebviewPanel) { panel.dispose(); },
      }),
    );
    // VS Code does not re-run activate() when the user opens a folder later
    // (e.g. starts from an empty window and uses File → Open Folder). The
    // extension would silently stay in no-workspace mode forever. When a
    // folder appears, prompt to reload so a fresh activate runs against the
    // new workspace.
    context.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(async (e) => {
        if (e.added.length === 0) return;
        const reload = await vscode.window.showInformationMessage(
          t('Graphx: Reload window to activate the extension for the newly opened folder?'),
          t('Reload'),
        );
        if (reload) {
          vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
      }),
    );
    return;
  }

  let activeRepoPath = workspaceFolder.uri.fsPath;

  // Resolve the git executable so the extension works when git is not on PATH
  // (e.g. portable/MSYS2 installs configured via `git.path`). The configured
  // path takes precedence; otherwise we fall back to the path the built-in git
  // extension resolved (set below once its API is available), then to PATH. #18
  let apiGitPath: string | undefined;
  const applyGitPath = () => setGitBinaryPath(resolveConfiguredGitPath() ?? apiGitPath);
  applyGitPath();

  let activeGitService = new GitService(activeRepoPath);
  activeGitService.setDefaultTimeout(readTimeoutMs());

  // Inject VS Code's built-in git extension askpass env so authentication prompts work
  const builtinGit = vscode.extensions.getExtension('vscode.git');
  let gitPathResolved: Promise<unknown> = Promise.resolve();
  if (builtinGit) {
    const waitForGit = builtinGit.isActive ? Promise.resolve(builtinGit.exports) : Promise.resolve(builtinGit.activate());
    gitPathResolved = waitForGit.then((ext: { getAPI(version: number): { git: { env?: Record<string, string>; path?: string } } }) => {
      try {
        const git = ext.getAPI(1)?.git;
        if (git?.env) {
          activeGitService.setExtraEnv(git.env);
          MainPanel.setExtraEnv(git.env);
          registry.setExtraEnv(git.env);
        }
        // The built-in extension's resolved path already honors `git.path`; adopt
        // it as the fallback for when the user hasn't set a valid `git.path`.
        if (typeof git?.path === 'string' && git.path) {
          apiGitPath = git.path;
          applyGitPath();
        }
      } catch { /* built-in git extension API unavailable */ }
    }).catch(() => {});
  }
  // Working-tree counts for RepoState come from the git extension's own status.
  void connectGitExtension();

  // Every feature runs the git CLI, so say so up front when it can't be found
  // (once the built-in extension had its chance to supply a path). Only in a
  // git checkout: the extension activates in every workspace, and a folder that
  // isn't a repo doesn't need git. Opening the graph always checks (see open).
  if (isInsideGitCheckout(activeRepoPath)) {
    void gitPathResolved.then(async () => {
      if (!(await isGitAvailable())) void showGitNotFound();
    });
  }

  // Re-resolve when the user changes `git.path` at runtime.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('git.path')) applyGitPath();
      if (e.affectsConfiguration('graphx.timeout')) activeGitService.setDefaultTimeout(readTimeoutMs());
    }),
  );

  // --- Tree View Providers ---
  // The sidebar views read the active repository's shared RepoState (one
  // .git watcher, cached reads), the same one the graph hosts use.
  let sidebarRepo: RepoHandle = registry.acquire(activeRepoPath);
  const branchesProvider = new BranchesWebview(context.extensionUri, sidebarRepo.state);
  const remotesProvider = new RemotesViewProvider(sidebarRepo.state);
  const tagsProvider = new TagsViewProvider(sidebarRepo.state);
  const stashesProvider = new StashesViewProvider(sidebarRepo.state);
  const worktreesProvider = new WorktreesViewProvider(sidebarRepo.state);

  // The Branches view is a webview (branch tree + Compare Branches' file list).
  const branchesView = vscode.window.registerWebviewViewProvider('graphx.branches', branchesProvider, {
    webviewOptions: { retainContextWhenHidden: true },
  });
  // Its rows take the branches' lane colours from the sidebar graph.
  MainPanel.onLaneColors = colors => branchesProvider.setLaneColors(colors);
  context.subscriptions.push({ dispose: () => { MainPanel.onLaneColors = null; } });
  const remotesView = vscode.window.createTreeView('graphx.remotes', { treeDataProvider: remotesProvider });
  const tagsView = vscode.window.createTreeView('graphx.tags', { treeDataProvider: tagsProvider });
  const stashesView = vscode.window.createTreeView('graphx.stashes', { treeDataProvider: stashesProvider });
  const worktreesView = vscode.window.createTreeView('graphx.worktrees', { treeDataProvider: worktreesProvider });

  const initialRepoName = path.basename(activeRepoPath);
  branchesProvider.setDescription(initialRepoName);
  remotesView.description = initialRepoName;
  tagsView.description = initialRepoName;
  stashesView.description = initialRepoName;
  worktreesView.description = initialRepoName;

  context.subscriptions.push(
    branchesProvider,
    remotesProvider,
    tagsProvider,
    stashesProvider,
    worktreesProvider,
    branchesView,
    remotesView,
    tagsView,
    stashesView,
    worktreesView,
  );

  // Prefetch all tree view data in parallel so first expand is instant
  Promise.all([
    branchesProvider.prefetch(),
    remotesProvider.prefetch(),
    tagsProvider.prefetch(),
    stashesProvider.prefetch(),
    worktreesProvider.prefetch(),
  ]).catch((err) => { console.warn('Graphx: sidebar prefetch failed:', err instanceof Error ? err.message : err); });

  // RepoState tells the sidebar what changed (watcher, or an operation run by
  // a graph host); each view re-reads only for its own domains. Saves reach
  // it through the git extension's status (or RepoState's own watcher).
  let sidebarRepoSub: vscode.Disposable | undefined;
  context.subscriptions.push({ dispose: () => { sidebarRepoSub?.dispose(); sidebarRepo.dispose(); } });

  // --- Auto-detect Git Repo if root isn't one ---
  // Search every workspace folder, not just the first: in a multi-root
  // workspace whose first folder isn't a repo, the sidebar would stay empty.
  const folderPaths = (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath);
  const repoDiscovered = RepoDiscoveryService.discoverRepos(folderPaths).then(repos => {
    if (repos.length > 0 && !repos.some(r => samePath(r.path, activeRepoPath))) {
      const firstRepo = repos[0].path;
      activeRepoPath = firstRepo;
      activeGitService.dispose();
      activeGitService = new GitService(activeRepoPath);
      activeGitService.setDefaultTimeout(readTimeoutMs());

      // Re-inject environment if needed
      if (builtinGit && builtinGit.exports) {
        try {
          const env = (builtinGit.exports as { getAPI(version: 1): { git?: { env?: Record<string, string> } } | undefined }).getAPI(1)?.git?.env;
          if (env) { activeGitService.setExtraEnv(env); }
        } catch { /* ignore */ }
      }
      
      // Update providers
      bindSidebarRepo(activeRepoPath);

      // Update view descriptions
      const repoName = path.basename(activeRepoPath);
      branchesProvider.setDescription(repoName);
      remotesView.description = repoName;
      tagsView.description = repoName;
      stashesView.description = repoName;
      worktreesView.description = repoName;

      MainPanel.sidebarView?.switchRepo(activeRepoPath);
      branchCompare.onRepoChanged(activeRepoPath);

    }
  }).catch((err) => { console.warn('Graphx: repo discovery failed:', err instanceof Error ? err.message : err); });

  // --- Source Control panel: the graph webview view (with its in-place changed
  // files) and Compare Branches inside the Branches view ---
  const branchCompare = registerBranchCompare({
    context,
    branches: branchesProvider,
    getRepoPath: () => activeRepoPath,
    getGitService: () => activeGitService,
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('graphx.graphView', {
      async resolveWebviewView(view: vscode.WebviewView) {
        // Same gate as the restored tab: show the repo discovery settles on.
        await repoDiscovered;
        await gitPathResolved;
        if (!(await isGitAvailable())) {
          view.webview.html = `<!DOCTYPE html><html><body><p>${t('gitNotFound')}</p></body></html>`;
          return;
        }
        MainPanel.resolveSidebarView(view, context.extensionUri, activeRepoPath);
        // `graphx.graphViewOpen` swaps the Source Control graph button for its blue twin.
        const syncGraphViewOpen = (open: boolean) => { void vscode.commands.executeCommand('setContext', 'graphx.graphViewOpen', open); };
        syncGraphViewOpen(view.visible);
        view.onDidChangeVisibility(() => syncGraphViewOpen(view.visible));
        view.onDidDispose(() => syncGraphViewOpen(false));
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
  );

  // The Source Control "…" > Graphx submenu: show any of our views
  // (re-showing one the user hid) and open this extension's settings. Given a
  // SourceControl, showGraphView switches to its repository first.
  const viewCommands: Record<string, string> = {
    'graphx.showGraphView': 'graphx.graphView',
    'graphx.showBranchesView': 'graphx.branches',
    'graphx.showRemotesView': 'graphx.remotes',
    'graphx.showTagsView': 'graphx.tags',
    'graphx.showStashesView': 'graphx.stashes',
    'graphx.showWorktreesView': 'graphx.worktrees',
  };
  for (const [command, viewId] of Object.entries(viewCommands)) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, (sourceControl?: vscode.SourceControl) => {
        if (viewId === 'graphx.graphView' && sourceControl?.rootUri) { switchToRepo(sourceControl.rootUri.fsPath); }
        return vscode.commands.executeCommand(`${viewId}.focus`);
      }),
    );
  }
  // The graph button in the Source Control title bar toggles the Graph view: hides it while it
  // shows this repository (VS Code has no command to collapse a view, only to hide it), and
  // otherwise switches to the button's repository and shows it. Like the Branches button below, it
  // is two commands swapped by `graphx.graphViewOpen` (set when the view resolves), the one
  // shown while the view is open drawn in blue; both toggle.
  const toggleGraphView = (sourceControl?: vscode.SourceControl) => {
    const repo = sourceControl?.rootUri?.fsPath;
    const sameRepo = !repo || samePath(repo, activeRepoPath);
    if (sameRepo && MainPanel.sidebarView?.isVisible()) {
      return vscode.commands.executeCommand('graphx.graphView.removeView');
    }
    if (repo) switchToRepo(repo);
    return vscode.commands.executeCommand('graphx.graphView.focus');
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('graphx.toggleGraphView', toggleGraphView),
    vscode.commands.registerCommand('graphx.hideGraphView', toggleGraphView),
    // The Graph view's first title-bar button does the same for the Branches view (declared after
    // the Graph view, so by default it opens beneath it). The button is two commands swapped by
    // `graphx.branchesViewOpen`: Show Branches View, and Hide Branches View, whose icon draws
    // the pressed background itself (extensions can't contribute VS Code's `toggled` state).
    vscode.commands.registerCommand('graphx.toggleBranchesView', () =>
      vscode.commands.executeCommand(branchesProvider.visible ? 'graphx.branches.removeView' : 'graphx.branches.focus')),
    vscode.commands.registerCommand('graphx.hideBranchesView', () =>
      vscode.commands.executeCommand('graphx.branches.removeView')),
  );
  const syncBranchesViewOpen = () => {
    void vscode.commands.executeCommand('setContext', 'graphx.branchesViewOpen', branchesProvider.visible);
  };
  syncBranchesViewOpen();
  context.subscriptions.push(branchesProvider.onDidChangeVisibility(syncBranchesViewOpen));
  context.subscriptions.push(
    vscode.commands.registerCommand('graphx.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension?.id ?? EXTENSION_ID}`)),
  );

  // Next/Previous Change that continue into the neighbouring file of the
  // current change list (they take over Alt+F5 / Shift+Alt+F5 in diff editors).
  changeNavigator.setRepoResolver(fsPath =>
    isInsidePath(activeRepoPath, fsPath) ? { repoPath: activeRepoPath, git: activeGitService } : null);
  context.subscriptions.push(
    vscode.commands.registerCommand('graphx.nextChange', () => changeNavigator.next()),
    vscode.commands.registerCommand('graphx.previousChange', () => changeNavigator.previous()),
  );

  // Restore the graph tab VS Code kept open across a window reload, once repo
  // discovery has settled which repo it should show.
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(MainPanel.panelViewType, {
      async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        await repoDiscovered;
        await gitPathResolved;
        if (!(await isGitAvailable())) { panel.dispose(); return; }
        MainPanel.revive(panel, context.extensionUri, activeRepoPath);
      },
    }),
  );

  // When workspace folders change (multi-root add/remove), re-discover repos
  // so the repo dropdown in the panel reflects reality. The panel-side
  // discovery cache is invalidated by sendRepoList(true).
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      RepoDiscoveryService.clearCache();
      MainPanel.currentPanel?.sendRepoList(true).catch(() => {});
      doSidebarRefresh(ALL_DOMAINS);
    }),
  );

  type SidebarView = {
    view: { readonly visible: boolean; onDidChangeVisibility: vscode.Event<unknown> };
    provider: { refresh(): Promise<void> };
    /** The RepoState domains it shows. */
    domains: readonly RepoDomain[];
    stale: boolean;
  };
  const sidebarViews: SidebarView[] = [
    // Refs moved: an open comparison is recomputed too.
    { view: branchesProvider, provider: { refresh: () => Promise.all([branchesProvider.refresh(), branchCompare.refresh()]).then(() => {}) }, domains: ['refs', 'remotes', 'worktrees'], stale: false },
    { view: remotesView as vscode.TreeView<unknown>, provider: remotesProvider, domains: ['refs', 'remotes'], stale: false },
    { view: tagsView as vscode.TreeView<unknown>, provider: tagsProvider, domains: ['refs'], stale: false },
    { view: stashesView as vscode.TreeView<unknown>, provider: stashesProvider, domains: ['stash'], stale: false },
    { view: worktreesView as vscode.TreeView<unknown>, provider: worktreesProvider, domains: ['worktrees'], stale: false },
  ];
  // Changes are verified (compared) only while a sidebar view is visible;
  // otherwise the views are just marked stale and the next read re-reads.
  let sidebarFresh: vscode.Disposable | undefined;
  const updateSidebarDemand = () => {
    const anyVisible = sidebarViews.some(v => v.view.visible);
    if (anyVisible && !sidebarFresh) sidebarFresh = sidebarRepo.state.keepFresh();
    else if (!anyVisible && sidebarFresh) { sidebarFresh.dispose(); sidebarFresh = undefined; }
  };
  for (const entry of sidebarViews) {
    context.subscriptions.push(entry.view.onDidChangeVisibility(() => {
      updateSidebarDemand();
      if (entry.view.visible && entry.stale) {
        entry.stale = false;
        entry.provider.refresh().catch(() => {});
      }
    }));
  }

  /** Re-reads the views showing any of `domains`: now if visible, else when shown. */
  function doSidebarRefresh(domains: Iterable<RepoDomain>) {
    const changed = new Set(domains);
    for (const v of sidebarViews) {
      if (!v.domains.some(d => changed.has(d))) continue;
      if (v.view.visible) { v.stale = false; v.provider.refresh().catch(() => {}); }
      else v.stale = true;
    }
  }

  /** Points the sidebar views at `repoPath`'s RepoState. */
  function bindSidebarRepo(repoPath: string) {
    sidebarRepoSub?.dispose();
    sidebarFresh?.dispose();
    sidebarFresh = undefined;
    const old = sidebarRepo;
    sidebarRepo = registry.acquire(repoPath);
    old.dispose();
    sidebarRepoSub = sidebarRepo.state.onDidChange(change => doSidebarRefresh(change.domains));
    branchesProvider.setGitService(sidebarRepo.state);
    remotesProvider.setGitService(sidebarRepo.state);
    tagsProvider.setGitService(sidebarRepo.state);
    stashesProvider.setGitService(sidebarRepo.state);
    worktreesProvider.setGitService(sidebarRepo.state);
    updateSidebarDemand();
  }
  sidebarRepoSub = sidebarRepo.state.onDidChange(change => doSidebarRefresh(change.domains));
  updateSidebarDemand();

  /**
   * After an operation run from a sidebar command: re-read what may have
   * changed; everyone showing the repo (views, graph hosts) hears what did.
   */
  function refreshAll() {
    void sidebarRepo.state.refresh().catch(() => {});
  }

  function switchToRepo(newPath: string) {
    if (samePath(newPath, activeRepoPath)) { return; }
    activeRepoPath = newPath;
    activeGitService.dispose();
    activeGitService = new GitService(newPath);
    activeGitService.setDefaultTimeout(readTimeoutMs());

    if (builtinGit) {
      const ext = builtinGit.exports;
      if (ext) {
        try {
          const env = ext.getAPI(1)?.git?.env;
          if (env) { activeGitService.setExtraEnv(env); }
        } catch { /* ignore */ }
      }
    }

    bindSidebarRepo(newPath);

    const repoName = path.basename(newPath);
    branchesProvider.setDescription(repoName);
    remotesView.description = repoName;
    tagsView.description = repoName;
    stashesView.description = repoName;
    worktreesView.description = repoName;

    // If the webview panel is open, sync it to the new repo as well.
    // MainPanel.switchRepo() will call onRepoChange → switchToRepo again,
    // but the path.resolve guard above prevents an infinite loop.
    MainPanel.currentPanel?.switchRepo(newPath);
    MainPanel.sidebarView?.switchRepo(newPath);
    branchCompare.onRepoChanged(newPath);
  }

  MainPanel.onRepoChange = switchToRepo;

  function getWorktreeUri(wtItem: { worktree?: { path?: string } } | undefined): vscode.Uri | undefined {
    const wtPath = wtItem?.worktree?.path;
    return wtPath ? vscode.Uri.file(wtPath) : undefined;
  }

  function openWorktree(wtItem: { worktree?: { path?: string } } | undefined): void {
    const uri = getWorktreeUri(wtItem);
    if (!uri) { return; }
    vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
  }

  function openWorktreeInFileExplorer(wtItem: { worktree?: { path?: string } } | undefined): void {
    const uri = getWorktreeUri(wtItem);
    if (!uri) { return; }
    // VS Code's own Explorer action: shows the folder in Finder / Explorer /
    // the Linux file manager the same way on every platform.
    void vscode.commands.executeCommand('revealFileInOS', uri);
  }

  // Auto-switch sidebar when the active editor moves to a different repo
  if (builtinGit) {
    const waitForGitApi = builtinGit.isActive
      ? Promise.resolve(builtinGit.exports)
      : Promise.resolve(builtinGit.activate());
    waitForGitApi.then((ext: {
      getAPI(version: number): {
        repositories: { rootUri: vscode.Uri; ui: { selected: boolean; onDidChange: vscode.Event<void> } }[];
        onDidOpenRepository: vscode.Event<{ rootUri: vscode.Uri; ui: { selected: boolean; onDidChange: vscode.Event<void> } }>;
        getRepository(uri: vscode.Uri): { rootUri: vscode.Uri } | null;
      }
    }) => {
      try {
        const gitApi = ext.getAPI(1);

        function watchRepo(repo: { rootUri: vscode.Uri; ui: { selected: boolean; onDidChange: vscode.Event<void> } }) {
          context.subscriptions.push(
            repo.ui.onDidChange(() => {
              if (repo.ui.selected) { switchToRepo(repo.rootUri.fsPath); }
            })
          );
        }

        for (const repo of gitApi.repositories) { watchRepo(repo); }
        context.subscriptions.push(gitApi.onDidOpenRepository(watchRepo));

        context.subscriptions.push(
          vscode.window.onDidChangeActiveTextEditor(editor => {
            if (!editor) { return; }
            const repo = gitApi.getRepository(editor.document.uri);
            if (repo?.rootUri) { switchToRepo(repo.rootUri.fsPath); }
          })
        );
      } catch { /* git API unavailable */ }
    }).catch(() => {});
  }

  // The branch dialogs open in the Source Control panel's graph, beside the
  // Branches view and the picker they are run from, not in the editor graph.
  const showBranchDialog = (payload: ShowModalPayload) => MainPanel.showModalInSidebar(activeRepoPath, payload);

  context.subscriptions.push(
    vscode.commands.registerCommand('graphx.open', async (sourceControl?: vscode.SourceControl) => {
      // Without git the graph can only show errors; explain instead.
      if (!(await isGitAvailable())) { void showGitNotFound(); return; }
      if (sourceControl?.rootUri) { switchToRepo(sourceControl.rootUri.fsPath); }
      MainPanel.createOrShow(context.extensionUri, activeRepoPath);
    }),
    vscode.commands.registerCommand('graphx.refresh', () => {
      // Everything counts as changed: every view and graph host re-reads.
      void sidebarRepo.state.refresh(ALL_DOMAINS, { force: true }).catch(() => {});
    }),
    vscode.commands.registerCommand('graphx.fetch', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'fetch' });
    }),
    // The Source Control graph's Fetch button: every remote, pruned, no dialog.
    // The progress bar runs at the top of the graph view.
    vscode.commands.registerCommand('graphx.fetchAll', async () => {
      if (!(await isGitAvailable())) { void showGitNotFound(); return; }
      const git = activeGitService;
      if ((await sidebarRepo.state.remotes()).length === 0) { void vscode.window.showErrorMessage(t('noRemotes')); return; }
      try {
        await vscode.window.withProgress(
          { location: { viewId: 'graphx.graphView' }, title: t('fetchingAll') },
          () => git.fetch(undefined, { prune: true }),
        );
        vscode.window.setStatusBarMessage(t('fetched'), 3000);
      } catch (err) {
        void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
      }
      refreshAll();
      if (readAutoWriteCommitGraph()) void git.ensureCommitGraph().catch(() => {});
    }),
    vscode.commands.registerCommand('graphx.pull', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'pull' });
    }),
    vscode.commands.registerCommand('graphx.push', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'push' });
    }),
    vscode.commands.registerCommand('graphx.publishBranch', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'push' });
    }),
    vscode.commands.registerCommand('graphx.checkoutBranch', (item) => {
      // Also bound to the Tags view: a tag checks out as a detached HEAD.
      // The full ref keeps a same-named branch from winning the lookup.
      const ref: string | undefined = item?.branch?.name
        ?? (item?.tag?.name ? `refs/tags/${item.tag.name}` : undefined);
      if (ref) {
        activeGitService.checkout(ref).then(() => {
          refreshAll();
        }).catch(err => vscode.window.showErrorMessage(err.message));
      }
    }),
    vscode.commands.registerCommand('graphx.checkoutRemoteBranch', (branchItem) => {
      if (branchItem?.branch) {
        const ref = branchItem.branch.name; // e.g. origin/main
        const localName = remoteBranchParts(branchItem.branch).branch;
        showBranchDialog({ modal: 'checkoutRemote', remoteName: ref, localName });
      }
    }),
    vscode.commands.registerCommand('graphx.deleteRemoteBranch', (branchItem) => {
      const branch = branchItem?.branch;
      if (branch?.name) {
        const { remote, branch: name } = remoteBranchParts(branch);
        showBranchDialog({ modal: 'deleteRemoteBranch', remote, name });
      }
    }),
    vscode.commands.registerCommand('graphx.mergeBranch', (branchItem) => {
      const branchName = branchItem?.branch?.name;
      if (branchName) {
        showBranchDialog({ modal: 'mergeBranch', branchName });
      }
    }),
    vscode.commands.registerCommand('graphx.fastForwardBranch', async (branchItem) => {
      const name: string | undefined = branchItem?.branch?.name;
      if (!name || branchItem.branch.remote) return;
      if (await fastForwardBranch(activeGitService, name)) refreshAll();
    }),
    vscode.commands.registerCommand('graphx.stashApply', (stashItem) => {
      // Item-only command: without a stash item, do nothing rather than fall
      // back to stash@{0} and apply a stash the user never picked.
      const index = stashItem?.stash?.index;
      if (typeof index !== 'number') return;
      activeGitService.stashApply(index).then(() => {
        refreshAll();
      }).catch(err => vscode.window.showErrorMessage(err.message));
    }),
    vscode.commands.registerCommand('graphx.stashPop', (stashItem) => {
      const index = stashItem?.stash?.index;
      if (typeof index !== 'number') return;
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'stashPop', index, message: stashItem.stash.message || `stash@{${index}}` });
    }),
    vscode.commands.registerCommand('graphx.createBranch', () => {
      showBranchDialog({ modal: 'createBranch' });
    }),
    vscode.commands.registerCommand('graphx.stashSave', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'stashSave' });
    }),
    vscode.commands.registerCommand('graphx.createTag', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'createTag' });
    }),
    vscode.commands.registerCommand('graphx.pushTag', (tagItem) => {
      const tagName = tagItem?.tag?.name;
      if (tagName) {
        activeGitService.pushTag(tagName).then(() => {
          refreshAll();
          vscode.window.showInformationMessage(`Pushed tag ${tagName}`);
        }).catch(err => vscode.window.showErrorMessage(err.message));
      }
    }),
    vscode.commands.registerCommand('graphx.pushAllTags', () => {
      activeGitService.pushAllTags().then(() => {
        refreshAll();
        vscode.window.showInformationMessage(`Pushed all tags`);
      }).catch(err => vscode.window.showErrorMessage(err.message));
    }),
    vscode.commands.registerCommand('graphx.deleteRemoteTag', (tagItem) => {
      const tagName = tagItem?.tag?.name;
      if (tagName) {
        MainPanel.showModalWithPanel(context.extensionUri, { modal: 'deleteRemoteTag', tagName });
      }
    }),
    vscode.commands.registerCommand('graphx.deleteBranch', (branchItem) => {
      const branchName = branchItem?.branch?.name;
      if (branchName) {
        showBranchDialog({ modal: 'deleteBranch', branchName });
      }
    }),
    vscode.commands.registerCommand('graphx.renameBranch', (branchItem) => {
      const oldName = branchItem?.branch?.name;
      if (oldName) {
        showBranchDialog({ modal: 'renameBranch', branchName: oldName });
      }
    }),
    vscode.commands.registerCommand('graphx.deleteTag', (tagItem) => {
      const tagName = tagItem?.tag?.name;
      if (tagName) {
        MainPanel.showModalWithPanel(context.extensionUri, { modal: 'deleteTag', tagName });
      }
    }),
    vscode.commands.registerCommand('graphx.stashDrop', (stashItem) => {
      const index = stashItem?.stash?.index;
      if (typeof index !== 'number') return;
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'stashDrop', index, message: stashItem.stash.message || `stash@{${index}}` });
    }),
    vscode.commands.registerCommand('graphx.addWorktree', async () => {
      const defaultPath = await resolveDefaultWorktreePath(activeGitService, activeRepoPath);
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'addWorktree', defaultPath });
    }),
    // The Graph view's "…" menu: the dialog opens in that view, not in the editor graph.
    vscode.commands.registerCommand('graphx.addWorktreeInGraphView', async () => {
      if (MainPanel.sidebarView) await MainPanel.sidebarView.showAddWorktree();
      else await vscode.commands.executeCommand('graphx.addWorktree');
    }),
    vscode.commands.registerCommand('graphx.manageRemotes', () => {
      MainPanel.showModalWithPanel(context.extensionUri, { modal: 'manageRemotes' });
    }),
    vscode.commands.registerCommand('graphx.openRemoteInBrowser', async (remoteItem) => {
      const name: string | undefined = remoteItem?.remote?.name;
      if (!name) return;
      try {
        await openRemoteInBrowser(activeGitService, name);
      } catch (err) {
        vscode.window.showErrorMessage((err as Error).message);
      }
    }),
    vscode.commands.registerCommand('graphx.removeRemote', async (remoteItem) => {
      const name: string | undefined = remoteItem?.remote?.name;
      if (!name) return;
      const removeLabel = t('removeRemoteButton');
      const choice = await vscode.window.showWarningMessage(
        t('confirmRemoveRemote', name),
        { modal: true },
        removeLabel,
      );
      if (choice !== removeLabel) return;
      try {
        await activeGitService.removeRemote(name);
        refreshAll();
        vscode.window.showInformationMessage(t('remoteRemoved', name));
      } catch (err) {
        vscode.window.showErrorMessage((err as Error).message);
      }
    }),
    vscode.commands.registerCommand('graphx.pruneWorktrees', () => {
      activeGitService.worktreePrune().then(() => {
        refreshAll();
        vscode.window.showInformationMessage(`Pruned worktrees`);
      }).catch((err: Error) => vscode.window.showErrorMessage(err.message));
    }),
    // Sidebar branch/remote branch/tag click: show its commit in the Source
    // Control panel's graph (not the editor one).
    // Tree data carries abbreviated hashes; resolve the full one so a commit
    // already in the loaded log is selected in place rather than pinned.
    vscode.commands.registerCommand('graphx.showRefInGraph', async (arg?: { hash?: string }) => {
      const short = arg?.hash;
      if (!short) return;
      const repoPath = activeRepoPath;
      const found = await activeGitService.searchByHash(short).catch(() => null);
      MainPanel.revealInSidebar(repoPath, found?.hash ?? short);
    }),
    // Sidebar stash click: open the stash in the graph with its changes shown.
    // Apply/Pop/Drop stay on the item's right-click menu.
    vscode.commands.registerCommand('graphx.showStashInGraph', (stashItem) => {
      const hash = stashItem?.stash?.hash;
      if (hash) {
        MainPanel.revealInGraph(context.extensionUri, activeRepoPath, hash);
      }
    }),
    vscode.commands.registerCommand('graphx.checkoutRemoteBranchExplicit', (branch) => {
      if (branch) {
        const localName = remoteBranchParts(branch).branch;
        showBranchDialog({ modal: 'checkoutRemote', remoteName: branch.name, localName });
      }
    }),
    vscode.commands.registerCommand('graphx.deleteRemoteBranchExplicit', (branch) => {
      if (branch) {
        const { remote, branch: branchName } = remoteBranchParts(branch);
        showBranchDialog({ modal: 'deleteRemoteBranch', remote, name: branchName });
      }
    }),
    vscode.commands.registerCommand('graphx.openWorktree', openWorktree),
    vscode.commands.registerCommand('graphx.openWorktreeInFileExplorer', openWorktreeInFileExplorer),
    vscode.commands.registerCommand('graphx.removeWorktree', (wtItem) => {
      if (wtItem?.worktree) {
        const wtPath = wtItem.worktree.path;
        const wtBranch = wtItem.worktree.branch;
        MainPanel.showModalWithPanel(context.extensionUri, { modal: 'removeWorktree', path: wtPath, branch: wtBranch });
      }
    }),
    // The Branches view's worktree menu: the dialog opens in the Graph view beside it, like Add Worktree's.
    vscode.commands.registerCommand('graphx.removeWorktreeInGraphView', (wtItem?: { worktree?: { path?: string; branch?: string } }) => {
      const wt = wtItem?.worktree;
      if (!wt?.path) return;
      const payload = { modal: 'removeWorktree' as const, path: wt.path, branch: wt.branch ?? '' };
      if (MainPanel.sidebarView) MainPanel.sidebarView.postShowModal(payload);
      else MainPanel.showModalWithPanel(context.extensionUri, payload);
    }),
  );
}

export function deactivate() {
  MainPanel.onRepoChange = null;
  registry.disposeAll();
}
