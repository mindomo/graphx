import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import BranchesApp from '../BranchesApp.svelte';

function postMsg(type: string, payload?: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
}
const posted = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload?: unknown });

const br = (name: string, over: Record<string, unknown> = {}) => ({ name, hash: `h-${name}`, current: false, ahead: 0, behind: 0, ...over });

async function load(branches = [
  br('main'),
  br('feature/login', { current: true, ahead: 2, behind: 1, upstream: 'origin/feature/login' }),
  br('origin/main', { remote: 'origin' }),
], remotes = [{ name: 'origin', fetchUrl: 'https://example.test/r.git', pushUrl: 'https://example.test/r.git' }]) {
  const view = render(BranchesApp);
  postMsg('branches', { branches, remotes });
  await tick();
  return view;
}

const rowLabels = (c: HTMLElement) => [...c.querySelectorAll('.branch-row')].map(r => r.querySelector('.label')?.textContent?.trim() ?? r.textContent?.trim());
const row = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`.branch-row[data-id="${id}"]`)!;
/** Right-click an element; returns whether VS Code's own menu was kept away. */
async function rightClick(el: Element) {
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 });
  el.dispatchEvent(ev);
  await tick();
  return ev.defaultPrevented;
}
const menuLabels = () => [...document.querySelectorAll('.context-menu .menu-item')].map(b => b.textContent?.trim());
const menuItem = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.context-menu .menu-item')].find(b => b.textContent?.trim() === label)!;
const commands = () => posted().filter(m => m.type === 'runCommand').map(m => m.payload);

beforeEach(() => { globalThis.__postedMessages = []; });
afterEach(() => cleanup());

describe('BranchesApp', () => {
  it('says it is ready, then shows Loading until the branches come', async () => {
    const { container } = render(BranchesApp);
    expect(posted()).toContainEqual({ type: 'ready' });
    expect(container.textContent).toContain('Loading');
    postMsg('branches', { branches: [br('main')], remotes: [] });
    await tick();
    expect(row(container, 'local/b:main')).not.toBeNull();
  });

  it('shows Local open (with the current branch’s folder opened) and remotes closed', async () => {
    const { container } = await load();
    await tick();
    const ids = [...container.querySelectorAll('.branch-row')].map(r => r.getAttribute('data-id'));
    expect(ids).toEqual(['local', 'local/b:main', 'local/f:feature', 'local/b:feature/login', 'remote:origin']);
    const current = row(container, 'local/b:feature/login');
    expect(current.classList.contains('current')).toBe(true);
    expect(current.textContent).toContain('↑2');
    expect(current.textContent).toContain('↓1');
  });

  describe('rows like the sidebar graph picker', () => {
    const iconOf = (el: HTMLElement) => el.querySelector<HTMLElement>('.row-icon')!;

    it('colours each branch icon with its lane colour from the sidebar graph, worktree branches green', async () => {
      const { container } = render(BranchesApp);
      postMsg('branches', {
        branches: [br('main'), br('topic'), br('feature/login', { current: true }), br('origin/main', { remote: 'origin' })],
        remotes: [{ name: 'origin', fetchUrl: '', pushUrl: '' }],
        worktrees: { topic: '/wt' },
      });
      postMsg('laneColors', { colors: { main: '#63b0f4', 'origin/main': '#73d13d', topic: '#ff7a45' } });
      await tick();
      await fireEvent.click(row(container, 'remote:origin'));

      expect(iconOf(row(container, 'local/b:main')).style.color).toBe('#63b0f4');
      expect(iconOf(row(container, 'local/b:main')).classList.contains('codicon-git-branch')).toBe(true);
      const topic = row(container, 'local/b:topic');
      expect(iconOf(topic).classList.contains('codicon-worktree')).toBe(true);
      expect(iconOf(topic).style.color).toBe('#4caf50');
      expect(topic.querySelector('.description')?.textContent).toBe('/wt');
      const remote = row(container, 'remote:origin/b:origin/main');
      expect(iconOf(remote).classList.contains('codicon-cloud')).toBe(true);
      expect(iconOf(remote).style.color).toBe('#73d13d');
      // Not in the sidebar graph: the text colour.
      const current = row(container, 'local/b:feature/login');
      expect(iconOf(current).classList.contains('codicon-check')).toBe(true);
      expect(iconOf(current).style.color).toBe('');
    });

    it('shows current / upstream as sub text and ↑/↓ as coloured counts', async () => {
      const { container } = await load();
      const current = row(container, 'local/b:feature/login');
      expect(current.querySelector('.description')?.textContent).toBe('current');
      expect(current.querySelector('.count.ahead')?.textContent).toBe('↑2');
      expect(current.querySelector('.count.behind')?.textContent).toBe('↓1');
      postMsg('branches', {
        branches: [br('main', { current: true, upstream: 'origin/main' }), br('origin/main', { remote: 'origin' })],
        remotes: [{ name: 'origin', fetchUrl: '', pushUrl: '' }],
      });
      await tick();
      await fireEvent.click(row(container, 'remote:origin'));
      expect(row(container, 'remote:origin/b:origin/main').querySelector('.description')?.textContent).toBe('upstream');
    });

    it('marks a local branch whose upstream was deleted on the remote', async () => {
      const { container } = await load([
        br('main', { current: true, upstream: 'origin/main', upstreamGone: false }),
        br('old', { upstream: 'origin/old', upstreamGone: true }),
        br('never-pushed'),
      ]);
      const mark = (name: string) => row(container, `local/b:${name}`).querySelector('.upstream-gone');
      expect(mark('old')?.getAttribute('aria-label')).toBe('Upstream origin/old was deleted on the remote');
      expect(mark('main')).toBeNull();
      expect(mark('never-pushed')).toBeNull();
    });

    it('a ⇄ button compares a branch with the current one (none on the current branch)', async () => {
      const { container } = await load();
      expect(row(container, 'local/b:feature/login').querySelector('.row-action')).toBeNull();
      await fireEvent.click(row(container, 'local/b:main').querySelector('.row-action')!);
      expect(commands()).toEqual([{ command: 'compareWithCurrent', branch: { name: 'main' } }]);
      expect(posted().some(m => m.type === 'showRefInGraph')).toBe(false);
    });
  });

  describe('right-click menu', () => {
    it('a local branch: checkout, merge, rename, compare, copy, delete, each running its command', async () => {
      const { container } = await load();
      expect(await rightClick(row(container, 'local/b:main'))).toBe(true);
      expect(menuLabels()).toEqual([
        'Checkout', "Merge into 'feature/login'", 'Rename Branch',
        'Compare with…', 'Compare with feature/login',
        'Copy Branch Name',
        'Delete Branch',
      ]);
      await fireEvent.click(menuItem('Checkout'));
      expect(document.querySelector('.context-menu')).toBeNull();
      await rightClick(row(container, 'local/b:main'));
      await fireEvent.click(menuItem("Merge into 'feature/login'"));
      await rightClick(row(container, 'local/b:main'));
      await fireEvent.click(menuItem('Delete Branch'));
      await rightClick(row(container, 'local/b:main'));
      await fireEvent.click(menuItem('Compare with feature/login'));
      expect(commands()).toEqual([
        { command: 'checkoutBranch', branch: { name: 'main' } },
        { command: 'mergeBranch', branch: { name: 'main' } },
        { command: 'deleteBranch', branch: { name: 'main' } },
        { command: 'compareWithCurrent', branch: { name: 'main' } },
      ]);
      await rightClick(row(container, 'local/b:main'));
      await fireEvent.click(menuItem('Copy Branch Name'));
      expect(posted()).toContainEqual({ type: 'copyToClipboard', payload: { text: 'main' } });
    });

    it('the current branch: no checkout, merge or delete; diverged, so no fast-forward', async () => {
      const { container } = await load();
      await rightClick(row(container, 'local/b:feature/login'));
      expect(menuLabels()).toEqual(["Can't Fast-Forward: Diverged from 'origin/feature/login'", 'Rename Branch', 'Compare with…', 'Copy Branch Name']);
      await fireEvent.click(menuItem('Compare with…'));
      expect(commands()).toEqual([]);
      expect(document.querySelector('.picker-title')?.textContent).toBe('Compare feature/login with…');
    });

    it('a remote branch and a remote', async () => {
      const { container } = await load();
      await rightClick(row(container, 'remote:origin'));
      expect(menuLabels()).toEqual(['Open in Browser', 'Manage Remotes', 'Remove Remote']);
      await fireEvent.click(menuItem('Remove Remote'));
      await fireEvent.click(row(container, 'remote:origin'));
      await rightClick(row(container, 'remote:origin/b:origin/main'));
      expect(menuLabels()).toEqual([
        'Checkout', "Merge into 'feature/login'", 'Compare with…', 'Compare with feature/login', 'Copy Branch Name', 'Delete Remote Branch',
      ]);
      await fireEvent.click(menuItem('Checkout'));
      await rightClick(row(container, 'remote:origin/b:origin/main'));
      await fireEvent.click(menuItem('Delete Remote Branch'));
      expect(commands()).toEqual([
        { command: 'removeRemote', remote: { name: 'origin' } },
        { command: 'checkoutRemoteBranch', branch: { name: 'origin/main', remote: 'origin' } },
        { command: 'deleteRemoteBranch', branch: { name: 'origin/main', remote: 'origin' } },
      ]);
    });

    it('Local offers Create Branch; a folder and the empty space show no menu (and not VS Code’s either)', async () => {
      const { container } = await load();
      await rightClick(row(container, 'local'));
      expect(menuLabels()).toEqual(['Create Branch…']);
      await fireEvent.click(menuItem('Create Branch…'));
      expect(commands()).toEqual([{ command: 'createBranch' }]);
      expect(await rightClick(row(container, 'local/f:feature'))).toBe(true);
      expect(document.querySelector('.context-menu')).toBeNull();
      expect(await rightClick(container.querySelector('.branches-app')!)).toBe(true);
      expect(document.querySelector('.context-menu')).toBeNull();
    });

    it('opens from the keyboard on the focused row, and Escape closes it', async () => {
      const { container } = await load();
      const list = container.querySelector<HTMLElement>('.virtual-rows')!;
      await fireEvent.keyDown(list, { key: 'ArrowDown' });
      await fireEvent.keyDown(list, { key: 'ArrowDown' }); // main
      await fireEvent.keyDown(list, { key: 'F10', shiftKey: true });
      expect(menuLabels()[0]).toBe('Checkout');
      await fireEvent.keyDown(window, { key: 'Escape' });
      expect(document.querySelector('.context-menu')).toBeNull();
      await fireEvent.keyDown(list, { key: 'ContextMenu' });
      expect(menuLabels()[0]).toBe('Checkout');
    });
  });

  it('a click on a branch selects it and shows it in the graph; on a group, opens or closes it', async () => {
    const { container } = await load();
    await fireEvent.click(row(container, 'local/b:main'));
    expect(posted()).toContainEqual({ type: 'selectBranch', payload: { name: 'main' } });
    expect(posted()).toContainEqual({ type: 'showRefInGraph', payload: { hash: 'h-main' } });
    expect(row(container, 'local/b:main').getAttribute('aria-selected')).toBe('true');

    await fireEvent.click(row(container, 'local'));
    expect(posted()).toContainEqual({ type: 'selectBranch', payload: null });
    expect(container.querySelectorAll('.branch-row')).toHaveLength(2); // Local, origin
  });

  it('right-clicking a row selects it (Compare Branches starts from it) without showing it in the graph', async () => {
    const { container } = await load();
    globalThis.__postedMessages = [];
    await fireEvent.contextMenu(row(container, 'local/b:main'));
    expect(posted()).toEqual([{ type: 'selectBranch', payload: { name: 'main' } }]);
    expect(row(container, 'local/b:main').getAttribute('aria-selected')).toBe('true');
  });

  it('moves with the keyboard', async () => {
    const { container } = await load();
    const list = container.querySelector<HTMLElement>('.virtual-rows')!;
    await fireEvent.keyDown(list, { key: 'ArrowDown' }); // Local
    await fireEvent.keyDown(list, { key: 'ArrowDown' }); // main
    await fireEvent.keyDown(list, { key: 'Enter' });
    expect(posted()).toContainEqual({ type: 'showRefInGraph', payload: { hash: 'h-main' } });
    await fireEvent.keyDown(list, { key: 'ArrowLeft' }); // → Local
    await fireEvent.keyDown(list, { key: 'ArrowLeft' }); // close Local
    expect(container.querySelectorAll('.branch-row')).toHaveLength(2);
    await fireEvent.keyDown(list, { key: 'End' });
    await fireEvent.keyDown(list, { key: 'ArrowRight' }); // open origin
    expect(row(container, 'remote:origin/b:origin/main')).not.toBeNull();
  });

  it('opens a remote in the browser from its row button', async () => {
    const { container } = await load();
    await fireEvent.click(row(container, 'remote:origin').querySelector('.row-action')!);
    expect(posted()).toContainEqual({ type: 'openRemoteInBrowser', payload: { name: 'origin' } });
  });

  it('shows a load error', async () => {
    const { container } = render(BranchesApp);
    postMsg('branches', { branches: [], remotes: [], error: 'not a git repository' });
    await tick();
    expect(container.textContent).toContain('not a git repository');
  });

  describe('Compare Branches', () => {
    const files = [{ path: 'src/a.ts', status: 'M' }, { path: 'b.ts', status: 'R', oldPath: 'old-b.ts' }];

    it('shows Comparing…, then the files in place of the branches, and back', async () => {
      const { container } = await load();
      postMsg('compare', { id: 1, title: 'main <> feature', files: null, error: null, viewMode: 'tree' });
      await tick();
      expect(container.querySelector('.branch-row')).toBeNull();
      expect(container.textContent).toContain('Comparing');
      expect(container.querySelector('.back-row')?.textContent?.trim()).toBe('main <> feature');
      postMsg('compare', { id: 1, title: 'main <> feature', files, error: null, viewMode: 'tree' });
      await tick();
      expect(container.querySelector('[data-path="src/a.ts"]')).not.toBeNull();
      postMsg('compare', null);
      await tick();
      expect(container.querySelector('.branch-row')).not.toBeNull();
    });

    it('says when there are no differences, and shows git’s error', async () => {
      const { container } = await load();
      postMsg('compare', { id: 2, title: 't', files: [], error: null, viewMode: 'tree' });
      await tick();
      expect(container.textContent).toContain('No files differ');
      postMsg('compare', { id: 3, title: 't', files: null, error: 'bad revision', viewMode: 'tree' });
      await tick();
      expect(container.textContent).toContain('bad revision');
    });

    it('the ← row and Escape lead back; the toggle switches tree and list', async () => {
      const { container } = await load();
      postMsg('compare', { id: 6, title: 'main <> feature', files, error: null, viewMode: 'tree' });
      await tick();
      await fireEvent.click(container.querySelector('.back-row')!);
      await fireEvent.keyDown(window, { key: 'Escape' });
      expect(posted().filter(m => m.type === 'compareBack')).toHaveLength(2);
      await fireEvent.click(container.querySelector('.compare-header .icon-btn')!);
      expect(posted()).toContainEqual({ type: 'setCompareViewMode', payload: { mode: 'list' } });

      // Escape only closes a menu that is open, and does nothing among the branches.
      await rightClick(container.querySelector('[data-path="b.ts"]')!);
      globalThis.__postedMessages = [];
      await fireEvent.keyDown(document.querySelector('.context-menu')!, { key: 'Escape' });
      expect(document.querySelector('.context-menu')).toBeNull();
      expect(posted()).toEqual([]);
      postMsg('compare', null);
      await tick();
      await fireEvent.keyDown(window, { key: 'Escape' });
      expect(posted()).toEqual([]);
    });

    it('opens diffs and files, also from a file’s right-click menu', async () => {
      const { container } = await load();
      postMsg('compare', { id: 4, title: 't', files, error: null, viewMode: 'list' });
      await tick();
      const renamed = container.querySelector<HTMLElement>('[data-path="b.ts"]')!;
      await fireEvent.click(renamed.querySelector('.row-main')!);
      expect(posted()).toContainEqual({ type: 'openCompareDiff', payload: { path: 'b.ts', oldPath: 'old-b.ts' } });
      await fireEvent.click(renamed.querySelector('.row-action')!);
      expect(posted()).toContainEqual({ type: 'openCompareFile', payload: { path: 'b.ts' } });

      globalThis.__postedMessages = [];
      expect(await rightClick(renamed)).toBe(true);
      expect(menuLabels()).toEqual(['Open Changes', 'Open File', 'Copy Relative Path']);
      await fireEvent.click(menuItem('Open Changes'));
      await rightClick(renamed);
      await fireEvent.click(menuItem('Open File'));
      await rightClick(renamed);
      await fireEvent.click(menuItem('Copy Relative Path'));
      expect(posted()).toEqual([
        { type: 'openCompareDiff', payload: { path: 'b.ts', oldPath: 'old-b.ts' } },
        { type: 'openCompareFile', payload: { path: 'b.ts' } },
        { type: 'copyToClipboard', payload: { text: 'b.ts' } },
      ]);
    });

    it('shows line counts and follows the diff in front, for the current comparison only', async () => {
      const { container } = await load();
      postMsg('compare', { id: 5, title: 't', files, error: null, viewMode: 'list' });
      postMsg('compareLineStats', { id: 4, stats: { 'src/a.ts': { additions: 99, deletions: 0 } } });
      await tick();
      expect(container.querySelector('.line-stats')).toBeNull();
      postMsg('compareLineStats', { id: 5, stats: { 'src/a.ts': { additions: 7, deletions: 2 }, 'b.ts': null } });
      await tick();
      expect(container.querySelector('[data-path="src/a.ts"] .lines-added')?.textContent).toBe('+7');

      postMsg('compareLineStats', { id: 5, stats: { 'src/a.ts': { additions: 0, deletions: 3 }, 'b.ts': { additions: 0, deletions: 0 } } });
      await tick();
      expect(container.querySelector('[data-path="src/a.ts"] .lines-added')).toBeNull();
      expect(container.querySelector('[data-path="src/a.ts"] .lines-removed')?.textContent).toBe('-3');
      expect(container.querySelector('[data-path="b.ts"] .line-stats')).toBeNull();

      postMsg('compareActiveDiff', { id: 4, path: 'b.ts' });
      await tick();
      expect(container.querySelector('[data-path="b.ts"]')!.getAttribute('aria-selected')).toBe('false');
      postMsg('compareActiveDiff', { id: 5, path: 'b.ts' });
      await waitFor(() => expect(container.querySelector('[data-path="b.ts"]')!.getAttribute('aria-selected')).toBe('true'));
    });
  });

  describe('Compare with…: the branch picker over the view', () => {
    const pickerRows = () => [...document.querySelectorAll('.picker-row .row-label')].map(e => e.textContent);
    const groups = () => [...document.querySelectorAll('.picker-group .group-label')].map(e => e.textContent);
    const compares = () => posted().filter(m => m.type === 'compareRefs').map(m => m.payload);
    async function loadWithTags() {
      const view = await load();
      postMsg('branches', {
        branches: [br('main'), br('feature/login', { current: true, upstream: 'origin/feature/login' }), br('origin/main', { remote: 'origin' }), br('origin/feature/login', { remote: 'origin' })],
        remotes: [{ name: 'origin', fetchUrl: '', pushUrl: '' }],
        tags: ['v2.0', 'v1.0'],
      });
      postMsg('laneColors', { colors: { main: '#63b0f4' } });
      await tick();
      return view;
    }

    it('a branch’s Compare with… opens it without the branch itself; a pick is compared with it', async () => {
      const { container } = await loadWithTags();
      await rightClick(row(container, 'local/b:main'));
      await fireEvent.click(menuItem('Compare with…'));
      expect(commands()).toEqual([]); // not the quick pick
      expect(document.querySelector('.picker-title')?.textContent).toBe('Compare main with…');
      expect(document.activeElement).toBe(document.querySelector('.picker-filter input'));
      expect(groups()).toEqual(['Local', 'origin', 'Tags']);
      expect(pickerRows()).toEqual(['feature/login']); // remotes and tags start folded
      expect(document.querySelector<HTMLElement>('.picker-row .row-icon')!.classList.contains('codicon-check')).toBe(true);

      await fireEvent.input(document.querySelector('.picker-filter input')!, { target: { value: 'v1' } });
      expect(pickerRows()).toEqual(['v1.0']);
      await fireEvent.keyDown(document.querySelector('.picker-filter input')!, { key: 'Enter' });
      expect(compares()).toEqual([{ base: 'main', compare: 'v1.0' }]);
      expect(document.querySelector('.picker')).toBeNull();
    });

    it('opens from the toolbar (pickCompare), shows remote branches as named, and closes on Escape or a press outside', async () => {
      const { container } = await loadWithTags();
      postMsg('pickCompare', { base: 'feature/login' });
      await tick();
      expect(pickerRows()).toEqual(['main']);
      await fireEvent.click([...document.querySelectorAll('.picker-group')].find(g => g.textContent?.includes('origin'))!);
      expect(pickerRows()).toEqual(['main', 'origin/main', 'origin/feature/login']);
      expect([...document.querySelectorAll('.picker-row')].find(r => r.textContent?.includes('origin/feature/login'))!.querySelector('.row-sub')!.textContent).toBe('upstream');
      await fireEvent.click([...document.querySelectorAll('.picker-row')].find(r => r.textContent?.includes('origin/main'))!, { detail: 1 });
      expect(compares()).toEqual([{ base: 'feature/login', compare: 'origin/main' }]);

      postMsg('pickCompare', { base: 'main' });
      await tick();
      await fireEvent.keyDown(document.querySelector('.picker-filter input')!, { key: 'Escape' });
      expect(document.querySelector('.picker')).toBeNull();
      postMsg('pickCompare', { base: 'main' });
      await tick();
      await fireEvent.pointerDown(container.querySelector('.branch-row')!);
      expect(document.querySelector('.picker')).toBeNull();
      expect(compares()).toHaveLength(1);
    });

    it('a typed commit that matches nothing is compared on Enter', async () => {
      await loadWithTags();
      postMsg('pickCompare', { base: 'main' });
      await tick();
      const input = document.querySelector<HTMLInputElement>('.picker-filter input')!;
      await fireEvent.input(input, { target: { value: 'abc1234' } });
      expect(document.querySelector('.picker-empty')?.textContent).toBe('Press Enter to compare with "abc1234".');
      await fireEvent.keyDown(input, { key: 'Enter' });
      expect(compares()).toEqual([{ base: 'main', compare: 'abc1234' }]);
    });

    it('closes when a comparison shows', async () => {
      await loadWithTags();
      postMsg('pickCompare', { base: 'main' });
      await tick();
      postMsg('compare', { id: 1, title: 'main <> x', files: null, error: null, viewMode: 'tree' });
      await tick();
      expect(document.querySelector('.picker')).toBeNull();
      postMsg('pickCompare', { base: 'main' }); // not over a comparison
      await tick();
      expect(document.querySelector('.picker')).toBeNull();
    });
  });

  describe('worktrees, like the sidebar graph picker', () => {
    const wt = (path: string, over: Record<string, unknown> = {}) =>
      ({ path, hash: `${path.length}abcdef0123456789`, branch: '', detached: false, locked: false, prunable: false, isMain: false, ...over });
    const list = [
      wt('/src/repo', { isMain: true, branch: 'main' }),
      wt('/src/repo-topic', { branch: 'topic' }),
      wt('/src/repo-fix', { detached: true, hash: '1234567890abcdef' }),
      wt('/gone/old', { branch: 'old', prunable: true }),
    ];
    async function loadWorktrees(worktreeList = list, hereWorktree: string | undefined = '/src/repo') {
      const view = render(BranchesApp);
      postMsg('branches', { branches: [br('main', { current: true }), br('topic')], remotes: [], worktrees: { topic: '/src/repo-topic' }, worktreeList, hereWorktree });
      await tick();
      return view;
    }
    const W = (path: string) => `worktrees/w:${path}`;

    it('lists them first, by folder name, with what each has checked out, then Add and Prune', async () => {
      const { container } = await loadWorktrees();
      expect(rowLabels(container).slice(0, 7)).toEqual(['Worktrees', 'repo', 'repo-topic', 'repo-fix', 'old', 'Add Worktree...', 'Prune Missing Worktrees']);
      expect(rowLabels(container)[7]).toBe('Local');
      const here = row(container, W('/src/repo'));
      expect(here.classList.contains('current')).toBe(true);
      expect(here.querySelector('.description')?.textContent).toBe('main · this window');
      expect(here.querySelector('.codicon-home')).not.toBeNull();
      expect(here.querySelector('.row-action')).toBeNull(); // nothing to open
      const topic = row(container, W('/src/repo-topic'));
      expect(topic.querySelector('.description')?.textContent).toBe('topic');
      expect(topic.querySelector<HTMLElement>('.row-icon')!.style.color).toBe('#4caf50');
      expect(row(container, W('/src/repo-fix')).querySelector('.description')?.textContent).toBe('detached at 1234567');
      const gone = row(container, W('/gone/old'));
      expect(gone.querySelector('.description')?.textContent).toBe('old · folder missing');
      expect(gone.querySelector('.codicon-warning')).not.toBeNull();
      expect(gone.querySelector('.row-action')).toBeNull();
    });

    it('none without linked worktrees', async () => {
      const { container } = await loadWorktrees([list[0]]);
      expect(row(container, 'worktrees')).toBeNull();
      expect(rowLabels(container)[0]).toBe('Local');
    });

    it('a click shows its commit in the graph, a double-click or the window button opens it', async () => {
      const { container } = await loadWorktrees();
      const topic = row(container, W('/src/repo-topic'));
      await fireEvent.click(topic, { detail: 1 });
      expect(posted()).toContainEqual({ type: 'showRefInGraph', payload: { hash: list[1].hash } });
      expect(posted()).toContainEqual({ type: 'selectBranch', payload: null });
      await fireEvent.click(topic, { detail: 2 });
      await fireEvent.click(topic.querySelector('.row-action')!);
      const open = { command: 'openWorktree', worktree: { path: '/src/repo-topic', branch: '' } };
      expect(commands()).toEqual([open, open]);
      // This window's own: nothing to open.
      await fireEvent.click(row(container, W('/src/repo')), { detail: 2 });
      expect(commands()).toHaveLength(2);
    });

    it('Add Worktree and Prune rows run their commands', async () => {
      const { container } = await loadWorktrees();
      await fireEvent.click(row(container, 'worktrees/a:add'));
      await fireEvent.click(row(container, 'worktrees/a:prune'));
      expect(commands()).toEqual([{ command: 'addWorktreeInGraphView' }, { command: 'pruneWorktrees' }]);
    });

    it('right-click: open, reveal, copy, remove (never this window’s nor the main one), prune a missing one', async () => {
      const { container } = await loadWorktrees(list, '/src/repo-topic');
      await rightClick(row(container, W('/src/repo-fix')));
      expect(menuLabels()).toEqual(['Open in New Window', 'Open in File Explorer', 'Copy Path', 'Remove Worktree...']);
      await fireEvent.click(menuItem('Open in File Explorer'));
      await rightClick(row(container, W('/src/repo-fix')));
      await fireEvent.click(menuItem('Remove Worktree...'));
      await rightClick(row(container, W('/src/repo-fix')));
      await fireEvent.click(menuItem('Copy Path'));
      expect(posted()).toContainEqual({ type: 'copyToClipboard', payload: { text: '/src/repo-fix' } });

      await rightClick(row(container, W('/src/repo')));
      expect(menuLabels()).toEqual(['Open in New Window', 'Open in File Explorer', 'Copy Path']);
      await fireEvent.click(menuItem('Open in New Window'));
      await rightClick(row(container, W('/src/repo-topic')));
      expect(menuItem('Open in New Window').disabled).toBe(true);
      expect(menuLabels()).not.toContain('Remove Worktree...');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await rightClick(row(container, W('/gone/old')));
      expect(menuLabels()).toEqual(['Open in New Window', 'Open in File Explorer', 'Copy Path', 'Prune Missing Worktrees']);
      await fireEvent.click(menuItem('Prune Missing Worktrees'));

      await rightClick(row(container, 'worktrees'));
      expect(menuLabels()).toEqual(['Add Worktree...', 'Prune Missing Worktrees']);
      await fireEvent.click(menuItem('Add Worktree...'));
      expect(commands()).toEqual([
        { command: 'openWorktreeInFileExplorer', worktree: { path: '/src/repo-fix', branch: '' } },
        { command: 'removeWorktreeInGraphView', worktree: { path: '/src/repo-fix', branch: '' } },
        { command: 'openWorktree', worktree: { path: '/src/repo', branch: '' } },
        { command: 'pruneWorktrees' },
        { command: 'addWorktreeInGraphView' },
      ]);
    });

    it('Ctrl+Enter opens the focused worktree; the group folds like the others', async () => {
      const { container } = await loadWorktrees();
      const rowsEl = container.querySelector<HTMLElement>('.virtual-rows')!;
      await fireEvent.keyDown(rowsEl, { key: 'ArrowDown' }); // Worktrees
      await fireEvent.keyDown(rowsEl, { key: 'ArrowDown' }); // repo
      await fireEvent.keyDown(rowsEl, { key: 'ArrowDown' }); // repo-topic
      await fireEvent.keyDown(rowsEl, { key: 'Enter', ctrlKey: true });
      expect(commands()).toEqual([{ command: 'openWorktree', worktree: { path: '/src/repo-topic', branch: '' } }]);
      await fireEvent.click(row(container, 'worktrees'));
      expect(row(container, W('/src/repo'))).toBeNull();
    });
  });

  it('keeps hundreds of branches to the rows in view', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => br(`topic/b${String(i).padStart(4, '0')}`));
    const { container } = await load([br('main', { current: true }), ...many], []);
    await fireEvent.click(row(container, 'local/f:topic'));
    expect(container.querySelector<HTMLElement>('.virtual-spacer')!.style.height).toBe(`${3003 * 22}px`);
    expect(container.querySelectorAll('.branch-row').length).toBeLessThan(100);
    expect(rowLabels(container).length).toBeGreaterThan(10);
  });

  describe('who each branch is attributed to', () => {
    it('shows the pushed creators as pictures on branch rows, none while avatars are off', async () => {
      const { container } = await load();
      postMsg('setAvatarMode', { mode: 'local' });
      postMsg('branchCreators', { creators: {
        'refs/heads/main': { name: 'Ann Lee', email: 'ann@x.com', date: 1700000000, source: 'tip' },
        'refs/heads/feature/login': { name: 'Bob', email: 'bob@x.com', date: 1700000000, source: 'first' },
      } });
      await tick();
      const author = (id: string) => row(container, id).querySelector('.branch-author');
      expect(author('local/b:main')!.getAttribute('aria-label')).toMatch(/^Last commit by Ann Lee/);
      expect(author('local/b:main')!.textContent).toBe('AL');
      expect(author('local/b:feature/login')!.getAttribute('aria-label')).toMatch(/^Started by Bob/);
      expect(author('local')).toBeNull();
      // Last in the row, after the counts and the hover button, so the pictures line up on the right.
      expect(row(container, 'local/b:feature/login').lastElementChild!.classList.contains('branch-author')).toBe(true);
      expect(row(container, 'local/b:main').lastElementChild!.classList.contains('branch-author')).toBe(true);

      postMsg('setAvatarMode', { mode: 'off' });
      await tick();
      expect(author('local/b:main')).toBeNull();
      postMsg('setAvatarMode', { mode: 'online' });
    });

    it('asks the extension for the pictures it shows', async () => {
      await load();
      postMsg('setAvatarMode', { mode: 'online' });
      postMsg('branchCreators', { creators: { 'refs/heads/main': { name: 'Zed', email: 'zed@x.com', date: 1, source: 'tip' } } });
      await tick();
      await Promise.resolve();
      expect(posted().some(m => m.type === 'getAvatars' && (m.payload as { emails: string[] }).emails.includes('zed@x.com'))).toBe(true);
    });
  });
});
