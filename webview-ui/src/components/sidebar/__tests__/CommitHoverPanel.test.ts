import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import CommitHoverPanel from '../CommitHoverPanel.svelte';
import { commitStatsStore } from '../../../lib/stores/commit-stats.svelte';
import type { Commit } from '../../../lib/types';

const commit = (hash: string, body = ''): Commit => ({
  hash,
  abbreviatedHash: hash.slice(0, 7),
  author: { name: 'Alice', email: 'alice@example.com', date: new Date(Date.now() - 3 * 3600_000).toISOString() },
  committer: { name: 'Alice', email: 'alice@example.com', date: new Date().toISOString() },
  subject: 'fix: thing',
  body,
  parents: [],
  refs: [],
});

const panel = () => document.querySelector<HTMLDivElement>('.commit-hover-panel')!;

afterEach(() => cleanup());

describe('CommitHoverPanel', () => {
  it('shows author, relative age, short hash, and the whole message', () => {
    render(CommitHoverPanel, { commit: commit('aaaaaaa111', 'Why it changed.\n\nMore detail.'), row: { top: 0, bottom: 30 }, onLeave: vi.fn() });
    expect(panel().querySelector('.author')?.textContent).toBe('Alice');
    expect(panel().querySelector('.age .codicon-history')).not.toBeNull();
    expect(panel().querySelector('.age')?.textContent).toMatch(/3 hours ago/);
    expect(panel().querySelector('.hash')?.textContent).toBe('aaaaaaa');
    expect(panel().querySelector('.message')?.textContent).toBe('fix: thing\n\nWhy it changed.\n\nMore detail.');
  });

  it('asks the extension for the stats once, then shows files changed, additions and deletions', async () => {
    globalThis.__postedMessages = [];
    render(CommitHoverPanel, { commit: commit('bbbbbbb222'), row: { top: 0, bottom: 30 }, onLeave: vi.fn() });
    const asks = () => globalThis.__postedMessages.filter(m => (m.data as { type: string }).type === 'getCommitStats');
    expect(asks().map(m => m.data)).toEqual([{ type: 'getCommitStats', payload: { hash: 'bbbbbbb222' } }]);
    expect(panel().querySelector('.stats')?.textContent).toBe('…');

    commitStatsStore.receive('bbbbbbb222', { files: 3, additions: 1, deletions: 12 });
    await tick();
    expect(panel().querySelector('.stats')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('(3 files changed) 1 addition, 12 deletions');
    expect(panel().querySelector('.additions')?.textContent).toBe('1 addition');

    cleanup();
    render(CommitHoverPanel, { commit: commit('bbbbbbb222'), row: { top: 0, bottom: 30 }, onLeave: vi.fn() });
    expect(asks()).toHaveLength(1); // cached
  });

  it('sits right below the row, or above it when there is no room below', async () => {
    render(CommitHoverPanel, { commit: commit('ccccccc333'), row: { top: 60, bottom: 90 }, onLeave: vi.fn() });
    await tick();
    expect(panel().style.top).toBe('90px');
    expect(panel().style.maxHeight).toBe('350px');
    cleanup();

    const vh = window.innerHeight;
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    try {
      render(CommitHoverPanel, { commit: commit('ccccccc333'), row: { top: vh - 40, bottom: vh - 10 }, onLeave: vi.fn() });
      await tick();
      expect(panel().style.top).toBe(`${vh - 40 - 202}px`);
    } finally {
      scroll.mockRestore();
    }
  });
});
