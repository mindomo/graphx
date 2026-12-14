import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  executed: [] as unknown[][],
  clipboard: '',
}));

vi.mock('vscode', () => {
  class EventEmitter<T> {
    private listeners: Array<(arg: T) => void> = [];
    event = (cb: (arg: T) => void) => { this.listeners.push(cb); return { dispose: () => {} }; };
    fire = (arg: T) => { this.listeners.forEach(l => l(arg)); };
    dispose = () => { this.listeners = []; };
  }
  const uri = (p: string) => ({ fsPath: p, path: p, toString: () => p });
  return {
    EventEmitter,
    Uri: { file: uri, joinPath: (base: { path: string }, ...parts: string[]) => uri([base.path, ...parts].join('/')) },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d, inspect: () => undefined }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    window: { activeColorTheme: { kind: 2 }, onDidChangeActiveColorTheme: () => ({ dispose() {} }) },
    extensions: { all: [] },
    commands: { executeCommand: (...args: unknown[]) => { H.executed.push(args); return Promise.resolve(); } },
    env: { clipboard: { writeText: async (text: string) => { H.clipboard = text; } } },
  };
});

vi.mock('../../panels/webview-support', () => ({
  baseResourceRoots: () => [],
  webviewHtml: (_w: unknown, _u: unknown, bundle: string) => `<html>${bundle}</html>`,
  readTreeSettings: () => ({ indent: 8, renderIndentGuides: 'onHover' }),
  colorThemeKind: () => 'dark',
  loadWebviewIconTheme: async () => null,
}));

import { BranchesWebview } from '../branches-webview';
import type { GitService } from '../../git/git-service';

const flush = () => new Promise(r => setTimeout(r, 0));

function fakeGit(branches: unknown[] = [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h', upstream: 'origin/main' }]) {
  return {
    branches: vi.fn(async () => branches),
    remotes: vi.fn(async () => [{ name: 'origin', fetchUrl: 'f', pushUrl: 'p' }]),
    tags: vi.fn(async () => [{ name: 'v2' }, { name: 'v1' }]),
    worktreeList: vi.fn(async () => [
      { path: '/repo', hash: 'h', branch: 'main', detached: false, locked: false, prunable: false, isMain: true },
      { path: '/wt', hash: 'h2', branch: 'topic', detached: false, locked: false, prunable: false, isMain: false },
      { path: '/wt2', hash: 'h3', branch: '', detached: true, locked: false, prunable: false, isMain: false },
    ]),
  } as unknown as GitService & Record<string, ReturnType<typeof vi.fn>>;
}

function fakeView() {
  let onMessage: (m: unknown) => void = () => {};
  let onVisibility: () => void = () => {};
  let onDispose: () => void = () => {};
  const posted: Array<{ type: string; payload?: unknown }> = [];
  const view = {
    title: 'Branches',
    description: undefined as string | undefined,
    visible: true,
    webview: {
      options: {},
      html: '',
      postMessage: async (m: { type: string; payload?: unknown }) => { posted.push(m); return true; },
      onDidReceiveMessage: (cb: (m: unknown) => void) => { onMessage = cb; return { dispose() {} }; },
    },
    onDidChangeVisibility: (cb: () => void) => { onVisibility = cb; return { dispose() {} }; },
    onDidDispose: (cb: () => void) => { onDispose = cb; return { dispose() {} }; },
  };
  return {
    view,
    posted,
    send: (m: unknown) => onMessage(m),
    setVisible: (v: boolean) => { view.visible = v; onVisibility(); },
    dispose: () => onDispose(),
    ofType: (type: string) => posted.filter(m => m.type === type),
  };
}

const extUri = { fsPath: '/ext', path: '/ext' } as never;

beforeEach(() => { H.executed = []; });

describe('BranchesWebview', () => {
  it('loads the branches bundle and sends branches, settings and comparison once ready', async () => {
    const git = fakeGit();
    const p = new BranchesWebview(extUri, git);
    await p.prefetch();
    p.setDescription('repo');
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    expect(v.view.webview.html).toBe('<html>branches</html>');
    expect(v.view.description).toBe('repo');
    expect(v.posted).toEqual([]); // nothing before the page is ready
    v.send({ type: 'ready' });
    await flush();
    expect(v.ofType('setTreeSettings')).toHaveLength(1);
    expect(v.ofType('setFileIconTheme')).toHaveLength(1);
    expect(v.ofType('branches')[0].payload).toMatchObject({ branches: [{ name: 'main' }], remotes: [{ name: 'origin' }] });
    expect(v.ofType('compare')).toEqual([{ type: 'compare', payload: null }]);
    expect(git.branches).toHaveBeenCalledTimes(1); // the prefetched data is reused
    expect(H.executed).toContainEqual(['setContext', 'graphx.currentBranchHasUpstream', true]);
  });

  it('sends who each branch is attributed to after the branches, again only when it changed', async () => {
    const git = fakeGit();
    let creators = { 'refs/heads/main': { name: 'Ann', email: 'ann@x', date: 1, source: 'tip' } };
    (git as unknown as Record<string, unknown>).branchCreators = vi.fn(async () => creators);
    const p = new BranchesWebview(extUri, git);
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    await flush();
    expect(v.ofType('setAvatarMode')).toEqual([{ type: 'setAvatarMode', payload: { mode: 'online' } }]);
    expect(v.ofType('branchCreators').at(-1)).toEqual({ type: 'branchCreators', payload: { creators } });
    const sent = v.ofType('branchCreators').length;

    await p.refresh();
    await flush();
    expect(v.ofType('branchCreators')).toHaveLength(sent);
    creators = { 'refs/heads/main': { name: 'Bob', email: 'bob@x', date: 2, source: 'first' } };
    await p.refresh();
    await flush();
    expect(v.ofType('branchCreators').at(-1)).toEqual({ type: 'branchCreators', payload: { creators } });
  });

  it('sends the linked worktrees\' branches with the branches', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    expect(v.ofType('branches')[0].payload).toMatchObject({ worktrees: { topic: '/wt' } });
    expect(Object.keys((v.ofType('branches')[0].payload as { worktrees: object }).worktrees)).toEqual(['topic']);
  });

  it('sends every worktree and which one this repository is; another one\'s branches, the main one\'s included', async () => {
    const git = Object.assign(fakeGit(), { rootPath: '/wt' });
    const p = new BranchesWebview(extUri, git);
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    const payload = v.ofType('branches')[0].payload as { worktrees: object; worktreeList: Array<{ path: string }>; hereWorktree: string };
    expect(payload.worktreeList.map(w => w.path)).toEqual(['/repo', '/wt', '/wt2']);
    expect(payload.hereWorktree).toBe('/wt');
    expect(payload.worktrees).toEqual({ main: '/repo' });
    expect(v.ofType('branches')[0].payload).toMatchObject({ tags: ['v2', 'v1'] });
  });

  it('opens the page’s compare picker only when it is shown and loaded', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    expect(p.openComparePicker('main')).toBe(false); // no view
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    expect(p.openComparePicker('main')).toBe(false); // not loaded
    v.send({ type: 'ready' });
    await flush();
    expect(p.openComparePicker('main')).toBe(true);
    expect(v.ofType('pickCompare')).toEqual([{ type: 'pickCompare', payload: { base: 'main' } }]);
    v.setVisible(false);
    expect(p.openComparePicker('main')).toBe(false);
  });

  it('passes the sidebar graph\'s lane colours on, again to a re-created page, and forgets them on a repo switch', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    expect(v.ofType('laneColors')).toEqual([{ type: 'laneColors', payload: { colors: {} } }]);
    p.setLaneColors({ main: '#63b0f4' });
    p.setLaneColors({ main: '#63b0f4' }); // unchanged: not sent again
    expect(v.ofType('laneColors')).toHaveLength(2);
    expect(v.ofType('laneColors')[1].payload).toEqual({ colors: { main: '#63b0f4' } });

    const v2 = fakeView();
    p.resolveWebviewView(v2.view as never);
    v2.send({ type: 'ready' });
    await flush();
    expect(v2.ofType('laneColors')).toEqual([{ type: 'laneColors', payload: { colors: { main: '#63b0f4' } } }]);

    p.setGitService(fakeGit());
    expect(v2.ofType('laneColors').at(-1)!.payload).toEqual({ colors: {} });
  });

  it('a refresh with the same branches (a background build) sends nothing; a change is sent', async () => {
    const git = fakeGit();
    const p = new BranchesWebview(extUri, git);
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    expect(v.ofType('branches')).toHaveLength(1);
    await p.refresh();
    await p.refresh();
    expect(v.ofType('branches')).toHaveLength(1);
    vi.mocked(git.branches).mockResolvedValueOnce([{ name: 'main', current: true, ahead: 1, behind: 0, hash: 'h2', upstream: 'origin/main' }] as never);
    await p.refresh();
    expect(v.ofType('branches')).toHaveLength(2);
  });

  it('the same line counts again are not re-sent', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    p.setCompare({ id: 1, title: 't', files: [{ path: 'x', status: 'M' }], error: null, viewMode: 'tree' });
    p.setCompareLineStats(1, { x: { additions: 1, deletions: 0 } });
    p.setCompareLineStats(1, { x: { additions: 1, deletions: 0 } });
    expect(v.ofType('compareLineStats')).toHaveLength(1);
    p.setCompareLineStats(1, { x: { additions: 2, deletions: 0 } });
    expect(v.ofType('compareLineStats')).toHaveLength(2);
  });

  it('a gone upstream counts as none (Publish instead of Push)', async () => {
    const p = new BranchesWebview(extUri, fakeGit([{ name: 'x', current: true, ahead: 0, behind: 0, hash: 'h', upstream: 'origin/x', upstreamGone: true }]));
    await p.refresh();
    expect(H.executed).toContainEqual(['setContext', 'graphx.currentBranchHasUpstream', false]);
  });

  it('shows the load error only when nothing was loaded before', async () => {
    const git = fakeGit();
    vi.mocked(git.branches).mockRejectedValueOnce(new Error('boom'));
    const p = new BranchesWebview(extUri, git);
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    expect(v.ofType('branches').at(-1)!.payload).toMatchObject({ branches: [], error: 'boom' });
  });

  it('turns the page’s requests into commands, and remembers the selected branch', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'selectBranch', payload: { name: 'main' } });
    expect(p.selectedBranch).toBe('main');
    v.send({ type: 'selectBranch', payload: null });
    expect(p.selectedBranch).toBeNull();
    v.send({ type: 'showRefInGraph', payload: { hash: 'abc' } });
    expect(H.executed).toContainEqual(['graphx.showRefInGraph', { hash: 'abc' }]);
    v.send({ type: 'openRemoteInBrowser', payload: { name: 'origin' } });
    expect(H.executed).toContainEqual(['graphx.openRemoteInBrowser', { remote: { name: 'origin' } }]);

    const handlers = { openDiff: vi.fn(), openFile: vi.fn(), start: vi.fn() };
    p.setCompareHandlers(handlers);
    v.send({ type: 'openCompareDiff', payload: { path: 'a.ts', oldPath: 'o.ts' } });
    v.send({ type: 'openCompareFile', payload: { path: 'a.ts' } });
    v.send({ type: 'compareRefs', payload: { base: 'main', compare: 'origin/main' } });
    v.send({ type: 'compareRefs', payload: { base: 'main' } });
    expect(handlers.openDiff).toHaveBeenCalledWith('a.ts', 'o.ts');
    expect(handlers.openFile).toHaveBeenCalledWith('a.ts');
    expect(handlers.start.mock.calls).toEqual([['main', 'origin/main']]);
  });

  it('sends the comparison, its line counts and the followed diff, dropping stale ones', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'ready' });
    await flush();
    const state = { id: 1, title: 'a <> b', files: [{ path: 'x', status: 'M' }], error: null, viewMode: 'tree' as const };
    p.setCompare(state);
    p.setCompareLineStats(2, { x: null }); // another comparison's
    p.setCompareLineStats(1, { x: { additions: 1, deletions: 0 } });
    p.showCompareActiveDiff(1, 'x');
    p.showCompareActiveDiff(1, 'x'); // unchanged: not re-sent
    expect(v.ofType('compare').at(-1)!.payload).toEqual(state);
    expect(v.ofType('compareLineStats')).toEqual([{ type: 'compareLineStats', payload: { id: 1, stats: { x: { additions: 1, deletions: 0 } } } }]);
    expect(v.ofType('compareActiveDiff')).toHaveLength(1);

    // A view re-created (moved, or its webview reloaded) gets it all again.
    const v2 = fakeView();
    p.resolveWebviewView(v2.view as never);
    v2.send({ type: 'ready' });
    await flush();
    expect(v2.ofType('compare').at(-1)!.payload).toEqual(state);
    expect(v2.ofType('compareLineStats')).toHaveLength(1);
    expect(v2.ofType('compareActiveDiff')).toHaveLength(1);

    // A new comparison forgets the old counts.
    p.setCompare({ ...state, id: 2 });
    const v3 = fakeView();
    p.resolveWebviewView(v3.view as never);
    v3.send({ type: 'ready' });
    await flush();
    expect(v3.ofType('compareLineStats')).toHaveLength(0);
  });

  it('runs the right-click menu’s commands with the tree items’ argument shape, and only those', () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'runCommand', payload: { command: 'checkoutBranch', branch: { name: 'dev' } } });
    v.send({ type: 'runCommand', payload: { command: 'deleteRemoteBranch', branch: { name: 'origin/x', remote: 'origin' } } });
    v.send({ type: 'runCommand', payload: { command: 'removeRemote', remote: { name: 'origin' } } });
    v.send({ type: 'runCommand', payload: { command: 'createBranch' } });
    v.send({ type: 'runCommand', payload: { command: 'workbench.action.quit' } });
    v.send({ type: 'runCommand', payload: { command: 'openWorktree', worktree: { path: '/wt', branch: '' } } });
    v.send({ type: 'runCommand', payload: { command: 'removeWorktreeInGraphView', worktree: { path: '/wt', branch: 'topic' } } });
    v.send({ type: 'runCommand', payload: { command: 'addWorktreeInGraphView' } });
    expect(H.executed).toEqual([
      ['graphx.checkoutBranch', { branch: { name: 'dev' } }],
      ['graphx.deleteRemoteBranch', { branch: { name: 'origin/x', remote: 'origin' } }],
      ['graphx.removeRemote', { remote: { name: 'origin' } }],
      ['graphx.createBranch', undefined],
      ['graphx.openWorktree', { worktree: { path: '/wt', branch: '' } }],
      ['graphx.removeWorktreeInGraphView', { worktree: { path: '/wt', branch: 'topic' } }],
      ['graphx.addWorktreeInGraphView', undefined],
    ]);
  });

  it('copies to the clipboard, and leads the comparison row’s Back and view toggle to their commands', () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    v.send({ type: 'copyToClipboard', payload: { text: 'feature/x' } });
    expect(H.clipboard).toBe('feature/x');
    v.send({ type: 'compareBack' });
    v.send({ type: 'setCompareViewMode', payload: { mode: 'list' } });
    v.send({ type: 'setCompareViewMode', payload: { mode: 'tree' } });
    expect(H.executed).toEqual([['graphx.compareBack'], ['graphx.changesViewAsList'], ['graphx.changesViewAsTree']]);
  });

  it('reports visibility', () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    const seen: boolean[] = [];
    p.onDidChangeVisibility(x => seen.push(x));
    expect(p.visible).toBe(true);
    v.setVisible(false);
    expect(seen).toEqual([false]);
    v.dispose();
    expect(p.visible).toBe(false);
    expect(() => p.dispose()).not.toThrow();
  });

  it('reports itself shown when VS Code creates it (Show Branches View), and again when re-created after a hide', () => {
    const p = new BranchesWebview(extUri, fakeGit());
    const seen: boolean[] = [];
    p.onDidChangeVisibility(x => seen.push(x));
    const v = fakeView();
    p.resolveWebviewView(v.view as never);
    expect(seen).toEqual([true]);
    v.dispose(); // Hide Branches View (removeView)
    p.resolveWebviewView(fakeView().view as never);
    expect(seen).toEqual([true, false, true]);
  });

  it('switching repos forgets the selection and reloads', async () => {
    const p = new BranchesWebview(extUri, fakeGit());
    await p.refresh();
    p.selectedBranch = 'main';
    const other = fakeGit([{ name: 'dev', current: true, ahead: 0, behind: 0, hash: 'd' }]);
    p.setGitService(other);
    expect(p.selectedBranch).toBeNull();
    await p.prefetch();
    expect(other.branches).toHaveBeenCalled();
  });
});
