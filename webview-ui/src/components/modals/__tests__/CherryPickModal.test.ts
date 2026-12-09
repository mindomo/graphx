import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import CherryPickModal from '../CherryPickModal.svelte';
import { defaultsStore } from '../../../lib/stores/defaults.svelte';
import { DEFAULT_MODAL_DEFAULTS } from '../../../lib/defaults-shape';
import { answerRpc, lastRpc } from '../../../__tests__/rpc';

const ONE = [{ hash: 'abc1234def', abbreviatedHash: 'abc1234', subject: 'Fix login redirect' }];
const TWO = [
  { hash: 'aaaaaaa1', abbreviatedHash: 'aaaaaaa', subject: 'Add search' },
  { hash: 'bbbbbbb2', abbreviatedHash: 'bbbbbbb', subject: 'Test search' },
];

afterEach(() => { defaultsStore.current = structuredClone(DEFAULT_MODAL_DEFAULTS); });

describe('CherryPickModal', () => {
  it('on mount, asks for a sequential cherry-pick conflict prediction', () => {
    render(CherryPickModal, {
      commits: ONE,
      branch: 'main',
      onClose: vi.fn(),
      onCherryPick: vi.fn(),
    });
    expect(lastRpc('predictCherryPickConflicts').params).toEqual({ commits: ['abc1234def'] });
  });

  it('shows the checking-conflicts spinner before a response arrives', () => {
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick: vi.fn(),
    });
    expect(container.querySelector('.spinner')).not.toBeNull();
  });

  it('updates the banner when the prediction arrives', async () => {
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick: vi.fn(),
    });
    answerRpc('predictCherryPickConflicts', { hasConflict: true, files: ['a.ts', 'b.ts'] });
    await tick();

    expect(container.querySelector('.spinner')).toBeNull();
    expect(container.querySelector('.conflict-status.is-warning')).not.toBeNull();
  });

  it('drops its call when closed, so a late answer changes nothing', async () => {
    const { unmount } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick: vi.fn(),
    });
    const call = lastRpc('predictCherryPickConflicts');
    unmount();
    expect(globalThis.__postedMessages.at(-1)!.data).toEqual({ type: 'rpcCancel', id: call.id });
  });

  it('falls back to no-conflict after 5s if no response arrives', async () => {
    vi.useFakeTimers();
    try {
      const { container } = render(CherryPickModal, {
        commits: ONE, branch: 'main',
        onClose: vi.fn(), onCherryPick: vi.fn(),
      });
      expect(container.querySelector('.spinner')).not.toBeNull();
      vi.advanceTimersByTime(5000);
      await tick();
      // Spinner gone, success banner shown so the user can still proceed.
      expect(container.querySelector('.spinner')).toBeNull();
      expect(container.querySelector('.conflict-status.is-success')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards the noCommit checkbox state to onCherryPick (hiding pushAfter)', async () => {
    const onCherryPick = vi.fn();
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick,
    });
    const checkbox = container.querySelector<HTMLInputElement>('.modal-checkbox input[type="checkbox"]')!;
    await fireEvent.click(checkbox); // noCommit = true
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onCherryPick).toHaveBeenCalledWith({ noCommit: true, pushAfter: false });
  });

  it('forwards pushAfter when noCommit is unchecked', async () => {
    const onCherryPick = vi.fn();
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick,
    });
    // noCommit is off by default, so the pushAfter checkbox is shown second.
    const boxes = container.querySelectorAll<HTMLInputElement>('.modal-checkbox input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    await fireEvent.click(boxes[1]!); // pushAfter
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onCherryPick).toHaveBeenCalledWith({ noCommit: false, pushAfter: true });
  });

  it('hides the pushAfter checkbox when noCommit is checked', async () => {
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick: vi.fn(),
    });
    const noCommit = container.querySelector<HTMLInputElement>('.modal-checkbox input[type="checkbox"]')!;
    await fireEvent.click(noCommit);
    await tick();
    expect(container.querySelectorAll('.modal-checkbox input[type="checkbox"]')).toHaveLength(1);
  });

  it('initializes pushAfter checkbox from defaultsStore', () => {
    defaultsStore.current.cherryPick = { noCommit: false, pushAfter: true };
    const { container } = render(CherryPickModal, {
      commits: ONE, branch: 'main',
      onClose: vi.fn(), onCherryPick: vi.fn(),
    });
    const boxes = container.querySelectorAll<HTMLInputElement>('.modal-checkbox input[type="checkbox"]');
    expect(boxes[1]!.checked).toBe(true);
  });

  it('single commit: card shows its short SHA → branch, and the list shows its subject', () => {
    const { container } = render(CherryPickModal, { commits: ONE, branch: 'main', onClose: vi.fn(), onCherryPick: vi.fn() });
    const card = container.querySelector('.modal-context-card')!;
    expect(card.textContent).toContain('abc1234');
    expect(card.textContent).toContain('main');
    expect(container.querySelector('.modal-desc')!.textContent).toBe('Apply the selected commit onto the current branch.');
    expect(container.querySelector('.cp-commit-subject')!.textContent).toBe('Fix login redirect');
  });

  it('multiple commits: card shows the count, list shows each commit newest first, and all are predicted in order', () => {
    const { container } = render(CherryPickModal, { commits: TWO, branch: 'main', onClose: vi.fn(), onCherryPick: vi.fn() });
    expect(container.querySelector('.modal-context-card')!.textContent).toContain('2 commits');
    expect(container.querySelector('.modal-desc')!.textContent).toBe('Apply the selected commits onto the current branch.');
    const subjects = Array.from(container.querySelectorAll('.cp-commit-subject')).map(el => el.textContent);
    expect(subjects).toEqual(['Test search', 'Add search']);
    expect(lastRpc('predictCherryPickConflicts').params.commits).toEqual(['aaaaaaa1', 'bbbbbbb2']);
  });

  it('multiple commits: forwards the checkbox options', async () => {
    const onCherryPick = vi.fn();
    const { container } = render(CherryPickModal, { commits: TWO, branch: 'main', onClose: vi.fn(), onCherryPick });
    await fireEvent.click(container.querySelectorAll<HTMLInputElement>('.modal-checkbox input[type="checkbox"]')[1]!);
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onCherryPick).toHaveBeenCalledWith({ noCommit: false, pushAfter: true });
  });
});
