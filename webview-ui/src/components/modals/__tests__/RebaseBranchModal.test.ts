import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import RebaseBranchModal from '../RebaseBranchModal.svelte';
import { defaultsStore } from '../../../lib/stores/defaults.svelte';
import { DEFAULT_MODAL_DEFAULTS } from '../../../lib/defaults-shape';
import { answerRpc, lastRpc } from '../../../__tests__/rpc';

afterEach(() => { defaultsStore.current = structuredClone(DEFAULT_MODAL_DEFAULTS); });

describe('RebaseBranchModal', () => {
  it('on mount, asks predictConflicts with mode=rebase and ours=branch, theirs=onto', () => {
    render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase: vi.fn(),
    });
    expect(lastRpc('predictConflicts').params).toEqual({ ours: 'topic', theirs: 'main', mode: 'rebase' });
  });

  it('shows spinner before conflict response arrives', () => {
    const { container } = render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase: vi.fn(),
    });
    expect(container.querySelector('.spinner')).not.toBeNull();
  });

  it('switches to success class when prediction reports no conflict', async () => {
    const { container } = render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase: vi.fn(),
    });
    answerRpc('predictConflicts', { hasConflict: false, files: [] });
    await tick();

    expect(container.querySelector('.conflict-status.is-success')).not.toBeNull();
  });

  it('forwards autostash flag to onRebase', async () => {
    const onRebase = vi.fn();
    const { container } = render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase,
    });
    const autostash = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]!;
    await fireEvent.click(autostash);
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onRebase).toHaveBeenCalledWith({ autostash: true, pushAfter: false });
  });

  it('forwards pushAfter flag to onRebase', async () => {
    const onRebase = vi.fn();
    const { container } = render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase,
    });
    const pushAfter = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!;
    await fireEvent.click(pushAfter);
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onRebase).toHaveBeenCalledWith({ autostash: false, pushAfter: true });
  });

  it('initializes autostash and pushAfter from defaultsStore', async () => {
    defaultsStore.current.rebase = { autostash: true, pushAfter: true };
    const { container } = render(RebaseBranchModal, {
      branch: 'topic', onto: 'main',
      onClose: vi.fn(), onRebase: vi.fn(),
    });
    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes[0]!.checked).toBe(true);  // autostash
    expect(checkboxes[1]!.checked).toBe(true);  // pushAfter
  });
});
