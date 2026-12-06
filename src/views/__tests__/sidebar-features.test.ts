import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  commands: {} as Record<string, (...args: unknown[]) => unknown>,
  views: {} as Record<string, {
    visible: boolean; message?: string; description?: string;
    fireVisible(v: boolean): void; provider: { getChildren(el?: unknown): unknown[] };
  }>,
  executed: [] as unknown[][],
  globalState: new Map<string, unknown>(),
  openRefDiff: vi.fn(async () => {}),
  openFileAtRef: vi.fn(async () => true),
}));

vi.mock('vscode', () => {
  class TreeItem {
    constructor(public label: string, public collapsibleState: number) {}
  }
  class ThemeIcon { static File = new ThemeIcon('file'); static Folder = new ThemeIcon('folder'); constructor(public id: string) {} }
  class EventEmitter {
    private listeners: Array<(arg: unknown) => void> = [];
    event = (cb: (arg: unknown) => void) => { this.listeners.push(cb); return { dispose: () => {} }; };
    fire = (arg?: unknown) => { this.listeners.forEach(l => l(arg)); };
    dispose = () => { this.listeners = []; };
  }
  const uri = (p: string) => ({ scheme: 'file', path: p, query: '', with(c: object) { return { ...this, ...c }; } });
  return {
    TreeItem, ThemeIcon, EventEmitter,
    ThemeColor: class { constructor(public id: string) {} },
    FileDecoration: class {},
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    QuickPickItemKind: { Separator: -1 },
    Uri: { file: uri },
    l10n: { t: (s: string, ...args: unknown[]) => args.length ? `${s}(${args.join(',')})` : s },
    window: {
      createTreeView: (id: string, opts: { treeDataProvider: { getChildren(el?: unknown): unknown[] } }) => {
        const listeners: Array<(e: { visible: boolean }) => void> = [];
        const view = {
          visible: true,
          message: undefined as string | undefined,
          description: undefined as string | undefined,
          provider: opts.treeDataProvider,
          onDidChangeVisibility: (cb: (e: { visible: boolean }) => void) => { listeners.push(cb); return { dispose() {} }; },
          fireVisible(v: boolean) { view.visible = v; listeners.forEach(l => l({ visible: v })); },
          dispose() {},
        };
        H.views[id] = view;
        return view;
      },
      registerFileDecorationProvider: () => ({ dispose() {} }),
      showErrorMessage: vi.fn(),
      showWarningMessage: vi.fn(),
      createQuickPick: vi.fn(),
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => { H.commands[id] = cb; return { dispose() {} }; },
      executeCommand: (...args: unknown[]) => { H.executed.push(args); return Promise.resolve(); },
    },
  };
});

vi.mock('../../panels/MainPanel', () => ({
  MainPanel: class {
    static sidebarView: unknown = undefined;
    static revealInGraph = vi.fn();
    static onCompareRequested: unknown = null;
  },
}));

vi.mock('../../services/diff-opener', () => ({
  openRefDiff: H.openRefDiff,
  openFileAtRef: H.openFileAtRef,
}));

import { registerSidebarFeatures, compareLabel } from '../sidebar-features';
import { MainPanel } from '../../panels/MainPanel';
import type { GitService } from '../../git/git-service';
import type { CompareResult } from '../../git/types';

function fakeGit(over: Record<string, unknown> = {}) {
  return {
    showCommitFiles: vi.fn(async () => [{ path: 'src/a.ts', status: 'M' }]),
    resolveDiffBaseRef: vi.fn(async () => 'parent-sha'),
    branches: vi.fn(async () => [{ name: 'feature', current: true, ahead: 0, behind: 0, hash: 'f' }, { name: 'main', current: false, ahead: 0, behind: 0, hash: 'm' }]),
    tags: vi.fn(async () => []),
    defaultBranch: vi.fn(async () => 'main'),
    compareRefs: vi.fn(async (base: string, compare: string, mode: string): Promise<CompareResult> => ({
      base, compare, mode: mode as CompareResult['mode'], mergeBase: 'mb', leftRef: mode === 'three-dot' ? 'mb' : base, rightRef: compare,
      files: [{ path: 'x.ts', status: 'A' }], ahead: 1, behind: 0, aheadCommits: [], behindCommits: [],
    })),
    ...over,
  } as unknown as GitService & Record<string, ReturnType<typeof vi.fn>>;
}

function setup(git = fakeGit()) {
  const context = {
    subscriptions: [] as Array<{ dispose(): void }>,
    extensionUri: { fsPath: '/ext' },
    globalState: { get: (k: string, d: unknown) => H.globalState.get(k) ?? d, update: async (k: string, v: unknown) => { H.globalState.set(k, v); } },
  };
  const features = registerSidebarFeatures({ context: context as never, getRepoPath: () => '/repo', getGitService: () => git });
  return { features, git, context, compare: H.views['gitGraphPlus.compare'] };
}

beforeEach(() => {
  H.commands = {};
  H.views = {};
  H.executed = [];
  H.globalState.clear();
  H.openRefDiff.mockClear();
  H.openFileAtRef.mockClear();
  vi.mocked(MainPanel.revealInGraph).mockClear();
  (MainPanel as unknown as { sidebarView: unknown }).sidebarView = undefined;
});

describe('compareLabel', () => {
  it('uses three dots for since-split and two for the tip diff', () => {
    expect(compareLabel('main', 'feature', 'three-dot')).toBe('main...feature');
    expect(compareLabel('main', 'feature', 'two-dot')).toBe('main..feature');
  });
});

describe('views', () => {
  it("adds only the Compare tree (a commit's files are shown in the graph view itself)", () => {
    setup();
    expect(Object.keys(H.views)).toEqual(['gitGraphPlus.compare']);
  });
});

describe('Compare view', () => {
  it('compares an item with the current branch, since the split by default', async () => {
    const { git, compare } = setup();
    await H.commands['gitGraphPlus.compareWithCurrent']({ branch: { name: 'main' } });
    expect(git.compareRefs).toHaveBeenCalledWith('feature', 'main', 'three-dot');
    expect(compare.description).toBe('feature...main');
    expect(compare.message).toBe('compareModeThreeDot(main,feature)');
    expect(H.executed).toContainEqual(['gitGraphPlus.compare.focus']);
    expect(H.executed).toContainEqual(['setContext', 'gitGraphPlus.compareActive', true]);
    const roots = compare.provider.getChildren().map((n: unknown) => (n as { label: string }).label);
    expect(roots).toEqual(['compareOnlyOnOne(1,main)', 'compareOnlyOn(0,feature)', 'filesChangedOne']);
  });

  it('switches to the tip diff, swaps sides and clears', async () => {
    const { git, compare } = setup();
    await H.commands['gitGraphPlus.compareWithCurrent']({ tag: { name: 'v1' } });
    await H.commands['gitGraphPlus.compareShowTipDiff']();
    expect(git.compareRefs).toHaveBeenLastCalledWith('feature', 'v1', 'two-dot');
    expect(H.executed).toContainEqual(['setContext', 'gitGraphPlus.compareMode', 'two-dot']);
    expect(compare.description).toBe('feature..v1');

    await H.commands['gitGraphPlus.compareSwap']();
    expect(git.compareRefs).toHaveBeenLastCalledWith('v1', 'feature', 'two-dot');

    H.commands['gitGraphPlus.compareClear']();
    expect(compare.provider.getChildren()).toEqual([]);
    expect(compare.description).toBeUndefined();
    expect(H.executed).toContainEqual(['setContext', 'gitGraphPlus.compareActive', false]);
  });

  it('opens a compared file between the diffed sides', async () => {
    const { git, compare } = setup();
    await H.commands['gitGraphPlus.compareWithCurrent']({ branch: { name: 'main' } });
    const filesGroup = compare.provider.getChildren()[2];
    const file = compare.provider.getChildren(filesGroup)[0];
    await H.commands['gitGraphPlus.openChange'](file);
    expect(git.resolveDiffBaseRef).not.toHaveBeenCalled();
    expect(H.openRefDiff).toHaveBeenCalledWith(git, expect.objectContaining({ file: 'x.ts', leftRef: 'mb', rightRef: 'main', title: 'x.ts (feature...main)' }));
  });

  it('shows git\'s complaint (e.g. no common ancestor) as the view message', async () => {
    const git = fakeGit({ compareRefs: vi.fn(async () => { throw new Error('main and island have no common ancestor'); }) });
    const { compare } = setup(git);
    await H.commands['gitGraphPlus.compareWithCurrent']({ branch: { name: 'island' } });
    expect(compare.message).toBe('main and island have no common ancestor');
    expect(compare.provider.getChildren()).toEqual([]);
  });

  it('runs a comparison a graph asks for, defaulting the base to the current branch', async () => {
    const { git } = setup();
    await (MainPanel.onCompareRequested as (r: unknown) => Promise<void>)({ repoPath: '/repo', git, compare: 'origin/main' });
    expect(git.compareRefs).toHaveBeenCalledWith('feature', 'origin/main', 'three-dot');
  });

  it("shows a listed commit's files in the visible sidebar graph, else reveals it in the editor graph", async () => {
    const { git, compare } = setup();
    await H.commands['gitGraphPlus.compareWithCurrent']({ branch: { name: 'main' } });
    const node = { commit: { hash: 'h'.repeat(40), abbreviatedHash: 'hhhhhhh', subject: 's' }, changeSet: { repoPath: '/repo', git } };
    H.commands['gitGraphPlus.showChangedCommit'](node);
    expect(MainPanel.revealInGraph).toHaveBeenCalledWith({ fsPath: '/ext' }, '/repo', 'h'.repeat(40));

    const sidebar = { isVisible: () => true, getRepoPath: () => '/repo', revealCommit: vi.fn() };
    (MainPanel as unknown as { sidebarView: unknown }).sidebarView = sidebar;
    H.commands['gitGraphPlus.showChangedCommit'](node);
    expect(sidebar.revealCommit).toHaveBeenCalledWith('h'.repeat(40), true);
    void compare;
  });

  it('remembers the list/tree choice', () => {
    setup();
    H.commands['gitGraphPlus.changesViewAsList']();
    expect(H.globalState.get('gitGraphPlus.changesViewMode')).toBe('list');
    expect(H.executed).toContainEqual(['setContext', 'gitGraphPlus.changesViewMode', 'list']);
  });

  it('a repo switch drops a comparison from the old repo', async () => {
    const { compare, features } = setup();
    await H.commands['gitGraphPlus.compareWithCurrent']({ branch: { name: 'main' } });
    features.onRepoChanged('/other');
    expect(compare.provider.getChildren()).toEqual([]);
  });
});
