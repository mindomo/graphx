import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import AuthorFilterBar from '../AuthorFilterBar.svelte';
import { commitStore } from '../../../lib/stores/commits.svelte';
import type { Commit, CommitGraphData } from '../../../lib/types';

const empty: CommitGraphData = { commits: [] };
const jane = { name: 'Jane', email: 'jane@x.com' };
const row = (hash: string): Commit => ({
  hash, abbreviatedHash: hash, parents: [], refs: [], subject: hash, body: '',
  author: { ...jane, date: '' }, committer: { ...jane, date: '' },
});

describe('AuthorFilterBar', () => {
  beforeEach(() => {
    globalThis.__postedMessages = [];
    commitStore.setData(empty);
    commitStore.currentLimit = 500;
  });
  afterEach(() => {
    cleanup();
    commitStore.setData(empty);
  });

  it('renders nothing while the graph shows every author', () => {
    const { container } = render(AuthorFilterBar, {});
    expect(container.querySelector('.author-bar')).toBeNull();
  });

  it('names the author and the loaded count, and goes back to the graph', async () => {
    commitStore.setData({ ...empty, commits: [row('a'), row('b')], hasMore: true, authorFilter: jane });
    const { container } = render(AuthorFilterBar, {});
    await tick();
    expect(container.querySelector('.author-text')?.textContent?.trim()).toBe('Commits by Jane');
    expect(container.querySelector('.author-count')?.textContent).toBe('2+ commits');
    await fireEvent.click(container.querySelector('.author-back')!);
    const sent = globalThis.__postedMessages.map(m => m.data as { type: string; payload: unknown }).filter(d => d.type === 'getLog');
    expect(sent).toEqual([{ type: 'getLog', payload: { limit: 500, author: null, keepFilters: true } }]);
    expect(commitStore.loading).toBe(true);
  });

  it('the compact (sidebar) bar shows the back arrow without its label', async () => {
    commitStore.setData({ ...empty, authorFilter: jane });
    const { container } = render(AuthorFilterBar, { compact: true });
    await tick();
    expect(container.querySelector('.author-back')?.textContent?.trim()).toBe('');
  });

  it('a payload without the filter ends it; asking for the same author again sends nothing', () => {
    commitStore.setData({ ...empty, authorFilter: jane });
    commitStore.filterByAuthor({ ...jane });
    expect(globalThis.__postedMessages).toHaveLength(0);
    commitStore.setData(empty);
    expect(commitStore.authorFilter).toBeNull();
  });
});
