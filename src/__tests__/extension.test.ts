import { describe, it, expect, vi, beforeEach } from 'vitest';

// extension.ts is the activation entry point — heavily vscode-bound. We can't
// run the real extension host, but we can verify the wiring: which commands and
// tree views get registered, the no-workspace fallback, and the pure git-path
// resolver. Everything it imports is stubbed so activate() runs to completion.
const H = vi.hoisted(() => ({
  registeredCommands: [] as string[],
  commandHandlers: {} as Record<string, (...args: unknown[]) => unknown>,
  treeViewsCreated: [] as string[],
  workspaceFolders: undefined as Array<{ uri: { fsPath: string } }> | undefined,
  gitPathConfig: null as string | string[] | null,
  worktreeList: [] as Array<{ path: string; isMain: boolean }>,
  gitAvailable: true,
  serializer: null as null | { deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void> },
  webviewViewProviders: [] as string[],
  viewProviders: {} as Record<string, { resolveWebviewView(view: unknown): Promise<void> }>,
  branchesProvider: null as null | { visible: boolean },
  branchesVisibility: [] as Array<() => void>,
  branchCompare: { active: false, onRepoChanged: vi.fn(), refresh: vi.fn(async () => {}), start: vi.fn(async () => {}) },
}));

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: (section?: string) => ({
      get: (key: string, def?: unknown) => {
        if (section === 'git' && key === 'path') return H.gitPathConfig;
        return def;
      },
    }),
    get workspaceFolders() { return H.workspaceFolders; },
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    onDidSaveTextDocument: () => ({ dispose() {} }),
    registerTextDocumentContentProvider: () => ({ dispose() {} }),
  },
  window: {
    createTreeView: (id: string) => { H.treeViewsCreated.push(id); return { description: '', visible: true, onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} }; },
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(),
    showQuickPick: vi.fn(async () => undefined),
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    activeTextEditor: undefined,
    registerWebviewPanelSerializer: (_type: string, s: NonNullable<typeof H.serializer>) => { H.serializer = s; return { dispose() {} }; },
    registerWebviewViewProvider: (id: string, provider: { resolveWebviewView(view: unknown): Promise<void> }) => { H.webviewViewProviders.push(id); H.viewProviders[id] = provider; return { dispose() {} }; },
  },
  commands: {
    registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => { H.registeredCommands.push(id); H.commandHandlers[id] = cb; return { dispose() {} }; },
    executeCommand: vi.fn(),
  },
  env: { openExternal: vi.fn() },
  extensions: { getExtension: () => undefined },
  l10n: { t: (s: string) => s },
  Uri: { joinPath: () => ({}), file: (p: string) => ({ fsPath: p }), parse: () => ({}) },
  ViewColumn: { One: 1 },
}));

vi.mock('fs', () => ({ existsSync: vi.fn(() => true) }));
vi.mock('../git/git-binary', () => ({ setGitBinaryPath: vi.fn(), isGitAvailable: vi.fn(async () => H.gitAvailable) }));
vi.mock('../panels/MainPanel', () => ({
  MainPanel: class {
    static currentPanel: unknown = undefined;
    static setExtraEnv = vi.fn();
    static setAvatarCacheDir = vi.fn();
    static setGlobalState = vi.fn();
    static createOrShow = vi.fn();
    static showModalWithPanel = vi.fn();
    static showModalInSidebar = vi.fn();
    static revealInGraph = vi.fn();
    static revealInSidebar = vi.fn();
    static panelViewType = 'graphx';
    static revive = vi.fn();
    static resolveSidebarView = vi.fn();
    static onSidebarRefresh: unknown = null;
    static onRepoChange: unknown = null;
  },
}));
vi.mock('../git/git-service', () => ({ GitService: class { setExtraEnv() {} setDefaultTimeout() {} dispose() {} get rootPath() { return '/repo'; } worktreeList() { return Promise.resolve(H.worktreeList); } searchByHash(h: string) { return Promise.resolve(h === 'abc1234' ? { hash: 'abc1234' + 'f'.repeat(33) } : null); } } }));
vi.mock('../repo/repo-registry', async () => (await import('./fake-repo-registry')).fakeRepoRegistry(() => ({})));
const viewStub = () => ({ ViewProvider: undefined });
vi.mock('../views/branches-webview', () => ({ BranchesWebview: class { visible = true; constructor() { H.branchesProvider = this; H.branchesVisibility = []; } onDidChangeVisibility(fn: () => void) { H.branchesVisibility.push(fn); return { dispose() {} }; } refresh() { return Promise.resolve(); } dispose() {} setGitService() {} setDescription() {} prefetch() { return Promise.resolve(); } } }));
vi.mock('../views/remotes-view', () => ({ RemotesViewProvider: class { refresh() {} dispose() {} setGitService() {} prefetch() { return Promise.resolve(); } } }));
vi.mock('../views/tags-view', () => ({ TagsViewProvider: class { refresh() {} dispose() {} setGitService() {} prefetch() { return Promise.resolve(); } } }));
vi.mock('../views/stashes-view', () => ({ StashesViewProvider: class { refresh() {} dispose() {} setGitService() {} prefetch() { return Promise.resolve(); } } }));
vi.mock('../views/worktrees-view', () => ({ WorktreesViewProvider: class { refresh() {} dispose() {} setGitService() {} prefetch() { return Promise.resolve(); } } }));
vi.mock('../views/status-bar', () => ({ StatusBarManager: class { dispose() {} } }));
vi.mock('../views/branch-compare', () => ({ registerBranchCompare: vi.fn(() => H.branchCompare) }));
vi.mock('../services/repo-discovery', () => ({ RepoDiscoveryService: { discoverRepos: vi.fn(async () => []), clearCache: vi.fn() } }));
void viewStub;

import { activate, resolveConfiguredGitPath, isInsideGitCheckout } from '../extension';
import { existsSync } from 'fs';
import * as vscode from 'vscode';
import * as nodePath from 'path';
import { MainPanel } from '../panels/MainPanel';

function makeContext() {
  return { subscriptions: [] as Array<{ dispose(): void }>, extensionUri: {} } as unknown as import('vscode').ExtensionContext;
}

beforeEach(() => {
  H.registeredCommands = [];
  H.commandHandlers = {};
  H.treeViewsCreated = [];
  H.workspaceFolders = undefined;
  H.gitPathConfig = null;
  H.worktreeList = [];
  H.gitAvailable = true;
  H.serializer = null;
  H.webviewViewProviders = [];
  vi.mocked(existsSync).mockReturnValue(true);
  vi.mocked(vscode.window.showWarningMessage).mockReset();
});

describe('resolveConfiguredGitPath', () => {
  it('returns undefined when nothing is configured', () => {
    H.gitPathConfig = null;
    expect(resolveConfiguredGitPath()).toBeUndefined();
  });

  it('returns a single configured path when it exists', () => {
    H.gitPathConfig = '/usr/local/bin/git';
    vi.mocked(existsSync).mockReturnValue(true);
    expect(resolveConfiguredGitPath()).toBe('/usr/local/bin/git');
  });

  it('returns the first existing candidate from an array', () => {
    H.gitPathConfig = ['/missing/git', '/real/git'];
    vi.mocked(existsSync).mockImplementation((p) => p === '/real/git');
    expect(resolveConfiguredGitPath()).toBe('/real/git');
  });

  it('returns undefined when no configured candidate exists', () => {
    H.gitPathConfig = ['/a/git', '/b/git'];
    vi.mocked(existsSync).mockReturnValue(false);
    expect(resolveConfiguredGitPath()).toBeUndefined();
  });
});

describe('activate', () => {
  it('with no workspace folder, registers only the open fallback and no tree views', () => {
    H.workspaceFolders = undefined;
    const ctx = makeContext();
    activate(ctx);
    expect(H.registeredCommands).toContain('graphx.open');
    expect(H.treeViewsCreated).toEqual([]);
    expect(ctx.subscriptions.length).toBeGreaterThan(0);
  });

  it('Source Control submenu commands show a view and open the extension settings', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    await H.commandHandlers['graphx.showBranchesView']();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('graphx.branches.focus');
    await H.commandHandlers['graphx.showGraphView']();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('graphx.graphView.focus');
    await H.commandHandlers['graphx.openSettings']();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', '@ext:mindomo.graphx');
  });

  it('the graph button in the Source Control title bar shows the sidebar graph, for that repository', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const sidebar = { switchRepo: vi.fn(), isVisible: () => true };
    const panel = MainPanel as unknown as { sidebarView?: unknown };
    panel.sidebarView = sidebar;
    try {
      // Showing another repository: switch to it and show, even though the view is open.
      const other = nodePath.resolve('/other');
      await H.commandHandlers['graphx.toggleGraphView']({ rootUri: { fsPath: other } });
      expect(sidebar.switchRepo).toHaveBeenCalledWith(other);
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('graphx.graphView.focus');
      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('graphx.graphView.removeView');
      expect(MainPanel.createOrShow).not.toHaveBeenCalled();
      // Showing its repository: the button hides it.
      await H.commandHandlers['graphx.toggleGraphView']({ rootUri: { fsPath: other } });
      expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.graphView.removeView');
      // Hidden or collapsed: the button shows it.
      sidebar.isVisible = () => false;
      await H.commandHandlers['graphx.toggleGraphView']({ rootUri: { fsPath: other } });
      expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.graphView.focus');
      delete panel.sidebarView; // never opened yet
      await H.commandHandlers['graphx.toggleGraphView']();
      expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.graphView.focus');
    } finally {
      delete panel.sidebarView;
    }
  });

  it('the branch button in the Graph view title bar shows or hides the Branches view', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    H.branchesProvider!.visible = true;
    await H.commandHandlers['graphx.toggleBranchesView']();
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.branches.removeView');
    // Hidden, collapsed or never opened: the button shows it.
    H.branchesProvider!.visible = false;
    await H.commandHandlers['graphx.toggleBranchesView']();
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.branches.focus');
    // The pressed-looking Hide button the title bar shows while it is open.
    await H.commandHandlers['graphx.hideBranchesView']();
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.branches.removeView');
  });

  it('keeps graphx.graphViewOpen in step with the Graph view, and its blue button toggles too', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const listeners = { visibility: [] as Array<() => void>, dispose: [] as Array<() => void> };
    const view = {
      visible: true,
      webview: {},
      onDidChangeVisibility: (fn: () => void) => { listeners.visibility.push(fn); return { dispose() {} }; },
      onDidDispose: (fn: () => void) => { listeners.dispose.push(fn); return { dispose() {} }; },
    };
    vi.mocked(vscode.commands.executeCommand).mockClear();
    await H.viewProviders['graphx.graphView'].resolveWebviewView(view);
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('setContext', 'graphx.graphViewOpen', true);
    view.visible = false;
    listeners.visibility.forEach(fn => fn());
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('setContext', 'graphx.graphViewOpen', false);
    view.visible = true;
    listeners.visibility.forEach(fn => fn());
    listeners.dispose.forEach(fn => fn());
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('setContext', 'graphx.graphViewOpen', false);

    const panel = MainPanel as unknown as { sidebarView?: unknown };
    panel.sidebarView = { switchRepo: vi.fn(), isVisible: () => true };
    try {
      await H.commandHandlers['graphx.hideGraphView']();
      expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('graphx.graphView.removeView');
    } finally {
      delete panel.sidebarView;
    }
  });

  it('keeps graphx.branchesViewOpen in step with the Branches view', () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    vi.mocked(vscode.commands.executeCommand).mockClear();
    activate(makeContext());
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'graphx.branchesViewOpen', true);
    H.branchesProvider!.visible = false;
    H.branchesVisibility.forEach(fn => fn());
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('setContext', 'graphx.branchesViewOpen', false);
  });

  it('with a workspace folder, registers the full command set, the four tree views and the webview views', () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    expect(() => activate(ctx)).not.toThrow();

    for (const id of ['graphx.open', 'graphx.refresh', 'graphx.fetch', 'graphx.pull', 'graphx.push', 'graphx.createBranch']) {
      expect(H.registeredCommands).toContain(id);
    }
    expect(H.registeredCommands.length).toBeGreaterThan(15);
    for (const id of ['graphx.showGraphView', 'graphx.showBranchesView', 'graphx.openSettings', 'graphx.nextChange', 'graphx.previousChange']) {
      expect(H.registeredCommands).toContain(id);
    }
    expect(H.treeViewsCreated).toEqual([
      'graphx.remotes',
      'graphx.tags',
      'graphx.stashes',
      'graphx.worktrees',
    ]);
    // The Source Control panel's webview views: the Branches view and the graph.
    expect(H.webviewViewProviders).toEqual(['graphx.branches', 'graphx.graphView']);
  });

  it('wires Compare Branches into the Branches view, with getters that follow the active repo', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    activate(ctx);
    const { registerBranchCompare } = await import('../views/branch-compare');
    const deps = vi.mocked(registerBranchCompare).mock.calls.at(-1)![0];
    expect(deps.context).toBe(ctx);
    expect(deps.branches).toBeDefined();
    expect(deps.getRepoPath()).toBe('/repo');
    expect(deps.getGitService()).toBeDefined();
  });

  it('with no workspace folder, does not register the sidebar graph', () => {
    H.workspaceFolders = undefined;
    activate(makeContext());
    expect(H.webviewViewProviders).toEqual([]);
  });

  it('addWorktree defaults beside the main worktree even when active repo is linked worktree', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repos/project-worktrees/custom.worktrees' } }];
    H.worktreeList = [
      { path: '/repos/project', isMain: true },
      { path: '/repos/project-worktrees/custom.worktrees', isMain: false },
    ];
    const ctx = makeContext();
    activate(ctx);

    await H.commandHandlers['graphx.addWorktree']();

    const { MainPanel } = await import('../panels/MainPanel');
    expect(MainPanel.showModalWithPanel).toHaveBeenCalledWith(ctx.extensionUri, {
      modal: 'addWorktree',
      defaultPath: nodePath.join('/repos/project-worktrees'),
    });
  });

  it('opens the branch dialogs in the Graph view on the active repo, not in the editor graph', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.showModalWithPanel).mockClear();
    vi.mocked(MainPanel.showModalInSidebar).mockClear();
    const local = { branch: { name: 'topic' } };
    const remote = { branch: { name: 'origin/feature/x', remote: 'origin' } };
    H.commandHandlers['graphx.createBranch']();
    H.commandHandlers['graphx.mergeBranch'](local);
    H.commandHandlers['graphx.renameBranch'](local);
    H.commandHandlers['graphx.deleteBranch'](local);
    H.commandHandlers['graphx.checkoutRemoteBranch'](remote);
    H.commandHandlers['graphx.deleteRemoteBranch'](remote);
    expect(vi.mocked(MainPanel.showModalInSidebar).mock.calls).toEqual([
      ['/repo', { modal: 'createBranch' }],
      ['/repo', { modal: 'mergeBranch', branchName: 'topic' }],
      ['/repo', { modal: 'renameBranch', branchName: 'topic' }],
      ['/repo', { modal: 'deleteBranch', branchName: 'topic' }],
      ['/repo', { modal: 'checkoutRemote', remoteName: 'origin/feature/x', localName: 'feature/x' }],
      ['/repo', { modal: 'deleteRemoteBranch', remote: 'origin', name: 'feature/x' }],
    ]);
    expect(MainPanel.showModalWithPanel).not.toHaveBeenCalled();
  });

  it('removeWorktreeInGraphView asks in the Graph view when there is one, else in the editor graph', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    activate(ctx);
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.showModalWithPanel).mockClear();
    const payload = { modal: 'removeWorktree', path: '/wt', branch: 'topic' };
    const panel = MainPanel as unknown as { sidebarView?: unknown };
    const sidebar = { postShowModal: vi.fn() };
    panel.sidebarView = sidebar;
    try {
      H.commandHandlers['graphx.removeWorktreeInGraphView']({ worktree: { path: '/wt', branch: 'topic' } });
      expect(sidebar.postShowModal).toHaveBeenCalledWith(payload);
      expect(MainPanel.showModalWithPanel).not.toHaveBeenCalled();
    } finally {
      delete panel.sidebarView;
    }
    H.commandHandlers['graphx.removeWorktreeInGraphView']({ worktree: { path: '/wt', branch: 'topic' } });
    expect(MainPanel.showModalWithPanel).toHaveBeenCalledWith(ctx.extensionUri, payload);
    H.commandHandlers['graphx.removeWorktreeInGraphView']({});
    expect(MainPanel.showModalWithPanel).toHaveBeenCalledTimes(1);
  });
});

describe('git not found', () => {
  const flush = () => new Promise(r => setTimeout(r, 0));
  const warnedGitMissing = () => vi.mocked(vscode.window.showWarningMessage).mock.calls.some(c => c[0] === 'gitNotFound');

  it('warns on activation in a git checkout when git cannot be run', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    H.gitAvailable = false;
    activate(makeContext());
    await flush();
    expect(warnedGitMissing()).toBe(true);
  });

  it('stays quiet on activation outside a git checkout', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/notes' } }];
    H.gitAvailable = false;
    vi.mocked(existsSync).mockReturnValue(false);
    activate(makeContext());
    await flush();
    expect(warnedGitMissing()).toBe(false);
  });

  it('stays quiet when git is available', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    await flush();
    expect(warnedGitMissing()).toBe(false);
  });

  it('open explains instead of opening the graph when git is missing', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.createOrShow).mockClear();
    H.gitAvailable = false;

    await H.commandHandlers['graphx.open']();

    expect(MainPanel.createOrShow).not.toHaveBeenCalled();
    expect(warnedGitMissing()).toBe(true);
  });

  it('the buttons open the download page and the git.path setting', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    H.gitAvailable = false;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('downloadGit' as never);
    await H.commandHandlers['graphx.open']();
    await flush();
    expect(vscode.env.openExternal).toHaveBeenCalled();

    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('openGitPathSetting' as never);
    await H.commandHandlers['graphx.open']();
    await flush();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', 'git.path');
  });
});

describe('isInsideGitCheckout', () => {
  it('finds .git in the folder or an ancestor', () => {
    const root = nodePath.resolve('/work/repo');
    vi.mocked(existsSync).mockImplementation(p => p === nodePath.join(root, '.git'));
    expect(isInsideGitCheckout(root)).toBe(true);
    expect(isInsideGitCheckout(nodePath.join(root, 'src', 'deep'))).toBe(true);
    expect(isInsideGitCheckout(nodePath.resolve('/work/other'))).toBe(false);
  });
});

describe('graphx.showRefInGraph', () => {
  it('reveals the full commit hash of the clicked branch/tag in the Source Control graph', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    activate(ctx);
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.revealInSidebar).mockClear();

    await H.commandHandlers['graphx.showRefInGraph']({ hash: 'abc1234' });

    expect(MainPanel.revealInSidebar).toHaveBeenCalledWith('/repo', 'abc1234' + 'f'.repeat(33));
  });

  it('falls back to the short hash when it cannot be resolved, and ignores a missing hash', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    activate(ctx);
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.revealInSidebar).mockClear();

    await H.commandHandlers['graphx.showRefInGraph']({ hash: 'deadbee' });
    expect(MainPanel.revealInSidebar).toHaveBeenCalledWith('/repo', 'deadbee');

    vi.mocked(MainPanel.revealInSidebar).mockClear();
    await H.commandHandlers['graphx.showRefInGraph']({});
    expect(MainPanel.revealInSidebar).not.toHaveBeenCalled();
  });
});

describe('graphx.showStashInGraph', () => {
  it('reveals the clicked stash in the graph for the active repo', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    const ctx = makeContext();
    activate(ctx);

    await H.commandHandlers['graphx.showStashInGraph']({ stash: { index: 0, hash: 'abc123' }, index: 0 });

    const { MainPanel } = await import('../panels/MainPanel');
    expect(MainPanel.revealInGraph).toHaveBeenCalledWith(ctx.extensionUri, '/repo', 'abc123');
  });

  it('does nothing for a stash without a hash', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const { MainPanel } = await import('../panels/MainPanel');
    vi.mocked(MainPanel.revealInGraph).mockClear();

    await H.commandHandlers['graphx.showStashInGraph']({ stash: { index: 0 }, index: 0 });

    expect(MainPanel.revealInGraph).not.toHaveBeenCalled();
  });
});

describe('graph tab restore (webview panel serializer)', () => {
  it('revives a restored graph tab on the active repo', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    activate(makeContext());
    const panel = { dispose: vi.fn() };
    await H.serializer!.deserializeWebviewPanel(panel, undefined);
    const { MainPanel } = await import('../panels/MainPanel');
    expect(MainPanel.revive).toHaveBeenCalledWith(panel, expect.anything(), '/repo');
    expect(panel.dispose).not.toHaveBeenCalled();
  });

  it('searches every workspace folder and restores on the repo found', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/notes' } }, { uri: { fsPath: '/code' } }];
    const { RepoDiscoveryService } = await import('../services/repo-discovery');
    vi.mocked(RepoDiscoveryService.discoverRepos).mockResolvedValueOnce([{ path: '/code', name: 'code', type: 'root' }]);
    activate(makeContext());
    expect(RepoDiscoveryService.discoverRepos).toHaveBeenLastCalledWith(['/notes', '/code']);
    const panel = { dispose: vi.fn() };
    await H.serializer!.deserializeWebviewPanel(panel, undefined);
    const { MainPanel } = await import('../panels/MainPanel');
    expect(MainPanel.revive).toHaveBeenLastCalledWith(panel, expect.anything(), '/code');
  });

  it('closes a restored graph tab when git is missing', async () => {
    H.workspaceFolders = [{ uri: { fsPath: '/repo' } }];
    H.gitAvailable = false;
    activate(makeContext());
    const panel = { dispose: vi.fn() };
    await H.serializer!.deserializeWebviewPanel(panel, undefined);
    expect(panel.dispose).toHaveBeenCalled();
  });

  it('closes a restored graph tab when no folder is open', async () => {
    H.workspaceFolders = undefined;
    activate(makeContext());
    const panel = { dispose: vi.fn() };
    await H.serializer!.deserializeWebviewPanel(panel, undefined);
    expect(panel.dispose).toHaveBeenCalled();
  });
});
