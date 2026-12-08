import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import BranchFocusBar from '../BranchFocusBar.svelte';
import { commitStore, branchRefLabel } from '../../../lib/stores/commits.svelte';
import type { CommitGraphData } from '../../../lib/types';

const empty: CommitGraphData = { commits: [], graph: [] };

describe('BranchFocusBar', () => {
  beforeEach(() => {
    globalThis.__postedMessages = [];
    commitStore.setData(empty);
    commitStore.currentLimit = 500;
  });
  afterEach(() => {
    cleanup();
    commitStore.setData(empty);
  });

  it('renders nothing while the graph shows every branch', () => {
    const { container } = render(BranchFocusBar, {});
    expect(container.querySelector('.focus-bar')).toBeNull();
  });

  it('names the focused branch and goes back to all branches, keeping the filters', async () => {
    commitStore.setData({ ...empty, focusBranch: 'refs/remotes/origin/feature' });
    const { container } = render(BranchFocusBar, {});
    await tick();
    expect(container.querySelector('.focus-text')?.textContent).toBe('Showing only origin/feature');
    await fireEvent.click(container.querySelector('.focus-back')!);
    const sent = globalThis.__postedMessages.map(m => m.data as { type: string; payload: unknown }).filter(d => d.type === 'getLog');
    expect(sent).toEqual([{ type: 'getLog', payload: { limit: 500, focusBranch: null, keepFilters: true } }]);
    expect(commitStore.loading).toBe(true);
  });

  it('the compact (sidebar) bar shows the back arrow without its label', async () => {
    commitStore.setData({ ...empty, focusBranch: 'refs/heads/main' });
    const { container } = render(BranchFocusBar, { compact: true });
    await tick();
    expect(container.querySelector('.focus-back')?.textContent?.trim()).toBe('');
    expect(container.querySelector('.focus-text')?.textContent).toBe('Showing only main');
  });

  it('a payload without a focus ends it', () => {
    commitStore.setData({ ...empty, focusBranch: 'refs/heads/main' });
    expect(commitStore.focusBranch).toBe('refs/heads/main');
    commitStore.setData(empty);
    expect(commitStore.focusBranch).toBeNull();
  });

  it('labels refs the way people name branches', () => {
    expect(branchRefLabel('refs/heads/feature/x')).toBe('feature/x');
    expect(branchRefLabel('refs/remotes/origin/x')).toBe('origin/x');
    expect(branchRefLabel('HEAD')).toBe('HEAD');
  });
});
