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

    it('the current branch: no checkout, merge or delete', async () => {
      const { container } = await load();
      await rightClick(row(container, 'local/b:feature/login'));
      expect(menuLabels()).toEqual(['Rename Branch', 'Compare with…', 'Copy Branch Name']);
      await fireEvent.click(menuItem('Compare with…'));
      expect(commands()).toEqual([{ command: 'compareRefs', branch: { name: 'feature/login' } }]);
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

  it('keeps hundreds of branches to the rows in view', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => br(`topic/b${String(i).padStart(4, '0')}`));
    const { container } = await load([br('main', { current: true }), ...many], []);
    await fireEvent.click(row(container, 'local/f:topic'));
    expect(container.querySelector<HTMLElement>('.virtual-spacer')!.style.height).toBe(`${3003 * 22}px`);
    expect(container.querySelectorAll('.branch-row').length).toBeLessThan(100);
    expect(rowLabels(container).length).toBeGreaterThan(10);
  });
});
