import { describe, it, expect, vi } from 'vitest';
import { worktreeMenuItems, worktreeName } from '../worktree-menu';
import type { WorktreeInfo } from '../types';

const wt = (more: Partial<WorktreeInfo> = {}): WorktreeInfo =>
  ({ path: '/src/app-hotfix', branch: 'hotfix', hash: 'a'.repeat(40), detached: false, locked: false, prunable: false, isMain: false, ...more });

function actions() {
  return { open: vi.fn(), reveal: vi.fn(), copy: vi.fn(), remove: vi.fn(), prune: vi.fn() };
}

const labels = (items: ReturnType<typeof worktreeMenuItems>) =>
  items.map(i => (i.separator ? '---' : i.disabled ? `(${i.label})` : i.label));

describe('worktreeMenuItems', () => {
  it('a linked worktree: open, reveal, copy the path, remove', () => {
    const act = actions();
    const items = worktreeMenuItems(wt(), false, act);
    expect(labels(items)).toEqual(['Open in New Window', 'Open in File Explorer', 'Copy Path', '---', 'Remove Worktree...']);
    items[0].action();
    items[1].action();
    items[2].action();
    items[4].action();
    expect(act.open).toHaveBeenCalledWith('/src/app-hotfix');
    expect(act.reveal).toHaveBeenCalledWith('/src/app-hotfix');
    expect(act.copy).toHaveBeenCalledWith('/src/app-hotfix');
    expect(act.remove).toHaveBeenCalledWith('/src/app-hotfix', 'hotfix');
  });

  it('this window’s and the main worktree are never removed; this window has nothing to open', () => {
    expect(labels(worktreeMenuItems(wt(), true, actions()))).toEqual(['(Open in New Window)', 'Open in File Explorer', 'Copy Path']);
    expect(labels(worktreeMenuItems(wt({ isMain: true }), false, actions()))).toEqual(['Open in New Window', 'Open in File Explorer', 'Copy Path']);
  });

  it('a worktree whose folder is gone offers Prune instead', () => {
    const act = actions();
    const items = worktreeMenuItems(wt({ prunable: true }), false, act);
    expect(labels(items)).toEqual(['(Open in New Window)', '(Open in File Explorer)', 'Copy Path', '---', 'Prune Missing Worktrees']);
    items[4].action();
    expect(act.prune).toHaveBeenCalled();
  });
});

describe('worktreeName', () => {
  it('is the folder’s name, on any platform', () => {
    expect(worktreeName('/src/app-hotfix')).toBe('app-hotfix');
    expect(worktreeName('C:\\src\\app-hotfix\\')).toBe('app-hotfix');
  });
});
