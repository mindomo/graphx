import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import DeleteRemoteBranchModal from '../DeleteRemoteBranchModal.svelte';
import { answerRpc, failRpc, lastRpc } from '../../../__tests__/rpc';

const baseProps = { remote: 'origin', branchName: 'feat', onClose: vi.fn(), onDelete: vi.fn() };

const deleteBtn = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('button.danger-btn')!;
const forceBox = (c: HTMLElement) => c.querySelector<HTMLInputElement>('.modal-checkbox input');

describe('DeleteRemoteBranchModal', () => {
  it('renders remote/branch combination in the description', () => {
    const { container } = render(DeleteRemoteBranchModal, baseProps);
    expect(container.querySelector('.modal-desc')?.innerHTML).toContain('origin/feat');
  });

  it('asks whether the branch is merged and waits for the answer', () => {
    const { container } = render(DeleteRemoteBranchModal, baseProps);
    expect(lastRpc('remoteBranchMergeState').params).toEqual({ remote: 'origin', name: 'feat' });
    expect(deleteBtn(container).disabled).toBe(true);
    expect(container.textContent).toContain('Checking whether origin/feat is merged');
  });

  it('deletes a merged branch without force', async () => {
    const onDelete = vi.fn();
    const { container } = render(DeleteRemoteBranchModal, { ...baseProps, onDelete });
    answerRpc('remoteBranchMergeState', { state: 'merged', into: 'origin/main', tip: 'a'.repeat(40) });
    await waitFor(() => expect(deleteBtn(container).disabled).toBe(false));
    expect(container.textContent).toContain('Merged into origin/main');
    expect(forceBox(container)).toBeNull();
    await fireEvent.click(deleteBtn(container));
    expect(onDelete).toHaveBeenCalledWith(false);
  });

  it('counts a rebase-merged branch as merged', async () => {
    const { container } = render(DeleteRemoteBranchModal, baseProps);
    answerRpc('remoteBranchMergeState', { state: 'equivalent', into: 'origin/main', tip: 'a'.repeat(40) });
    await waitFor(() => expect(deleteBtn(container).disabled).toBe(false));
    expect(container.textContent).toContain('rebased or cherry-picked');
  });

  it('blocks an unmerged branch until "Delete even if not merged" is ticked', async () => {
    const onDelete = vi.fn();
    const { container } = render(DeleteRemoteBranchModal, { ...baseProps, onDelete });
    answerRpc('remoteBranchMergeState', { state: 'unmerged', into: 'origin/main', unmerged: 3, tip: 'a'.repeat(40) });
    await waitFor(() => expect(forceBox(container)).not.toBeNull());
    expect(container.textContent).toContain('3 commit(s) are not in origin/main');
    expect(deleteBtn(container).disabled).toBe(true);
    await fireEvent.click(forceBox(container)!);
    expect(deleteBtn(container).disabled).toBe(false);
    await fireEvent.click(deleteBtn(container));
    expect(onDelete).toHaveBeenCalledWith(true);
  });

  it('needs force when the check fails', async () => {
    const { container } = render(DeleteRemoteBranchModal, baseProps);
    failRpc('remoteBranchMergeState', 'boom');
    await waitFor(() => expect(forceBox(container)).not.toBeNull());
    expect(container.textContent).toContain("Couldn't check whether it is merged");
    expect(deleteBtn(container).disabled).toBe(true);
  });

  it('says why when there is nothing to check against', async () => {
    const { container } = render(DeleteRemoteBranchModal, baseProps);
    answerRpc('remoteBranchMergeState', { state: 'unknown', reason: 'noDefault', tip: 'a'.repeat(40) });
    await waitFor(() => expect(container.textContent).toContain('origin has no default branch'));
  });

  it('cancel fires onClose, not onDelete', async () => {
    const onClose = vi.fn();
    const onDelete = vi.fn();
    const { container } = render(DeleteRemoteBranchModal, { ...baseProps, onClose, onDelete });
    await fireEvent.click(container.querySelectorAll('button')[0]);
    expect(onClose).toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
