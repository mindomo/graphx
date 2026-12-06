import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import CommitFilesPanel from '../CommitFilesPanel.svelte';
import { commitStatsStore } from '../../../lib/stores/commit-stats.svelte';
import { fileIconStore } from '../../../lib/stores/fileIcons.svelte';
import type { FileIconTheme } from '../../../lib/utils/fileIcons';

afterEach(() => {
  cleanup();
  fileIconStore.set(null, 'dark');
});

const files = [
  { path: 'src/a.ts', status: 'M' },
  { path: 'img/logo.png', status: 'A' },
];

describe('CommitFilesPanel line counts', () => {
  it('asks for them once the list is in, then shows +added -removed before the status letter', async () => {
    globalThis.__postedMessages = [];
    const { container } = render(CommitFilesPanel, { hash: 'h1', files, onBack: vi.fn() });
    const asks = globalThis.__postedMessages.filter(m => (m.data as { type: string }).type === 'getCommitFileStats');
    expect(asks.map(m => m.data)).toEqual([{ type: 'getCommitFileStats', payload: { hash: 'h1' } }]);
    expect(container.querySelector('.line-stats')).toBeNull();

    commitStatsStore.receiveFiles('h1', { 'src/a.ts': { additions: 12, deletions: 3 }, 'img/logo.png': null });
    await tick();
    const row = container.querySelector<HTMLElement>('[data-path="src/a.ts"]')!;
    expect(row.querySelector('.lines-added')?.textContent).toBe('+12');
    expect(row.querySelector('.lines-removed')?.textContent).toBe('-3');
    // Right before the status letter.
    expect(row.querySelector('.line-stats')?.nextElementSibling?.classList.contains('file-status')).toBe(true);
    // A binary file has no counts.
    expect(container.querySelector('[data-path="img/logo.png"] .line-stats')).toBeNull();
  });

  it('does not ask while the list is loading', () => {
    globalThis.__postedMessages = [];
    render(CommitFilesPanel, { hash: 'h2', files: null, onBack: vi.fn() });
    expect(globalThis.__postedMessages.some(m => (m.data as { type: string }).type === 'getCommitFileStats')).toBe(false);
  });
});

describe('CommitFilesPanel icons with a font theme (Seti)', () => {
  const seti: FileIconTheme = {
    iconUris: {},
    iconGlyphs: { _default: { char: '', font: 'seti', color: '#d4d7d6' }, _ts: { char: '', font: 'seti', color: '#519aba' } },
    fonts: [{ id: 'seti', src: [{ uri: 'seti.woff', format: 'woff' }], size: '150%' }],
    file: '_default',
    fileExtensions: { ts: '_ts' },
    languageByFileName: {},
    languageByExtension: {},
  };

  it('draws file glyphs in the theme font and colour, loads the font, and gives folders no icon', async () => {
    fileIconStore.set(seti, 'dark');
    const { container } = render(CommitFilesPanel, { hash: 'h3', files: [{ path: 'src/a.ts', status: 'M' }], onBack: vi.fn() });
    await tick();
    const glyph = container.querySelector<HTMLElement>('[data-path="src/a.ts"] .font-icon')!;
    expect(glyph.textContent).toBe('');
    expect(glyph.getAttribute('style')).toMatch(/font-family: "?gg-icon-font-seti"?/);
    expect(glyph.getAttribute('style')).toContain('color: #519aba');
    expect(glyph.getAttribute('style')).toContain('font-size: 150%');
    expect(document.getElementById('gg-icon-fonts')?.textContent).toContain('gg-icon-font-seti');
    // The "src" folder row: no icon at all, like VS Code with Seti.
    const folderRow = [...container.querySelectorAll('.file-row')].find(r => r.textContent?.includes('src') && !r.hasAttribute('data-path'))!;
    expect(folderRow.querySelector('.file-icon, .codicon-folder')).toBeNull();

    fileIconStore.set(null, 'dark');
    expect(document.getElementById('gg-icon-fonts')).toBeNull();
  });
});
