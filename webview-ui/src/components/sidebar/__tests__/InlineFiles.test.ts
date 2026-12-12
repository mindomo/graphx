import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick, createRawSnippet } from 'svelte';
import InlineFiles from '../InlineFiles.svelte';
import { uiPrefs } from '../../../lib/stores/uiPrefs.svelte';

beforeEach(() => uiPrefs.reset());
afterEach(() => cleanup());

const files = [
  { path: 'src/auth/session.ts', status: 'M' },
  { path: 'src/auth/hooks/useRememberMe.ts', status: 'A' },
  { path: 'README.md', status: 'M' },
];
const props = { files, label: 'Files', emptyText: 'No files', onOpen: vi.fn(), onClose: vi.fn() };
const names = (c: HTMLElement) => [...c.querySelectorAll('.file-row .file-name')].map(e => e.textContent);
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('.menu-item')].find(b => b.textContent?.trim() === label)!;

describe('InlineFiles', () => {
  it('the levels button opens the tree to a depth; every new file set starts with all levels open', async () => {
    const { container, rerender } = render(InlineFiles, { ...props, resetKey: 'a' });
    await tick();
    expect(names(container)).toEqual(['src/auth', 'hooks', 'useRememberMe.ts', 'session.ts', 'README.md']);

    await fireEvent.click(container.querySelector('.levels-btn')!);
    expect(menuItem('All levels').querySelector('.codicon-check')).not.toBeNull();
    await fireEvent.click(menuItem('Level 1'));
    expect(names(container)).toEqual(['src/auth', 'README.md']);
    expect(document.querySelector('.menu-item')).toBeNull();

    // Another commit's files: all levels open again.
    await rerender({ ...props, resetKey: 'b' });
    await tick();
    expect(names(container)).toEqual(['src/auth', 'hooks', 'useRememberMe.ts', 'session.ts', 'README.md']);
    await fireEvent.click(container.querySelector('.levels-btn')!);
    expect(menuItem('All levels').querySelector('.codicon-check')).not.toBeNull();
    await fireEvent.click(menuItem('Level 1'));

    // So does the next panel.
    cleanup();
    const next = render(InlineFiles, { ...props, resetKey: 'b' });
    await tick();
    expect(names(next.container)).toEqual(['src/auth', 'hooks', 'useRememberMe.ts', 'session.ts', 'README.md']);
  });

  it('has no levels button in list view', async () => {
    uiPrefs.fileViewMode = 'list';
    const { container } = render(InlineFiles, props);
    await tick();
    expect(container.querySelector('.levels-btn')).toBeNull();
  });

  it('shows the caller’s details between the header and the files', async () => {
    const details = createRawSnippet(() => ({ render: () => '<div class="probe">who and when</div>' }));
    const { container } = render(InlineFiles, { ...props, details });
    await tick();
    const header = container.querySelector('.inline-header')!;
    const probe = container.querySelector('.inline-details .probe')!;
    const body = container.querySelector('.inline-body')!;
    expect(header.compareDocumentPosition(probe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(probe.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
