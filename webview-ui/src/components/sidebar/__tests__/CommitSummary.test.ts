import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import CommitSummary from '../CommitSummary.svelte';
import { uiPrefs } from '../../../lib/stores/uiPrefs.svelte';
import { bodyStore } from '../../../lib/stores/bodies.svelte';
import { commitStore } from '../../../lib/stores/commits.svelte';
import type { Commit } from '../../../lib/types';
import { answerRpc, lastRpc } from '../../../__tests__/rpc';

const posted = () => globalThis.__postedMessages.map(m => m.data as { type: string; payload?: Record<string, unknown> });

function makeCommit(hash: string, subject: string, parents: string[] = []): Commit {
  const author = { name: 'Anna P', email: 'anna@example.com', date: '2024-01-01T00:00:00+00:00' };
  return { hash, abbreviatedHash: hash.slice(0, 7), author, committer: author, subject, parents, refs: [] };
}

const parent = makeCommit('p'.repeat(40), 'Store the token');
const commit = { ...makeCommit('c'.repeat(40), 'Remember me checkbox', [parent.hash]), refs: [{ type: 'head' as const, name: 'feature/login' }] };

beforeEach(() => {
  uiPrefs.reset();
  bodyStore.clear();
  globalThis.__postedMessages = [];
  commitStore.commits = [];
});
afterEach(() => cleanup());

describe('CommitSummary', () => {
  it('closed: one line with the author, age and hash, not the subject (it is on the row above)', async () => {
    const { container } = render(CommitSummary, { commit, onOpenCommit: vi.fn() });
    expect(container.textContent).toContain('Anna P');
    expect(container.textContent).toContain('ccccccc');
    expect(container.textContent).not.toContain('Remember me checkbox');
    // The hash copies the full one, without opening the details.
    await fireEvent.click(container.querySelector('.hash')!);
    expect(posted()).toContainEqual({ type: 'copyToClipboard', payload: { text: commit.hash } });
    expect(uiPrefs.commitDetailsOpen).toBe(false);
  });

  it('the line opens the whole message, kept open for the next commit; the subject line folds it back', async () => {
    commitStore.setData({
      commits: [commit, parent], paths: [], links: [], commitLeftMargin: [24, 24], hasMore: false, currentLimit: 10,
      dots: [0, 1].map(i => ({ center: { x: 0, y: i }, color: 0, type: 'default' as const, localOnly: false, remoteTip: false })),
    });
    const onOpenCommit = vi.fn();
    const { container } = render(CommitSummary, { commit, onOpenCommit });
    await fireEvent.click(container.querySelector('.toggle')!);
    expect(uiPrefs.commitDetailsOpen).toBe(true);
    expect(container.textContent).toContain('Remember me checkbox');
    expect(container.textContent).toContain('anna@example.com');
    expect(container.textContent).toContain(commit.hash);
    expect(container.textContent).toContain('feature/login');

    // The body is fetched once shown.
    await tick();
    expect(lastRpc('commitBodies').params).toEqual({ hashes: [commit.hash] });
    answerRpc('commitBodies', { [commit.hash]: 'Stored with the session token.' });
    await waitFor(() => expect(container.querySelector('.body')?.textContent).toBe('Stored with the session token.'));

    // A parent opens its files.
    const link = container.querySelector<HTMLElement>('.parents .link')!;
    expect(link.textContent).toContain('Store the token');
    await fireEvent.click(link);
    expect(onOpenCommit).toHaveBeenCalledWith(parent.hash);

    await fireEvent.click(container.querySelector('.toggle')!);
    expect(uiPrefs.commitDetailsOpen).toBe(false);
    expect(container.querySelector('.body')).toBeNull();
  });
});
