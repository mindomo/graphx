import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import FileTreeList from '../FileTreeList.svelte';

afterEach(() => cleanup());

/** `count` files spread over 50 folders. */
function manyFiles(count: number) {
  return Array.from({ length: count }, (_, i) => ({ path: `dir${String(i % 50).padStart(2, '0')}/file${String(i).padStart(5, '0')}.ts`, status: 'M' }));
}

const rowsIn = (c: HTMLElement) => c.querySelectorAll('.file-row');
const list = (c: HTMLElement) => c.querySelector<HTMLElement>('.virtual-rows')!;

describe('FileTreeList', () => {
  it('draws only the rows in view, however many files there are', () => {
    const { container } = render(FileTreeList, { files: manyFiles(20000), mode: 'list', onOpen: vi.fn() });
    const drawn = rowsIn(container).length;
    expect(drawn).toBeGreaterThan(10);
    expect(drawn).toBeLessThan(100);
    // The scroll height still stands for every row.
    expect(container.querySelector<HTMLElement>('.virtual-spacer')!.style.height).toBe(`${20000 * 22}px`);
  });

  it('draws the rows further down once scrolled', async () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ path: `f${String(i).padStart(5, '0')}.ts`, status: 'M' }));
    const { container } = render(FileTreeList, { files, mode: 'list', onOpen: vi.fn() });
    expect(container.querySelector('[data-path="f00000.ts"]')).not.toBeNull();
    const el = list(container);
    el.scrollTop = 2000 * 22;
    await fireEvent.scroll(el);
    expect(container.querySelector('[data-path="f00000.ts"]')).toBeNull();
    expect(container.querySelector('[data-path="f02000.ts"]')).not.toBeNull();
    expect(rowsIn(container).length).toBeLessThan(100);
  });

  it('in tree mode, shows folders first with their files, and closes a folder on click', async () => {
    const files = [{ path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'A' }, { path: 'top.ts', status: 'D' }];
    const { container } = render(FileTreeList, { files, onOpen: vi.fn() });
    const names = () => [...rowsIn(container)].map(r => r.querySelector('.row-main')?.textContent?.trim());
    expect(names()).toEqual(['src', 'a.ts', 'b.ts', 'top.ts']);
    await fireEvent.click(rowsIn(container)[0].querySelector('.row-main')!);
    expect(names()).toEqual(['src', 'top.ts']);
  });

  it('opens a file on click, and its file from the row action', async () => {
    const onOpen = vi.fn();
    const onOpenFile = vi.fn();
    const files = [{ path: 'new.ts', status: 'R', oldPath: 'old.ts' }];
    const { container } = render(FileTreeList, { files, onOpen, onOpenFile });
    const row = container.querySelector<HTMLElement>('[data-path="new.ts"]')!;
    await fireEvent.click(row.querySelector('.row-main')!);
    expect(onOpen).toHaveBeenCalledWith(files[0]);
    expect(row.getAttribute('aria-selected')).toBe('true');
    await fireEvent.click(row.querySelector('.row-action')!);
    expect(onOpenFile).toHaveBeenCalledWith(files[0]);
  });

  it('moves with the arrow keys and opens with Enter', async () => {
    const onOpen = vi.fn();
    const files = [{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'M' }, { path: 'c.ts', status: 'M' }];
    const { container } = render(FileTreeList, { files, mode: 'list', onOpen });
    const el = list(container);
    await fireEvent.keyDown(el, { key: 'ArrowDown' });
    await fireEvent.keyDown(el, { key: 'ArrowDown' });
    await fireEvent.keyDown(el, { key: 'Enter' });
    expect(onOpen).toHaveBeenLastCalledWith(files[1]);
    await fireEvent.keyDown(el, { key: 'End' });
    await fireEvent.keyDown(el, { key: ' ' });
    expect(onOpen).toHaveBeenLastCalledWith(files[2]);
    expect(el.getAttribute('aria-activedescendant')).toBeTruthy();
  });

  it('Left closes a folder, then goes to the parent; Right opens it again', async () => {
    const files = [{ path: 'src/a.ts', status: 'M' }];
    const { container } = render(FileTreeList, { files, onOpen: vi.fn() });
    const el = list(container);
    await fireEvent.keyDown(el, { key: 'End' }); // a.ts
    await fireEvent.keyDown(el, { key: 'ArrowLeft' }); // → src
    await fireEvent.keyDown(el, { key: 'ArrowLeft' }); // close src
    expect(rowsIn(container)).toHaveLength(1);
    await fireEvent.keyDown(el, { key: 'ArrowRight' });
    expect(rowsIn(container)).toHaveLength(2);
  });

  it('a selected path from outside opens its folders and scrolls it into view', async () => {
    const files = manyFiles(3000);
    const target = files[2999].path;
    const { container, rerender } = render(FileTreeList, { files, onOpen: vi.fn(), selectedPath: null });
    expect(container.querySelector(`[data-path="${target}"]`)).toBeNull();
    await rerender({ files, onOpen: vi.fn(), selectedPath: target });
    await tick();
    await tick();
    const row = container.querySelector(`[data-path="${target}"]`);
    expect(row).not.toBeNull();
    expect(row!.getAttribute('aria-selected')).toBe('true');
  });

  it('reports a file row’s right-click, and Shift+F10 / the Menu key on the focused file', async () => {
    const onFileContextMenu = vi.fn();
    const files = [{ path: 'src/a.ts', status: 'M' }];
    const { container } = render(FileTreeList, { files, onOpen: vi.fn(), onFileContextMenu });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
    container.querySelector('[data-path="src/a.ts"]')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true); // no VS Code menu on top of ours
    expect(onFileContextMenu).toHaveBeenCalledWith(files[0], { x: 30, y: 40 });

    // A folder row has no menu.
    const folder = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    container.querySelector('.file-row:not([data-path])')!.dispatchEvent(folder);
    expect(folder.defaultPrevented).toBe(false);

    const el = list(container);
    await fireEvent.keyDown(el, { key: 'End' });
    await fireEvent.keyDown(el, { key: 'F10', shiftKey: true });
    await fireEvent.keyDown(el, { key: 'ContextMenu' });
    await fireEvent.keyDown(el, { key: 'F10' }); // without Shift: nothing
    expect(onFileContextMenu).toHaveBeenCalledTimes(3);
  });

  describe('groups (Working Changes: Staged Changes, Changes)', () => {
    const groups = [
      { id: 'staged', label: 'Staged Changes', files: [{ path: 'src/a.ts', status: 'M' }] },
      { id: 'unstaged', label: 'Changes', files: [{ path: 'src/a.ts', status: 'M' }, { path: 'new.ts', status: 'A' }] },
      { id: 'empty', label: 'Nothing here', files: [] },
    ];
    const files = [{ path: 'src/a.ts', status: 'M' }, { path: 'new.ts', status: 'A' }];
    const groupRows = (c: HTMLElement) => [...c.querySelectorAll('.group-row')].map(r => r.textContent!.replace(/\s+/g, ' ').trim());

    it('shows each group under a row with its count, leaves empty ones out, and folds a group', async () => {
      const { container } = render(FileTreeList, { files, groups, onOpen: vi.fn() });
      expect(groupRows(container)).toEqual(['Staged Changes 1', 'Changes 2']);
      // The same file in both groups is two rows.
      expect(container.querySelectorAll('[data-path="src/a.ts"]')).toHaveLength(2);
      await fireEvent.click(container.querySelector('[data-group-row="Staged Changes"] .row-main')!);
      expect(container.querySelector('[data-group="staged"]')).toBeNull();
      expect(container.querySelector('[data-path="src/a.ts"][data-group="unstaged"]')).not.toBeNull();
      // A folder folds within its group only.
      await fireEvent.click(container.querySelector('[data-group-row="Staged Changes"] .row-main')!);
      const unstagedSrc = [...container.querySelectorAll('.file-row')].filter(r => r.textContent!.trim() === 'src')[1];
      await fireEvent.click(unstagedSrc.querySelector('.row-main')!);
      expect(container.querySelector('[data-path="src/a.ts"][data-group="staged"]')).not.toBeNull();
      expect(container.querySelector('[data-path="src/a.ts"][data-group="unstaged"]')).toBeNull();
    });

    it('opens a file with its group, and selects only that group\'s row', async () => {
      const onOpen = vi.fn();
      const { container, component } = render(FileTreeList, { files, groups, mode: 'list', onOpen });
      await fireEvent.click(container.querySelector('[data-path="src/a.ts"][data-group="staged"] .row-main')!);
      expect(onOpen).toHaveBeenLastCalledWith({ path: 'src/a.ts', status: 'M' }, 'staged');
      await tick();
      expect(container.querySelectorAll('.file-row.selected')).toHaveLength(1);
      expect(container.querySelector('.file-row.selected')!.getAttribute('data-group')).toBe('staged');
      void component;
    });

    it('a selection in a folded group opens it', async () => {
      const { container, rerender } = render(FileTreeList, { files, groups, onOpen: vi.fn(), selectedPath: null });
      await fireEvent.click(container.querySelector('[data-group-row="Changes"] .row-main')!);
      expect(container.querySelector('[data-path="new.ts"]')).toBeNull();
      await rerender({ files, groups, onOpen: vi.fn(), selectedPath: 'unstaged|new.ts' });
      await tick(); await tick();
      expect(container.querySelector('[data-path="new.ts"]')!.classList.contains('selected')).toBe(true);
    });
  });

  describe('levels and Alt+click', () => {
    // src → auth → hooks, and src → components/login (one row: a chain of single folders).
    const files = [
      { path: 'src/auth/session.ts', status: 'M' },
      { path: 'src/auth/hooks/useRememberMe.ts', status: 'A' },
      { path: 'src/components/login/LoginForm.tsx', status: 'M' },
      { path: 'src/components/login/Checkbox.tsx', status: 'A' },
      { path: 'README.md', status: 'M' },
    ];
    const names = (c: HTMLElement) => [...c.querySelectorAll('.file-row .file-name')].map(e => e.textContent);
    const rowOf = (c: HTMLElement, name: string) =>
      [...c.querySelectorAll<HTMLElement>('.file-row')].find(r => r.querySelector('.file-name')?.textContent === name)!.querySelector('.row-main')!;

    it('shows the tree as many levels deep as asked, a folder chain counting as one', async () => {
      const { container, rerender } = render(FileTreeList, { files, level: 1, onOpen: vi.fn() });
      await tick();
      expect(names(container)).toEqual(['src', 'README.md']);
      await rerender({ files, level: 2, onOpen: vi.fn() });
      expect(names(container)).toEqual(['src', 'auth', 'components/login', 'README.md']);
      await rerender({ files, level: 3, onOpen: vi.fn() });
      expect(names(container)).toEqual(['src', 'auth', 'hooks', 'session.ts', 'components/login', 'Checkbox.tsx', 'LoginForm.tsx', 'README.md']);
      await rerender({ files, level: null, onOpen: vi.fn() });
      expect(names(container)).toHaveLength(9);
    });

    it('picking the level again undoes the folders opened by hand since', async () => {
      const onOpen = vi.fn();
      const { container, rerender } = render(FileTreeList, { files, level: 2, levelNonce: 0, onOpen });
      await tick();
      await fireEvent.click(rowOf(container, 'auth'));
      expect(names(container)).toContain('hooks');
      await rerender({ files, level: 2, levelNonce: 1, onOpen });
      expect(names(container)).toEqual(['src', 'auth', 'components/login', 'README.md']);
    });

    it('Alt+click on a folder closes everything under it, and opens it all again', async () => {
      const { container } = render(FileTreeList, { files, level: 1, onOpen: vi.fn() });
      await tick();
      await fireEvent.click(rowOf(container, 'src'), { altKey: true });
      expect(names(container)).toHaveLength(9);
      await fireEvent.click(rowOf(container, 'src'), { altKey: true });
      expect(names(container)).toEqual(['src', 'README.md']);
      // A plain click opens just the one folder: its own folders stay as they were (closed).
      await fireEvent.click(rowOf(container, 'src'));
      expect(names(container)).toEqual(['src', 'auth', 'components/login', 'README.md']);
    });
  });
});
