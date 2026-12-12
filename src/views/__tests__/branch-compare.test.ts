import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  commands: {} as Record<string, (...args: unknown[]) => unknown>,
  executed: [] as unknown[][],
  globalState: new Map<string, unknown>(),
  openRefDiff: vi.fn(async () => {}),
  openFileAtRef: vi.fn(async () => true),
  /** What the next quick pick resolves to. */
  pick: undefined as string | undefined,
  pickTitles: [] as string[],
  pickItems: [] as Array<{ label: string; kind?: number; ref?: string }>,
  tabListeners: [] as Array<() => void>,
  activeInput: undefined as unknown,
}));

vi.mock('vscode', () => {
  class ThemeIcon { constructor(public id: string) {} }
  const uri = (p: string) => ({ scheme: 'file', path: p, query: '', with(c: object) { return { ...this, ...c }; } });
  class TabInputTextDiff { constructor(public original: unknown, public modified: unknown) {} }
  return {
    ThemeIcon, TabInputTextDiff,
    QuickPickItemKind: { Separator: -1 },
    Uri: { file: uri },
    l10n: { t: (s: string, ...args: unknown[]) => args.length ? `${s}(${args.join(',')})` : s },
    window: {
      tabGroups: {
        get activeTabGroup() { return { activeTab: H.activeInput ? { input: H.activeInput } : undefined }; },
        onDidChangeTabs: (cb: () => void) => { H.tabListeners.push(cb); return { dispose() {} }; },
      },
      showErrorMessage: vi.fn(),
      showWarningMessage: vi.fn(),
      createQuickPick: () => {
        const accept: Array<() => void> = [];
        const qp = {
          title: '', placeholder: '', items: [] as Array<{ ref?: string }>, value: '', matchOnDescription: false,
          selectedItems: [] as Array<{ ref?: string }>, activeItems: [] as Array<{ ref?: string }>,
          onDidAccept: (cb: () => void) => { accept.push(cb); },
          onDidHide: (_cb: () => void) => {},
          show() {
            H.pickTitles.push(qp.title);
            H.pickItems = qp.items as typeof H.pickItems;
            qp.value = H.pick ?? '';
            accept.forEach(cb => cb());
          },
          dispose() {},
        };
        return qp;
      },
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => { H.commands[id] = cb; return { dispose() {} }; },
      executeCommand: (...args: unknown[]) => { H.executed.push(args); return Promise.resolve(); },
    },
  };
});

vi.mock('../../panels/MainPanel', () => ({
  MainPanel: class {
    static onCompareRequested: unknown = null;
  },
}));

vi.mock('../../services/diff-opener', () => ({
  openRefDiff: H.openRefDiff,
  openFileAtRef: H.openFileAtRef,
  abbrevRef: async (_g: unknown, r: string) => r,
  toGitDiffUri: async () => ({}),
  workingTreeDiffUri: async () => ({}),
}));

import { registerBranchCompare, compareTitle } from '../branch-compare';
import type { BranchesWebview, CompareHandlers } from '../branches-webview';
import type { CompareViewState } from '@shared/protocol/messages';
import { MainPanel } from '../../panels/MainPanel';
import { changeNavigator } from '../../services/change-navigator';
import type { GitService } from '../../git/git-service';

const flush = () => new Promise(r => setTimeout(r, 0));

function fakeGit(over: Record<string, unknown> = {}) {
  return {
    branches: vi.fn(async () => [
      { name: 'feature', current: true, ahead: 0, behind: 0, hash: 'f' },
      { name: 'main', current: false, ahead: 0, behind: 0, hash: 'm' },
    ]),
    tags: vi.fn(async () => []),
    remotes: vi.fn(async () => []),
    diffFiles: vi.fn(async () => [{ path: 'src/a.ts', status: 'M' }, { path: 'b.ts', status: 'A' }]),
    diffNumstat: vi.fn(async () => ({ 'src/a.ts': { additions: 12, deletions: 3 }, 'b.ts': null })),
    resolveCommits: vi.fn(async (refs: string[]) => refs.map(r => `sha-${r}`)),
    ...over,
  } as unknown as GitService & Record<string, ReturnType<typeof vi.fn>>;
}

/** Stands in for the Branches webview: records what Compare Branches shows in it. */
function fakeBranches() {
  const visibility: Array<(v: boolean) => void> = [];
  const b = {
    visible: true,
    selectedBranch: null as string | null,
    compare: null as CompareViewState | null,
    lineStats: null as { id: number; stats: Record<string, unknown> } | null,
    handlers: null as CompareHandlers | null,
    /** What the view's own picker was opened for; `pickerShows`: whether it can show one. */
    pickerBase: null as string | null,
    pickerShows: true,
    openComparePicker(base: string) { if (!b.pickerShows) return false; b.pickerBase = base; return true; },
    setCompare(state: CompareViewState | null) { b.compare = state; },
    setCompareLineStats(id: number, stats: Record<string, unknown>) { if (b.compare?.id === id) b.lineStats = { id, stats }; },
    showCompareActiveDiff: vi.fn((_id: number, _path: string) => {}),
    setCompareHandlers(h: CompareHandlers | null) { b.handlers = h; },
    onDidChangeVisibility(cb: (v: boolean) => void) { visibility.push(cb); return { dispose() {} }; },
    fireVisible(v: boolean) { b.visible = v; visibility.forEach(cb => cb(v)); },
  };
  return b;
}

function setup(git = fakeGit()) {
  const context = {
    subscriptions: [] as Array<{ dispose(): void }>,
    globalState: { get: (k: string, d: unknown) => H.globalState.get(k) ?? d, update: async (k: string, v: unknown) => { H.globalState.set(k, v); } },
  };
  const branches = fakeBranches();
  const compare = registerBranchCompare({
    context: context as never, branches: branches as unknown as BranchesWebview, getRepoPath: () => '/repo', getGitService: () => git,
  });
  const paths = () => branches.compare?.files?.map(f => f.path);
  return { git, branches, compare, paths, context };
}

beforeEach(() => {
  H.commands = {};
  H.executed = [];
  H.globalState.clear();
  H.openRefDiff.mockClear();
  H.openFileAtRef.mockClear();
  H.pick = undefined;
  H.pickTitles = [];
  H.tabListeners = [];
  H.activeInput = undefined;
});

describe('Compare Branches in the Branches view', () => {
  it('names the comparison `base <> compare`', () => {
    expect(compareTitle('main', 'feature')).toBe('main <> feature');
  });

  it('compares the branch a context menu was opened on with the one picked next', async () => {
    const { git, branches, compare, paths } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ webviewSection: 'branch', branch: { name: 'feature' } });
    expect(H.pickTitles).toEqual(['comparePickCompareTitle(feature)']);
    expect(git.diffFiles).toHaveBeenCalledWith('feature', 'main');
    expect(branches.compare).toMatchObject({ title: 'feature <> main', error: null, viewMode: 'tree' });
    expect(compare.active).toBe(true);
    expect(H.executed).toContainEqual(['setContext', 'graphx.branchCompareActive', true]);
    expect(paths()).toEqual(['src/a.ts', 'b.ts']);
  });

  it('shows "Comparing…" (no files yet) while a new comparison loads', async () => {
    let release!: (v: unknown) => void;
    const git = fakeGit({ diffFiles: vi.fn(() => new Promise(r => { release = r; })) });
    const { branches } = setup(git);
    H.pick = 'main';
    const started = H.commands['graphx.compareRefs']({ branch: { name: 'feature' } }) as Promise<void>;
    await vi.waitFor(() => expect(branches.compare).not.toBeNull());
    expect(branches.compare!.files).toBeNull();
    release([{ path: 'x.ts', status: 'M' }]);
    await started;
    expect(branches.compare!.files).toEqual([{ path: 'x.ts', status: 'M' }]);
  });

  it('sends the lines added/removed per file once counted, for the same comparison', async () => {
    const { git, branches } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    expect(git.diffNumstat).toHaveBeenCalledWith('feature', 'main');
    await vi.waitFor(() => expect(branches.lineStats).toEqual({
      id: branches.compare!.id,
      stats: { 'src/a.ts': { additions: 12, deletions: 3 }, 'b.ts': null },
    }));
  });

  it('the toolbar button starts from the branch selected in the view, else the current one', async () => {
    const { git, branches } = setup();
    H.pick = 'feature';
    branches.selectedBranch = 'main';
    await H.commands['graphx.compareRefs']();
    expect(git.diffFiles).toHaveBeenLastCalledWith('main', 'feature');

    H.commands['graphx.compareBack']();
    branches.selectedBranch = null;
    H.pick = 'main';
    await H.commands['graphx.compareRefs']();
    expect(git.diffFiles).toHaveBeenLastCalledWith('feature', 'main');
  });

  it('the view’s toolbar opens the view’s own picker from the selected branch; the pair it sends back is compared', async () => {
    const { git, branches } = setup();
    branches.selectedBranch = 'main';
    await H.commands['graphx.compareRefsInView']();
    expect(branches.pickerBase).toBe('main');
    expect(H.pickTitles).toEqual([]); // no quick pick
    branches.handlers!.start('main', 'v1.0');
    await vi.waitFor(() => expect(git.diffFiles).toHaveBeenLastCalledWith('main', 'v1.0'));
    expect(branches.compare).toMatchObject({ title: 'main <> v1.0' });
  });

  it('the view’s toolbar falls back to the quick pick when the view can’t show its picker', async () => {
    const { git, branches } = setup();
    branches.pickerShows = false;
    H.pick = 'main';
    // The fallback goes through the command, as the palette's does.
    H.executed = [];
    await H.commands['graphx.compareRefsInView']();
    expect(H.executed).toContainEqual(['graphx.compareRefs', undefined]);
    await H.commands['graphx.compareRefs']();
    expect(git.diffFiles).toHaveBeenLastCalledWith('feature', 'main');
  });

  it('lists local branches, then each remote’s branches under its name, then tags', async () => {
    const git = fakeGit({
      branches: vi.fn(async () => [
        { name: 'feature', current: true, hash: 'f' },
        { name: 'main', current: false, hash: 'm' },
        { name: 'origin', remote: 'origin', hash: 'm' },
        { name: 'origin/main', remote: 'origin', hash: 'm' },
        { name: 'origin/dev', remote: 'origin', hash: 'd' },
        { name: 'upstream/main', remote: 'upstream', hash: 'u' },
      ]),
      tags: vi.fn(async () => [{ name: 'v1' }]),
    });
    setup(git);
    H.pick = undefined;
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    expect(H.pickItems.map(i => (i.kind === -1 ? `-- ${i.label}` : i.label))).toEqual([
      '-- compareRefLocalBranches', 'main',
      '-- origin', 'origin/main', 'origin/dev',
      '-- upstream', 'upstream/main',
      '-- compareRefTags', 'v1',
    ]);
  });

  it('does nothing when the pick is dismissed', async () => {
    const { git, compare, branches } = setup();
    H.pick = undefined;
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    expect(git.diffFiles).not.toHaveBeenCalled();
    expect(compare.active).toBe(false);
    expect(branches.compare).toBeNull();
  });

  it('Back returns to the branches', async () => {
    const { branches, compare } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    H.commands['graphx.compareBack']();
    expect(branches.compare).toBeNull();
    expect(compare.active).toBe(false);
    expect(H.executed).toContainEqual(['setContext', 'graphx.branchCompareActive', false]);
  });

  it('switches between tree and list, remembering the choice', async () => {
    const { branches } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    H.commands['graphx.changesViewAsList']();
    expect(branches.compare!.viewMode).toBe('list');
    expect(H.globalState.get('graphx.changesViewMode')).toBe('list');
    expect(H.executed).toContainEqual(['setContext', 'graphx.changesViewMode', 'list']);
    H.commands['graphx.changesViewAsTree']();
    expect(branches.compare!.viewMode).toBe('tree');
  });

  it('starts in the remembered view mode', async () => {
    H.globalState.set('graphx.changesViewMode', 'list');
    const { branches } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    expect(branches.compare!.viewMode).toBe('list');
  });

  it('opens a file as the diff between the two branches, or the file itself', async () => {
    const { git, branches } = setup();
    const remember = vi.spyOn(changeNavigator, 'remember');
    try {
      H.pick = 'main';
      await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
      branches.handlers!.openDiff('b.ts');
      await vi.waitFor(() => expect(H.openRefDiff).toHaveBeenCalledWith(git, expect.objectContaining({ file: 'b.ts', leftRef: 'feature', rightRef: 'main', title: 'b.ts (feature ↔ main)' })));
      expect(remember).toHaveBeenCalled();

      H.openRefDiff.mockClear();
      branches.handlers!.openDiff('src/a.ts', 'src/old.ts');
      await vi.waitFor(() => expect(H.openRefDiff).toHaveBeenCalledWith(git, expect.objectContaining({ file: 'src/a.ts', oldPath: 'src/old.ts' })));

      branches.handlers!.openFile('src/a.ts');
      await vi.waitFor(() => expect(H.openFileAtRef).toHaveBeenCalledWith(git, '/repo', 'src/a.ts', 'main'));
    } finally {
      remember.mockRestore();
    }
  });

  it('shows git\'s error in the view', async () => {
    const { branches } = setup(fakeGit({ diffFiles: vi.fn(async () => { throw new Error('bad revision'); }) }));
    H.pick = 'nope';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    expect(branches.compare).toMatchObject({ files: null, error: 'bad revision' });
  });

  it('compares a remote branch or tag with the current branch, and takes requests from the graph', async () => {
    const { git } = setup();
    await H.commands['graphx.compareWithCurrent']({ tag: { name: 'v1' } });
    expect(git.diffFiles).toHaveBeenLastCalledWith('feature', 'v1');
    await (MainPanel.onCompareRequested as (r: unknown) => Promise<void>)({ repoPath: '/repo', git, compare: 'origin/main' });
    expect(git.diffFiles).toHaveBeenLastCalledWith('feature', 'origin/main');
    expect(H.executed).toContainEqual(['graphx.branches.focus']);
  });

  it('selects the file whose diff comes to the front (Next/Previous Change, tab switches)', async () => {
    const vscode = await import('vscode');
    const gitUri = (p: string, ref: string) => ({ scheme: 'git', query: JSON.stringify({ path: p, ref }) });
    const diff = (left: string, lref: string, right: string, rref: string) =>
      new (vscode as unknown as { TabInputTextDiff: new (a: unknown, b: unknown) => unknown }).TabInputTextDiff(gitUri(left, lref), gitUri(right, rref));
    const { branches } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    const id = branches.compare!.id;

    H.activeInput = diff('/repo/SRC/a.ts', 'feature', '/repo/SRC/a.ts', 'main');
    H.tabListeners.forEach(l => l());
    expect(branches.showCompareActiveDiff).toHaveBeenLastCalledWith(id, 'src/a.ts');

    // A file deleted on the compare side: the right is the empty tree.
    H.activeInput = diff('/repo/b.ts', 'feature', '/repo/b.ts', '4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    H.tabListeners.forEach(l => l());
    expect(branches.showCompareActiveDiff).toHaveBeenLastCalledWith(id, 'b.ts');

    // Diffs from elsewhere (another commit, a file outside the comparison) are left alone.
    branches.showCompareActiveDiff.mockClear();
    H.activeInput = diff('/repo/src/a.ts', 'abc~1', '/repo/src/a.ts', 'abc');
    H.tabListeners.forEach(l => l());
    H.activeInput = diff('/repo/other.ts', 'feature', '/repo/other.ts', 'main');
    H.tabListeners.forEach(l => l());
    expect(branches.showCompareActiveDiff).not.toHaveBeenCalled();

    // Hidden: nothing; shown again: catches up.
    branches.fireVisible(false);
    H.activeInput = diff('/repo/src/a.ts', 'feature', '/repo/src/a.ts', 'main');
    H.tabListeners.forEach(l => l());
    expect(branches.showCompareActiveDiff).not.toHaveBeenCalled();
    branches.fireVisible(true);
    expect(branches.showCompareActiveDiff).toHaveBeenLastCalledWith(id, 'src/a.ts');
  });

  it('a refresh with neither tip moved (a background build writing files) changes nothing', async () => {
    const { git, compare, branches } = setup();
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    await flush();
    const shown: Array<CompareViewState | null> = [];
    const setCompare = branches.setCompare;
    branches.setCompare = s => { shown.push(s); setCompare(s); };
    for (let i = 0; i < 5; i++) await compare.refresh();
    await flush();
    expect(git.diffFiles).toHaveBeenCalledTimes(1);
    expect(git.diffNumstat).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([]);
    expect(branches.lineStats?.stats).toEqual({ 'src/a.ts': { additions: 12, deletions: 3 }, 'b.ts': null });
  });

  it('a refresh after a tip moved lists the files again under the same comparison, never back to "Comparing…"', async () => {
    let tip = 'm1';
    const git = fakeGit({ resolveCommits: vi.fn(async () => ['f', tip]) });
    const { compare, branches } = setup(git);
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    await flush();
    const id = branches.compare!.id;
    const shown: Array<CompareViewState | null> = [];
    const setCompare = branches.setCompare;
    branches.setCompare = s => { shown.push(s); setCompare(s); };

    // Same files: nothing re-sent, the counts are refreshed in place.
    tip = 'm2';
    await compare.refresh();
    await flush();
    expect(git.diffFiles).toHaveBeenCalledTimes(2);
    expect(shown).toEqual([]);
    expect(git.diffNumstat).toHaveBeenCalledTimes(2);

    // Other files: shown, with the same id (selection, folders and counts stay until the new ones come).
    tip = 'm3';
    vi.mocked(git.diffFiles).mockResolvedValueOnce([{ path: 'src/a.ts', status: 'M' }]);
    await compare.refresh();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ id, files: [{ path: 'src/a.ts' }] });
  });

  it('drops line counts of a listing a newer one replaced', async () => {
    let tip = 'm1';
    let releaseFirst!: (v: unknown) => void;
    const git = fakeGit({ resolveCommits: vi.fn(async () => ['f', tip]) });
    vi.mocked(git.diffNumstat)
      .mockImplementationOnce(() => new Promise(r => { releaseFirst = r as (v: unknown) => void; }))
      .mockResolvedValueOnce({ 'src/a.ts': { additions: 1, deletions: 1 } });
    const { compare, branches } = setup(git);
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    tip = 'm2';
    await compare.refresh();
    await flush();
    releaseFirst({ 'src/a.ts': { additions: 99, deletions: 99 } });
    await flush();
    expect(branches.lineStats?.stats).toEqual({ 'src/a.ts': { additions: 1, deletions: 1 } });
  });

  it('a refresh keeps the list meanwhile; a repo switch ends the comparison', async () => {
    const { git, compare, branches } = setup(fakeGit({ resolveCommits: vi.fn(async () => { throw new Error('no rev-parse'); }) }));
    H.pick = 'main';
    await H.commands['graphx.compareRefs']({ branch: { name: 'feature' } });
    const shown: Array<CompareViewState | null> = [];
    const setCompare = branches.setCompare;
    branches.setCompare = s => { shown.push(s); setCompare(s); };
    await compare.refresh();
    expect(git.diffFiles).toHaveBeenCalledTimes(2); // tips unknown: listed again
    expect(shown.every(s => s?.files)).toBe(true); // never went back to "Comparing…"
    compare.onRepoChanged('/repo');
    expect(compare.active).toBe(true);
    compare.onRepoChanged('/other');
    await flush();
    expect(compare.active).toBe(false);
    expect(branches.compare).toBeNull();
  });

  it('unhooks from the graph and the view on dispose', () => {
    const { context, branches } = setup();
    expect(MainPanel.onCompareRequested).not.toBeNull();
    context.subscriptions.forEach(d => d.dispose());
    expect(MainPanel.onCompareRequested).toBeNull();
    expect(branches.handlers).toBeNull();
  });
});
