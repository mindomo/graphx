import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import RevertModal from '../RevertModal.svelte';
import { defaultsStore } from '../../../lib/stores/defaults.svelte';
import { DEFAULT_MODAL_DEFAULTS } from '../../../lib/defaults-shape';
import { answerRpc, lastRpc } from '../../../__tests__/rpc';

const baseProps = {
  commit: 'abcdef1234567890',
  branch: 'main',
  onClose: vi.fn(),
  onRevert: vi.fn(),
};

afterEach(() => { defaultsStore.current = structuredClone(DEFAULT_MODAL_DEFAULTS); });

describe('RevertModal — payload', () => {
  it('default click sends noCommit=false, pushAfter=false', async () => {
    const onRevert = vi.fn();
    const { container } = render(RevertModal, { ...baseProps, onRevert });
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onRevert).toHaveBeenCalledWith({ noCommit: false, pushAfter: false });
  });

  it('toggling --no-commit flips noCommit and hides pushAfter', async () => {
    const onRevert = vi.fn();
    const { container } = render(RevertModal, { ...baseProps, onRevert });
    const box = container.querySelector<HTMLInputElement>('label.modal-checkbox input[type="checkbox"]')!;
    await fireEvent.click(box);
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onRevert).toHaveBeenCalledWith({ noCommit: true, pushAfter: false });
  });

  it('forwards pushAfter when noCommit is unchecked', async () => {
    const onRevert = vi.fn();
    const { container } = render(RevertModal, { ...baseProps, onRevert });
    const boxes = container.querySelectorAll<HTMLInputElement>('label.modal-checkbox input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    await fireEvent.click(boxes[1]!); // pushAfter
    await fireEvent.click(container.querySelector<HTMLButtonElement>('button.primary')!);
    expect(onRevert).toHaveBeenCalledWith({ noCommit: false, pushAfter: true });
  });

  it('renders short commit hash and branch in the context card', () => {
    const { container } = render(RevertModal, baseProps);
    const text = container.querySelector('.modal-context-card')?.textContent ?? '';
    expect(text).toContain('abcdef1');
    expect(text).toContain('main');
  });

  it('cancel fires onClose, not onRevert', async () => {
    const onClose = vi.fn();
    const onRevert = vi.fn();
    const { container } = render(RevertModal, { ...baseProps, onClose, onRevert });
    const buttons = container.querySelectorAll('button');
    await fireEvent.click(buttons[buttons.length - 2]);
    expect(onClose).toHaveBeenCalled();
    expect(onRevert).not.toHaveBeenCalled();
  });
});

describe('RevertModal — conflict prediction', () => {
  it('asks predictConflicts on mount', () => {
    render(RevertModal, baseProps);
    expect(lastRpc('predictConflicts').params).toEqual({ ours: 'HEAD', theirs: 'abcdef1234567890^', mergeBase: 'abcdef1234567890' });
  });

  it('shows the checking spinner before a prediction arrives', () => {
    const { container } = render(RevertModal, baseProps);
    expect(container.querySelector('.spinner')).not.toBeNull();
  });

  it('renders the success state when prediction reports no conflict', async () => {
    const { container } = render(RevertModal, baseProps);
    answerRpc('predictConflicts', { hasConflict: false, files: [] });
    await waitFor(() => {
      expect(container.querySelector('.conflict-status.is-success')).not.toBeNull();
    });
  });

  it('renders the warning state when prediction reports conflicts', async () => {
    const { container } = render(RevertModal, baseProps);
    answerRpc('predictConflicts', { hasConflict: true, files: ['a.ts', 'b.ts'] });
    await waitFor(() => {
      expect(container.querySelector('.conflict-status.is-warning')).not.toBeNull();
    });
  });
});

describe('RevertModal — defaults store', () => {
  it('initializes pushAfter checkbox from defaultsStore', () => {
    defaultsStore.current.revert = { noCommit: false, pushAfter: true };
    const { container } = render(RevertModal, baseProps);
    const boxes = container.querySelectorAll<HTMLInputElement>('label.modal-checkbox input[type="checkbox"]');
    expect(boxes[1]!.checked).toBe(true);
  });
});
